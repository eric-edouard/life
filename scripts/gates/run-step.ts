// One step of `bun run check`, under a wall-clock limit: a step that never ends (a test spinning in a synchronous loop,
// which bun's `--timeout` cannot stop) would hold the machine-wide check lock and every push behind it (28 Nov).

import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname } from "node:path";
import process from "node:process";
import { credentialLines } from "./scrub-check";

const guardedSpawns = new WeakSet<(...args: never[]) => unknown>();
const colorGuardedSpawns = new WeakSet<(...args: never[]) => unknown>();
const SIGINT_EXIT = 130;
const SIGTERM_EXIT = 143;
const FORCED_COLOR_KEYS: ReadonlySet<string> = new Set([
  "CLICOLOR_FORCE",
  "FORCE_COLOR",
]);

type KillFn = (signal?: NodeJS.Signals) => unknown;

export interface AbortGroup {
  addDir: (path: string) => void;
  addKill: (kill: KillFn) => void;
  killAll: () => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Returns a shallow copy of `env` with forced ANSI color flags removed so child stdout stays clean. */
const stripForcedColorEnv = (
  env: Record<string, string | undefined>
): Record<string, string | undefined> =>
  Object.fromEntries(
    Object.entries(env).filter(([key]): boolean => !FORCED_COLOR_KEYS.has(key))
  );

const withCleanSpawnEnv = (args: unknown[]): unknown[] => {
  const [first, second, ...rest] = args;
  if (args.length === 1 && isRecord(first)) {
    return first.env === undefined
      ? [{ ...first, env: stripForcedColorEnv(Bun.env) }]
      : args;
  }
  const opts = isRecord(second) ? second : {};
  return opts.env === undefined
    ? [first, { ...opts, env: stripForcedColorEnv(Bun.env) }, ...rest]
    : args;
};

const wrapSpawnForCleanEnv = (method: "spawn" | "spawnSync"): void => {
  const current = Bun[method];
  if (colorGuardedSpawns.has(current)) {
    return;
  }
  const wrapped = function wrapped(this: unknown, ...args: unknown[]): unknown {
    return Reflect.apply(current, this, withCleanSpawnEnv(args));
  };
  colorGuardedSpawns.add(wrapped);
  Reflect.set(Bun, method, wrapped);
};

/**
 * `bun test --parallel` injects `FORCE_COLOR=1` into worker C `environ` whenever its parent stdout is a TTY or
 * `FORCE_COLOR` is set, whereas `--isolate` does not. Clearing `Bun.env` removes JS lookups, and wrapping
 * `Bun.spawn`/`Bun.spawnSync` ensures omitted `env` calls do not inherit Bun's stale C `environ`.
 */
export const installTestColorGuard = (): void => {
  const hasForcedColor = [...FORCED_COLOR_KEYS].some(
    (key): boolean => Bun.env[key] !== undefined
  );
  for (const key of FORCED_COLOR_KEYS) {
    Reflect.deleteProperty(Bun.env, key);
  }
  if (!hasForcedColor) {
    return;
  }
  wrapSpawnForCleanEnv("spawn");
  wrapSpawnForCleanEnv("spawnSync");
};

/** Tracks active child step kills and temp folders and cleans them up on `SIGINT`, `SIGTERM`, and optional `exit`. */
export const createAbortGroup = (options?: {
  cleanDirsOnExit?: boolean;
}): AbortGroup => {
  const activeKills: KillFn[] = [];
  const activeDirs: string[] = [];
  const cleanupDirs = (): void => {
    for (const dir of activeDirs) {
      rmSync(dir, { force: true, recursive: true });
    }
  };
  const killAll = (): void => {
    for (const kill of activeKills) {
      kill("SIGKILL");
    }
  };
  if (options?.cleanDirsOnExit === true) {
    process.on("exit", cleanupDirs);
  }
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, (): never => {
      killAll();
      cleanupDirs();
      process.exit(signal === "SIGINT" ? SIGINT_EXIT : SIGTERM_EXIT);
    });
  }
  return {
    addDir: (path: string): void => {
      activeDirs.push(path);
    },
    addKill: (kill: KillFn): void => {
      activeKills.push(kill);
    },
    killAll,
  };
};

/**
 * Bun < 1.4.3 on POSIX temporarily points `vm.event_loop_handle` at its reusable `SpawnSyncEventLoop` during
 * `Bun.spawnSync` (oven-sh/bun#34069, fixed in #44581). If GC finalizes unreachable `FilePoll`s (such as an earlier
 * `--isolate` test file's `process.stderr` pipe) during `spawnSync`, `SpawnSyncEventLoop.num_polls` drifts down until
 * a later call spins at 100% CPU forever with an unreaped `<defunct>` child (#1650). Draining GC synchronously on the
 * thread's real event loop right before `Bun.spawnSync` (which `node:child_process.*Sync` also calls) prevents drift.
 */
