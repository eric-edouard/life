import { createHmac, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { createServer } from "node:net";
import { join, posix, win32 } from "node:path";

import { sameSecret } from "../../../core/hash";
import { windowsGitBashEnvValueOf } from "../../../core/helper-environment";
import { localHttp } from "../../../core/local-http";
import { held, releasePath, takeOwned } from "../../../core/lock";
import { EMBEDDED_T3_BASE } from "../../../core/paths";
import { embeddedT3Dir, WINDOWS } from "../../../core/platform";
import { allowlistEnv, killGroup } from "../../../core/proc";
import { EMBEDDED_T3_PORT } from "../../../host/connector/connector-http";
import { windowsJob } from "../../../host/platform/job-object";
import { T3_ENVIRONMENT_ID_FILE_ENV } from "../tool-guard";
import type { T3LifeSettings } from "./t3-settings";
import { writeT3Settings } from "./t3-settings";

export type { T3LifeSettings } from "./t3-settings";
export { T3_SETTINGS_LIFE_HOLDS, t3SettingsOf } from "./t3-settings";

// The embedded T3 server: Life's private T3 backend, launched by the agent service as an attached foreground child.
// One launcher at a time holds its base folder;
// it runs the bundled Node on the pinned server (`scripts/packaging/embedded-t3-build.ts`) in desktop mode, on loopback at
// its own port, in a private base folder under Life's state, with an allowlisted environment, and hands it its secrets
// through a bootstrap pipe, never the command line or the environment. It counts as started only once it proves, over
// a fresh challenge, that it holds this launch's readiness secret: a stale listener or another launch can't pass.
// Stop ends its Windows job or POSIX process group. T3’s launcher watch (`--bootstrap-fd` in desktop
// mode: `apps/server/src/launcherWatch.ts` at the pin) ends it when the launcher is gone. Nothing sends it work here.
// Privacy: the server listens on 127.0.0.1 only; at idle it reaches only T3's provider upkeep (version checks, the
// model manifest: SECURITY.md, "What leaves the Mac": the embedded T3 server). Off: agents off (the `agentService` output), which never launches it.

/** Where the bundled server is: `bin/node`, `dist/bin.mjs` and the `node_modules` it loads from disk. */
export interface EmbeddedT3Files {
  bin: string;
  dir: string;
  node: string;
}

/** The bundled server in `dir` (`LIFE_EMBEDDED_T3_DIR`: Life.app's `Contents/Resources/t3`, or a build's `--out`). */
export function embeddedT3FilesOf(
  dir: string,
  windows = WINDOWS
): EmbeddedT3Files {
  const path = windows ? win32 : posix;
  return {
    bin: path.join(dir, "dist", "bin.mjs"),
    dir,
    node: path.join(dir, "bin", windows ? "node.exe" : "node"),
  };
}

/**
 * The only variables of Life's environment the server sees beside the agents' (`agentEnv`, `agentEnvOf`); everything
 * else (Life's keys, the Keychain's secrets the app hands the helper) stays out. T3's instances sign in on their own.
 */
export const T3_ENV_KEYS = [
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "USER",
  "LOGNAME",
  "SHELL",
] as const;

/** The owner's own Claude Code `autoCompactWindow`, in tokens: his choice, moved here on 23 Dec 2026, not a limit of Life's. */
const AUTO_COMPACT_WINDOW = "400000";

/** Fresh secrets for one launch, never written to disk or a command line. */
export interface T3LaunchSecrets {
  /** Derives the rotating desktop bootstrap token the client signs in with (step 1.3). */
  bootstrapSecret: string;
  /** What the server proves it holds before it counts as started (`readinessProofOf`). */
  readinessSecret: string;
}

export const newT3LaunchSecrets = (): T3LaunchSecrets => ({
  bootstrapSecret: randomBytes(32).toString("hex"),
  readinessSecret: randomBytes(32).toString("hex"),
});

const hmacHex = (secret: string, message: string) =>
  createHmac("sha256", secret).update(message).digest("hex");

/** T3's bootstrap window (`packages/shared/src/desktopBootstrapToken.ts` at the pin): 12 hours. */
const BOOTSTRAP_WINDOW_MS = 12 * 60 * 60 * 1000;

/** The desktop bootstrap token for `now`, as T3 derives it from the bootstrap secret. Pure. */
export const bootstrapTokenOf = (secret: string, now: number) =>
  hmacHex(
    secret,
    `t3-desktop-bootstrap:${Math.floor(now / BOOTSTRAP_WINDOW_MS)}`
  );

/** The answer only this launch's server gives to `challenge` (`packages/shared/src/desktopReadinessProof.ts`). Pure. */
export const readinessProofOf = (secret: string, challenge: string) =>
  hmacHex(secret, `t3-desktop-readiness:${challenge}`);

/** Whether `answer` is this launch's proof for `challenge`, compared in constant time. Pure. */
export function isReadinessProof(
  secret: string,
  challenge: string,
  answer: string
) {
  return sameSecret(answer.trim(), readinessProofOf(secret, challenge));
}

/** T3's readiness route (`DESKTOP_READINESS_PROOF_PATH`). */
export const READINESS_PATH = "/.well-known/t3/desktop-readiness";

export interface T3Launch {
  args: string[];
  /** One line on the private pipe, then EOF. Windows uses stdin, macOS uses fd 3. */
  bootstrap: string;
  cwd: string;
  env: Record<string, string | undefined>;
}

/**
 * The launch of the server in `files` at `port` with base folder `base` (pure but for `allowlistEnv`'s read of this
 * process's environment), in `agentEnv` (`agentEnvOf`: his home and PATH, the guard's, the agents' mark), which T3's
 * instances and tool hooks inherit; T3's own state stays in `base`. Every upstream feature Life keeps off by launch is
 * here or in `T3_SETTINGS_LIFE_HOLDS`:
 * - `--mode desktop` with `--bootstrap-fd`: T3's launcher watch ends the server when Life is gone;
 * - `--host 127.0.0.1`, `tailscaleServeEnabled: false` and `T3CODE_LAN=false`: loopback only, no LAN or Tailnet;
 *   pairing stays on, so the owner's own T3 app can attach with a one-use code of `T3_OWNER_PAIRING_SCOPES` (T3's full-access
 *   level) from T3's `/api/auth/pairing-token`; its session can't widen its scope;
 * - `--no-browser`: no window; no `--auto-bootstrap-project-from-cwd`: no project opened on its own;
 * - `desktopAppUpdate: false`: no update handed to a desktop app; no telemetry pipes or OTLP addresses given;
 * - `T3CODE_TELEMETRY_ENABLED=false` and `DO_NOT_TRACK=1`: no product analytics;
 * - `ORT_DISABLE_TELEMETRY=1`: the ONNX Runtime T3 ships reports no usage to Microsoft;
 * - `shellEnvironmentPrepared: true`: it doesn't read his login shell's environment;
 * - `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`: Claude reads and writes no memory of its own; Life's is the one memory;
 * - `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`: Claude keeps its task list, which the turn's plan is read from;
 * - `CLAUDE_CODE_AUTO_COMPACT_WINDOW`: where Claude compacts a conversation, the owner's own number, which came from his
 *   settings file until agents stopped reading it (`AUTO_COMPACT_WINDOW`);
 * - `MCP_CONNECTION_NONBLOCKING=1`: a resumed Claude session answers at once, as a fresh one does, and MCP servers join
 *   as they connect. T3 otherwise blocks a resume on all of them
 *   (`claudeQueryEnvironment`, `ClaudeAdapter.ts` at the pin; an explicit value wins), 2 to 6 s before every turn
 *   after a session's first. Life's tool doors are untouched: T3 registers them after the boot and waits for them;
 * - `CLAUDE_CODE_DISABLE_CRON=1`: no Claude session here has its own scheduled jobs (`CronCreate`, `/loop`), which live
 *   in the Claude process and would run a kept one on its own clock, outside any turn. Every Claude thread of this server
 *   gets it (T3 takes no per-thread environment); an agent waits with `set_assignment_wake_conditions` instead.
 * - `CLAUDE_ENV_FILE`: what Claude runs in the shell before each command (`AGENT_SHELL_SETUP`); not on Windows, whose
 *   agents already get Git Bash;
 * - `DEVELOPER_DIR`, on a Mac without Apple's developer tools alone: its `python3` and `git` run Life's, where they would
 *   open an install window.
 */
/** Appends `extra` to `basePath` when absent, keeping existing entries and their precedence intact. Pure. */
function appendFallbackPath(
  basePath: string,
  extra: string | undefined,
  sep: ":" | ";",
  windows: boolean
): string {
  if (extra === undefined || extra === "") {
    return basePath;
  }
  const parts = basePath.split(sep).filter(Boolean);
  const has = windows
    ? parts.some((p) => p.toLowerCase() === extra.toLowerCase())
    : parts.includes(extra);
  return has ? basePath : [...parts, extra].join(sep);
}

/**
 * Agents write Bash, and macOS gives them zsh, which refuses a whole command when a `*` in it matches nothing. This
 * makes zsh pass the pattern on, as Bash does, in Claude's shells alone; the person's own Terminal is untouched. Bash has no `unsetopt` and goes on.
 */
const AGENT_SHELL_SETUP = "unsetopt nomatch 2>/dev/null || true\n";
const AGENT_SHELL_SETUP_FILE = "agent-shell-setup.sh";

/** Where the tools Life ships (`uv`, `ffmpeg`, `magick`, the PDF reader) are for agents, last on their PATH: the person's own copy, often a fuller one, wins. */
const FALLBACK_BIN = "fallback-bin";

/** Any of these means the Mac has Apple's developer tools, and its own `python3` and `git` work. */
const APPLE_DEVELOPER_TOOLS = [
  "/Library/Developer/CommandLineTools/usr/bin/xcrun",
  "/var/db/xcode_select_link",
  "/Applications/Xcode.app",
];
/** Life's stand-in for them, in the Mac app alone (`writeDeveloperToolsStandIn`). */
const DEVELOPER_TOOLS = "developer-tools";

export function t3LaunchOf(
  input: {
    agentEnv?: Partial<Record<string, string>>;
    base: string;
    files: EmbeddedT3Files;
    hasFile?: (file: string) => boolean;
    now: number;
    port: number;
    secrets: T3LaunchSecrets;
  },
  windows = WINDOWS
): T3Launch {
  const path = windows ? win32 : posix;
  const {
    agentEnv = {},
    base,
    files,
    hasFile = existsSync,
    port,
    secrets,
  } = input;
  const home = path.join(base, "home");
  const system = process.env.SystemRoot ?? "C:\\Windows";
  const winAppDir = path.join(files.dir, "..");
  const winUserHome = agentEnv.USERPROFILE ?? agentEnv.HOME;
  const winPath = [
    winUserHome !== undefined && winUserHome !== ""
      ? path.join(winUserHome, ".bun", "bin")
      : undefined,
    path.join(winAppDir, "tools", "git", "usr", "bin"),
    path.join(files.dir, FALLBACK_BIN),
  ].reduce<string>(
    (base, extra) => appendFallbackPath(base, extra, ";", true),
    [
      path.join(files.dir, "bin"),
      path.join(winAppDir, "tools", "git", "cmd"),
      path.join(system, "System32"),
      path.join(system, "System32", "WindowsPowerShell", "v1.0"),
      system,
      ...(agentEnv.PATH === undefined ? [] : [agentEnv.PATH]),
    ].join(";")
  );
  const winGitBash = windows
    ? windowsGitBashEnvValueOf(
        agentEnv.CLAUDE_CODE_GIT_BASH_PATH,
        winAppDir,
        hasFile
      )
    : undefined;
  const { CLAUDE_CODE_GIT_BASH_PATH: _winExplicitBash, ...otherAgentEnv } =
    agentEnv;
  const baseAgentEnv = windows ? otherAgentEnv : agentEnv;
  const posixPath = appendFallbackPath(
    appendFallbackPath(
      [
        path.join(files.dir, "bin"),
        agentEnv.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin",
      ].join(":"),
      agentEnv.HOME !== undefined && agentEnv.HOME !== ""
        ? path.join(agentEnv.HOME, ".bun", "bin")
        : undefined,
      ":",
      false
    ),
    path.join(files.dir, FALLBACK_BIN),
    ":",
    false
  );
  const developerTools = path.join(files.dir, DEVELOPER_TOOLS);
  return {
    args: [
      files.node,
      files.bin,
      ...["--mode", "desktop", "--host", "127.0.0.1", "--port", String(port)],
      ...[
        "--base-dir",
        base,
        "--no-browser",
        "--bootstrap-fd",
        windows ? "0" : "3",
      ],
    ],
    bootstrap: `${JSON.stringify({
      desktopAppUpdate: false,
      desktopBootstrapSecret: secrets.bootstrapSecret,
      desktopBootstrapToken: bootstrapTokenOf(
        secrets.bootstrapSecret,
        input.now
      ),
      desktopReadinessSecret: secrets.readinessSecret,
      host: "127.0.0.1",
      mode: "desktop",
      noBrowser: true,
      port,
      shellEnvironmentPrepared: true,
      t3Home: base,
      tailscaleServeEnabled: false,
      tailscaleServePort: 443,
    })}\n`,
    cwd: path.join(base, "work"),
    env: allowlistEnv(T3_ENV_KEYS, {
      ...baseAgentEnv,
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: AUTO_COMPACT_WINDOW,
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      CLAUDE_CODE_DISABLE_CRON: "1",
      CLAUDE_CODE_ENABLE_TODO_TOOLS: "1",
      DO_NOT_TRACK: "1",
      HOME: agentEnv.HOME ?? home,
      [T3_ENVIRONMENT_ID_FILE_ENV]: path.join(
        base,
        "userdata",
        "environment-id"
      ),
      MCP_CONNECTION_NONBLOCKING: "1",
      ORT_DISABLE_TELEMETRY: "1",
      PATH: windows ? winPath : posixPath,
      ...(windows
        ? {
            APPDATA: agentEnv.APPDATA ?? path.join(home, "AppData", "Roaming"),
            ...(winGitBash !== undefined && winGitBash.length > 0
              ? { CLAUDE_CODE_GIT_BASH_PATH: winGitBash }
              : {}),
            COMSPEC: path.join(system, "System32", "cmd.exe"),
            LOCALAPPDATA:
              agentEnv.LOCALAPPDATA ?? path.join(home, "AppData", "Local"),
            PATHEXT: ".COM;.EXE;.BAT;.CMD",
            SystemRoot: system,
            TEMP: path.join(base, "tmp"),
            TMP: path.join(base, "tmp"),
            USERPROFILE: agentEnv.USERPROFILE ?? home,
            WINDIR: system,
          }
        : {
            CLAUDE_ENV_FILE: path.join(base, AGENT_SHELL_SETUP_FILE),
            ...(hasFile(developerTools) && !APPLE_DEVELOPER_TOOLS.some(hasFile)
              ? { DEVELOPER_DIR: developerTools }
              : {}),
          }),
      T3CODE_LAN: "false",
      T3CODE_TELEMETRY_ENABLED: "false",
      TMPDIR: path.join(base, "tmp"),
    }),
  };
}

/** Windows hands off bootstrap inside spawn after containment. On macOS the caller writes to the extra pipe. */
export type T3Child = {
  exited: Promise<number | null>;
  pid: number;
} & (
  | { bootstrapFd: number; closeJob?: never }
  | { bootstrapFd?: never; closeJob: () => void }
);

/** What a start touches outside itself; tests give fakes, so no unit test spawns a process or opens a port. */
export interface T3ServerDeps {
  /** Whether `answer` came back from `url`'s readiness route for `challenge`, or undefined when nothing answered. */
  askReadiness: (url: string, challenge: string) => Promise<string | undefined>;
  isPortFree: (port: number) => Promise<boolean>;
  killGroup: (group: number, signal: NodeJS.Signals) => boolean;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  spawn: (launch: T3Launch, logFile: string) => T3Child;
}

/** Why a start was refused, before anything ran. */
export class T3ServerRefused extends Error {
  override name = "T3ServerRefused";
}

export interface T3Server {
  /** The bootstrap secret the client derives its sign-in token from (step 1.3). */
  bootstrapSecret: string;
  exited: Promise<number | null>;
  pid: number;
  port: number;
  /** Closes the Windows job or stops the POSIX group (SIGTERM, then SIGKILL past the grace), releases the base folder. Idempotent. */
  stop: () => Promise<void>;
  url: string;
}

export const T3_READY_TIMEOUT_MS = WINDOWS ? 120_000 : 60_000;
export const T3_STOP_GRACE_MS = 8000;
const READY_EVERY_MS = 250;

const lockOf = (base: string) => join(base, "launcher.lock");

/** What `work` gives, or `otherwise` when it fails: a probe that fails is a probe that found nothing. */
async function answered<T, U>(work: Promise<T>, otherwise: U): Promise<T | U> {
  try {
    return await work;
  } catch {
    return otherwise;
  }
}

function writeBootstrapFd(fd: number | undefined, bootstrap: string): void {
  if (fd === undefined) {
    return;
  }
  try {
    writeSync(fd, bootstrap);
  } catch {
    // A child that died before reading: the wait below reports its exit.
  } finally {
    closeSync(fd);
  }
}

async function waitUntilT3Ready(
  deps: T3ServerDeps,
  opts: {
    deadline: number;
    endedOf: () => number | null | "running";
    readinessSecret: string;
    stop: () => Promise<void>;
    url: string;
  }
): Promise<void> {
  for (;;) {
    const challenge = randomBytes(16).toString("hex");
    const answer = await answered(
      deps.askReadiness(opts.url, challenge),
      undefined
    );
    const ended = opts.endedOf();
    if (ended !== "running") {
      await opts.stop();
      throw new Error(
        `the embedded T3 server exited (${ended}) before it was ready`
      );
    }
    if (
      answer !== undefined &&
      isReadinessProof(opts.readinessSecret, challenge, answer)
    ) {
      return;
    }
    if (deps.now() >= opts.deadline) {
      await opts.stop();
      throw new Error("the embedded T3 server never proved it was this launch");
    }
    await deps.sleep(READY_EVERY_MS);
  }
}

function resolveEmbeddedT3Files(
  provided: EmbeddedT3Files | undefined
): EmbeddedT3Files {
  const dir = embeddedT3Dir();
  const files =
    provided ??
    (typeof dir === "string" && dir !== ""
      ? embeddedT3FilesOf(dir)
      : undefined);
  if (!files) {
    throw new T3ServerRefused(
      "no embedded T3 server in this build: bun scripts/packaging/embedded-t3-build.ts --out <folder>, then LIFE_EMBEDDED_T3_DIR=<folder>"
    );
  }
  return files;
}

/**
 * Starts the embedded T3 server and waits, bounded, until it proves it is this launch. Refused, with nothing started,
 * when another launcher holds the base folder or anything listens on the port (a stale server, whoever's it is: never
 * killed, never doubled). A child that exits or never proves itself in time is stopped whole and the start fails;
 * the base folder is released on every failure.
 */
export async function startT3Server(
  deps: T3ServerDeps,
  o: {
    base?: string;
    files?: EmbeddedT3Files;
    port?: number;
    /** What T3 and its instances run with beyond the launch (`agentEnvOf`); none: T3's own home and a bare PATH. */
    env?: Record<string, string>;
    readyTimeoutMs?: number;
    /** Life's MCP servers and tool hooks (`T3LifeSettings`): none, no tool server and no hook. */
    settings?: T3LifeSettings;
    stopGraceMs?: number;
  } = {}
): Promise<T3Server> {
  const base = o.base ?? EMBEDDED_T3_BASE;
  const port = o.port ?? EMBEDDED_T3_PORT;
  const files = resolveEmbeddedT3Files(o.files);
  for (const sub of ["home", "tmp", "work", "userdata"]) {
    mkdirSync(join(base, sub), { mode: 0o700, recursive: true });
  }
  const lock = lockOf(base);
  const owner = takeOwned(lock, "embedded T3 launcher");
  if (owner === null) {
    const holder = held(lock);
    throw new T3ServerRefused(
      `another launcher (pid ${holder?.pid ?? "unknown"}) holds the embedded T3 server`
    );
  }
  const release = () => releasePath(lock, owner);
  let child: T3Child;
  let launch: T3Launch;
  let secrets: T3LaunchSecrets;
  try {
    const isFree = await answered(deps.isPortFree(port), false);
    if (!isFree) {
      throw new T3ServerRefused(
        `port ${port} is taken: a stale listener, refused rather than doubled`
      );
    }
    writeT3Settings(join(base, "userdata", "settings.json"), o.settings);
    writeFileSync(join(base, AGENT_SHELL_SETUP_FILE), AGENT_SHELL_SETUP, {
      mode: 0o600,
    });
    secrets = newT3LaunchSecrets();
    launch = t3LaunchOf({
      agentEnv: o.env,
      base,
      files,
      now: deps.now(),
      port,
      secrets,
    });
    child = deps.spawn(launch, join(base, "server.log"));
  } catch (error) {
    release();
    throw error;
  }
  let ended: number | null | "running" = "running";
  // The moment the server ends, whatever it left in its group goes too; after that its id is never signalled again
  // (a pid that is free can be reused).
  const stopTree = (signal: NodeJS.Signals) => {
    if (child.closeJob) {
      child.closeJob();
    } else {
      deps.killGroup(child.pid, signal);
    }
  };
  void child.exited.then((code) => {
    try {
      stopTree("SIGKILL");
    } finally {
      ended = code;
      release();
    }
  });
  const grace = o.stopGraceMs ?? T3_STOP_GRACE_MS;
  let stopping: Promise<void> | undefined;
  const stop = () => {
    stopping ??= (async () => {
      if (ended === "running") {
        stopTree("SIGTERM");
        await Promise.race([child.exited, deps.sleep(grace)]);
      }
      if (ended === "running") {
        // The leader past its grace, and whatever its group still holds.
        stopTree("SIGKILL");
        await Promise.race([child.exited, deps.sleep(grace)]);
      }
      release();
    })();
    return stopping;
  };
  writeBootstrapFd(child.bootstrapFd, launch.bootstrap);
  const url = `http://127.0.0.1:${port}`;
  await waitUntilT3Ready(deps, {
    deadline: deps.now() + (o.readyTimeoutMs ?? T3_READY_TIMEOUT_MS),
    endedOf: () => ended,
    readinessSecret: secrets.readinessSecret,
    stop,
    url,
  });
  return {
    bootstrapSecret: secrets.bootstrapSecret,
    exited: child.exited,
    pid: child.pid,
    port,
    stop,
    url,
  };
}

/** Whether nothing listens on `port` on loopback: this process can bind it, then lets it go. */
export const isLoopbackPortFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen({ exclusive: true, host: "127.0.0.1", port }, () => {
      server.close(() => resolve(true));
    });
  });