export const installSpawnGuard = (options?: { force?: boolean }): void => {
  const shouldGuard =
    options?.force === true ||
    (process.platform !== "win32" &&
      Bun.semver.satisfies(Bun.version, "<1.4.3"));
  if (!shouldGuard) {
    return;
  }
  const current = Bun.spawnSync;
  if (!guardedSpawns.has(current)) {
    const guarded = function guarded(
      this: unknown,
      ...args: unknown[]
    ): unknown {
      Bun.gc(true);
      return Reflect.apply(current, this, args);
    };
    guardedSpawns.add(guarded);
    Reflect.set(Bun, "spawnSync", guarded);
  }
};

installSpawnGuard();

/** The exit code of a step killed at its limit (coreutils' `timeout`). */
export const TIMED_OUT = 124;
const PS_TIMEOUT_MS = 5000;
const PS_CACHE_MS = 200;
// Separate `-o` flags with empty headers avoid GNU procps-ng treating commas after `=` as header text.
export const PS_COMMAND = [
  "ps",
  "-A",
  "-ww",
  "-o",
  "pid=",
  "-o",
  "ppid=",
  "-o",
  "pgid=",
  "-o",
  "pcpu=",
  "-o",
  "time=",
  "-o",
  "lstart=",
  "-o",
  "comm=",
] as const;
const LINE_BREAK = /\r?\n/u;
const WHITESPACE = /\s+/gu;
// pid, parent, group, CPU share, cumulative CPU time, C-locale start time, and executable, as BSD/GNU ps print them.
const PROCESS =
  /^\s*(?<pid>\d+)\s+(?<ppid>\d+)\s+(?<pgid>\d+)\s+(?<cpu>\d+(?:\.\d+)?)\s+(?<time>(?:\d+-)?\d+:\d{2}(?::\d{2})?(?:\.\d+)?)\s+(?<started>[A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(?<comm>.+?)\s*$/u;
const PID_FILE = /^\d+$/u;

interface ProcessRow {
  cpu: number;
  cpuMillis: number;
  group: number;
  name: string;
  parent: number;
  pid: number;
  started: string;
}

let cachedPs:
  | { at: number; rows: ProcessRow[]; spawn: typeof Bun.spawnSync }
  | undefined;

const cachedProcessesOf = (now: number): ProcessRow[] | undefined =>
  cachedPs !== undefined &&
  cachedPs.spawn === Bun.spawnSync &&
  now >= cachedPs.at &&
  now - cachedPs.at < PS_CACHE_MS
    ? cachedPs.rows
    : undefined;

/** Parses BSD (macOS) and GNU (procps-ng) `ps` rows into normalized process identities. Pure. */
export const parseProcessTable = (table: string): ProcessRow[] =>
  table.split(LINE_BREAK).flatMap((line): ProcessRow[] => {
    const match = PROCESS.exec(line);
    const groups = match?.groups;
    if (
      groups?.pid === undefined ||
      groups.ppid === undefined ||
      groups.pgid === undefined ||
      groups.cpu === undefined ||
      groups.time === undefined ||
      groups.started === undefined ||
      groups.comm === undefined
    ) {
      return [];
    }
    return [
      {
        cpu: Number(groups.cpu),
        cpuMillis: cpuMillisOf(groups.time),
        group: Number(groups.pgid),
        name: basename(groups.comm.trim()),
        parent: Number(groups.ppid),
        pid: Number(groups.pid),
        started: groups.started.replace(WHITESPACE, " "),
      },
    ];
  });

const runPsTable = (): string => {
  try {
    const result = Bun.spawnSync([...PS_COMMAND], {
      env: Object.fromEntries([
        ...Object.entries(stripForcedColorEnv(Bun.env)),
        ["LC_ALL", "C"],
      ]),
      timeout: PS_TIMEOUT_MS,
    });
    return result.exitCode === 0 ? result.stdout.toString() : "";
  } catch {
    // A sandbox can refuse it; the step's group is still killed.
    return "";
  }
};

/**
 * Every process, by executable name only: an argument can hold his data (scrub's pattern of names), and the report is
 * printed and logged. None when `ps` cannot run. Poll callers may reuse a 200 ms snapshot so concurrent steps share
 * one `ps` per tick; kill paths always take a fresh snapshot.
 */
function readProcesses(isCacheAllowed = false): ProcessRow[] {
  const now = Date.now();
  const cached = isCacheAllowed ? cachedProcessesOf(now) : undefined;
  if (cached !== undefined) {
    return cached;
  }
  const rows = parseProcessTable(runPsTable());
  cachedPs = { at: now, rows, spawn: Bun.spawnSync };
  return rows;
}

/** The roots and all their descendants, including children in separate process groups. */
function processTreeOf(
  roots: Iterable<number>,
  rows: { parent: number; pid: number }[]
) {
  const tree = new Set(roots);
  for (const pid of tree) {
    for (const row of rows) {
      if (row.parent === pid) {
        tree.add(row.pid);
      }
    }
  }
  return tree;
}

type Processes = ReturnType<typeof readProcesses>;

// A detached child can outlive its parent. Retain only previously witnessed
// identities, never a detached group number alone (it can be reused).
const ownedProcesses = (
  roots: number[],
  rows: Processes,
  previous: Processes
): Processes => {
  const allRoots = [...roots];
  const known = new Map(previous.map((r) => [r.pid, r]));
  for (const row of rows) {
    const prior = known.get(row.pid);
    if (prior && prior.started === row.started && prior.group === row.group) {
      allRoots.push(row.pid);
    }
  }
  const tree = processTreeOf(allRoots, rows);
  return rows.filter((r) => tree.has(r.pid));
};

function killTree(
  group: number,
  signal: NodeJS.Signals,
  rows: Processes,
  isRunning: boolean
): Processes {
  // Once the leader exits, signal only identified members, never a recycled group.
  const targets = rows.map((r) => r.pid);
  if (isRunning) {
    targets.unshift(-group);
  }
  for (const pid of targets) {
    try {
      process.kill(pid, signal);
    } catch {
      // Already gone.
    }
  }
  return rows.toSorted((a, b) => b.cpu - a.cpu);
}

/** The test file a `bun test` process noted it was running (`note-test-file.ts`). */
function readTestFile(dir: string, pid: number) {
  try {
    return ` running ${readFileSync(`${dir}/${pid}`, "utf8")}`;
  } catch {
    return "";
  }
}

/** ps time is cumulative user + system CPU: minutes:seconds, hours:minutes:seconds, optionally days-hours. */
function cpuMillisOf(time: string) {
  const [days, clock] = time.includes("-") ? time.split("-") : ["0", time];
  const seconds = (clock ?? "0")
    .split(":")
    .map(Number)
    .reduce((total, part) => total * 60 + part, 0);
  return Math.round((Number(days) * 86_400 + seconds) * 1000);
}

interface WorkerProgress {
  children: Processes;
  cpu: Map<number, number>;
  file: string;
  fileAt: number;
  progressAt: number;
  started: string | undefined;
}

/** The fallback's liveness check when ps cannot supply a process snapshot. */
function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Descendant CPU progress keeps a worker alive; its own CPU cannot hide a synchronous spin. */
function findStalledWorker(
  dir: string,
  maxMs: number,
  rows: Processes,
  workers: Map<number, WorkerProgress>
): { ageSec: number; file: string; pid: number } | undefined {
  const alive = new Map(rows.map((r) => [r.pid, r.started]));
  workers.forEach((worker, pid) => {
    if (!alive.has(pid) || alive.get(pid) !== worker.started) {
      workers.delete(pid);
    }
  });
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return undefined;
  }
  const now = Date.now();
  for (const name of entries) {
    const pid = Number(name);
    if (!PID_FILE.test(name)) {
      continue;
    }
    try {
      const fileAt = statSync(`${dir}/${name}`).mtimeMs;
      if (!(rows.length ? alive.has(pid) : isAlive(pid))) {
        continue;
      }
      const file = readTestFile(dir, pid);
      const started = alive.get(pid);
      const previous = workers.get(pid);
      const sameFile =
        previous?.fileAt === fileAt && previous.file === file
          ? previous
          : undefined;
      const children = ownedProcesses(
        [pid],
        rows,
        sameFile?.children ?? []
      ).filter((r) => r.pid !== pid);
      const cpu = new Map(children.map((r) => [r.pid, r.cpuMillis]));
      // An exited child must not cancel another descendant's CPU progress.
      const progress = [...cpu].reduce(
        (total, [id, used]) =>
          total + Math.max(0, used - (sameFile?.cpu.get(id) ?? 0)),
        0
      );
      const progressAt = progress > 0 ? now : (sameFile?.progressAt ?? fileAt);
      workers.set(pid, { children, cpu, file, fileAt, progressAt, started });
      const idleMs = now - progressAt;
      if (idleMs >= maxMs) {
        return {
          ageSec: Math.round(idleMs / 1000),
          file,
          pid,
        };
      }
    } catch {
      // Disappeared between the process snapshot, readdir and stat.
    }
  }
  return undefined;
}

/**
 * Starts `cmd` in its own process group. `result` is its exit code and output once it ends; past `limitMs` (or when a
 * single live test worker stalls past `workerStall.maxMs`) it is killed and `result` is `TIMED_OUT`, the output ending
 * with what was still running. `testFiles` is the folder its test processes note their file in.
 */
export function startStep(
  cmd: string[],
  limitMs: number,
  testFiles: string,
  schedule: (fire: () => void, ms: number) => Timer | undefined = setTimeout,
  workerStall?: { maxMs: number; pollMs?: number },
  logPath?: string
) {
  if (logPath !== undefined) {
    mkdirSync(dirname(logPath), { recursive: true });
    writeFileSync(logPath, "");
  }
  const append = (text: string) => {
    if (logPath !== undefined) {
      appendFileSync(logPath, text);
    }
  };
  const proc = Bun.spawn(cmd, {
    detached: true,
    env: {
      ...stripForcedColorEnv(Bun.env),
      LIFE_CHECK_TEST_FILES: testFiles,
    },
    stderr: "pipe",
    stdout: "pipe",
  });
  // Drained while the step runs, so a chatty step never blocks on a full pipe, and kept for one that never ends.
  const parts = [proc.stdout, proc.stderr].map((stream) => {
    const part = { text: "" };
    const decoder = new TextDecoder();
    const drained = (async () => {
      const lines = credentialLines((text) => {
        part.text += text;
        append(text);
      });
      for await (const chunk of stream) {
        lines.write(decoder.decode(chunk, { stream: true }));
      }
      lines.write(decoder.decode());
      lines.end();
    })();
    return { drained, part };
  });
  const output = () => parts.map((p) => p.part.text).join("");
  // A step that ended is left alone: its pid may be another process's by now.
  let isOver = false;
  let owned: Processes = [];
  const isRunning = (): boolean =>
    typeof proc.exitCode !== "number" && !proc.signalCode;
  const sample = (isCacheAllowed = false): Processes => {
    const rows = readProcesses(isCacheAllowed);
    if (rows.length === 0) {
      return [];
    }
    const running = isRunning();
    const leader = rows.find((r) => r.pid === proc.pid);
    const isRecycled = !running && leader !== undefined;
    // Once proc exits, any ps row reusing proc.pid is an unrelated process, even within the same 1 s lstart tick.
    const candidates = running ? rows : rows.filter((r) => r.pid !== proc.pid);
    const roots = isRecycled
      ? []
      : candidates.filter((r) => r.group === proc.pid).map((r) => r.pid);
    owned = ownedProcesses(roots, candidates, owned);
    return owned;
  };
  const kill = (signal: NodeJS.Signals = "SIGTERM") =>
    isOver ? [] : killTree(proc.pid, signal, sample(false), isRunning());
  let timer: Timer | undefined;
  let stallPoll: Timer | undefined;
  const workers = new Map<number, WorkerProgress>();
  const stuck = new Promise<{ code: number; output: string }>((resolve) => {
    const failStuck = (header: string) => {
      if (isOver) {
        return;
      }
      clearTimeout(timer);
      clearInterval(stallPoll);
      const running = kill("SIGKILL").map(
        (r) =>
          `  ${r.pid} ${r.cpu}% CPU${readTestFile(testFiles, r.pid)}: ${r.name}`
      );
      const tail = `\n${header}\n${running.slice(0, 12).join("\n")}`;
      append(tail);
      resolve({ code: TIMED_OUT, output: output() + tail });
    };
    timer = schedule(
      () =>
        failStuck(`stuck: killed after ${limitMs / 1000} s, still running:`),
      limitMs
    );
    stallPoll = setInterval(() => {
      const rows = sample(true);
      if (workerStall && workerStall.maxMs > 0) {
        const stalled = findStalledWorker(
          testFiles,
          workerStall.maxMs,
          rows,
          workers
        );
        if (stalled) {
          failStuck(
            `stuck: worker ${stalled.pid} stalled ${stalled.ageSec} s${stalled.file} (limit ${workerStall.maxMs / 1000} s), still running:`
          );
        }
      }
    }, workerStall?.pollMs ?? 10_000);
  });
  // The output's end is under the limit too: a process the step left behind can hold its pipe open for good.
  const ended = Promise.all([proc.exited, ...parts.map((p) => p.drained)]).then(
    ([code]) => ({ code, output: output() })
  );
  const result = Promise.race([ended, stuck]).finally(() => {
    isOver = true;
    clearTimeout(timer);
    clearInterval(stallPoll);
  });
  return { kill, result };
}