/** No bootstrap until the server and its descendants belong to the launcher. */
export function containWindowsT3(
  proc: {
    pid: number;
    exited: Promise<number | null>;
    kill: () => void;
    stdin: Pick<Bun.FileSink, "write" | "end">;
  },
  job: ReturnType<typeof windowsJob>,
  bootstrap: string
): T3Child {
  try {
    if (job.add(proc.pid) !== "contained") {
      throw new Error("Windows could not contain Life’s T3 server");
    }
  } catch (error) {
    try {
      proc.kill();
    } finally {
      job.close();
    }
    throw error;
  }
  const handoff = async () => {
    await proc.stdin.write(bootstrap);
    await proc.stdin.end();
  };
  void handoff().catch(() => {
    job.close();
  });
  return {
    closeJob: () => {
      job.close();
    },
    exited: proc.exited,
    pid: proc.pid,
  };
}

/** The real boundary: Bun's spawn in a Windows job or POSIX process group, a log file, the network. */
export const REAL_T3_SERVER_DEPS: T3ServerDeps = {
  askReadiness: async (url, challenge) => {
    const r = await fetch(`${url}${READINESS_PATH}?challenge=${challenge}`, {
      ...localHttp(new URL(url)),
      signal: AbortSignal.timeout(2000),
    });
    return r.ok ? await r.text() : undefined;
  },
  isPortFree: isLoopbackPortFree,
  killGroup,
  now: Date.now,
  sleep: (ms) => Bun.sleep(ms),
  spawn: (launch, logFile) => {
    const out = openSync(logFile, "a", 0o600);
    try {
      if (WINDOWS) {
        // Own the complete tree before releasing the private stdin handshake.
        const job = windowsJob();
        const proc = Bun.spawn(launch.args, {
          cwd: launch.cwd,
          env: launch.env,
          stdio: ["pipe", out, out],
          windowsHide: true,
        });
        return containWindowsT3(proc, job, launch.bootstrap);
      }
      const proc = Bun.spawn(launch.args, {
        cwd: launch.cwd,
        detached: true,
        env: launch.env,
        stdio: ["ignore", out, out, "pipe"],
      });
      const fd = proc.stdio[3];
      if (typeof fd !== "number") {
        killGroup(proc.pid, "SIGKILL");
        throw new Error("no bootstrap pipe to the embedded T3 server");
      }
      return { bootstrapFd: fd, exited: proc.exited, pid: proc.pid };
    } finally {
      closeSync(out);
    }
  },
};
