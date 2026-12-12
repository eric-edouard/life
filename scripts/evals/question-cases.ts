// `bun scripts/evals/question-cases.ts [--only id,…] [--run [--from <snapshot>] [--mode replay|record|fresh]]`: his question
// cases, each asked as his words in the app (`askLifeMainSession` → the agent tool server → the main session, as he runs it) of a
// frozen copy of his Life, its reply checked for what it must hold and must not say (docs/operations.md, "Measuring").
// `--snapshot <name>` makes the copy, in Life's folder on this Mac: `stage()`'s (consistent, under memory's lock), with the
// index, passages and vectors, no agent service (each case's main session is a fresh one, never his) and no writer outward (his
// to-do list, calendars, mail, backup and hand-out dropped from its settings); its clock frozen at the copy's instant
// (`LIFE_NOW`). Each case runs in an APFS clone of it, as a second Life of its own, its model requests and its voice
// reads through the record/replay proxy (`model-replay.ts`): `replay` (the default) asks nothing live and costs nothing,
// a miss refused and kept beside the recordings; `record` asks on a miss; `fresh` asks every time. His chats' app stores,
// payments and the embedder are still read live: what drifted shows as a replay miss, and that case alone records again.
// Grades are kept by what was judged, so a reply judged once is never paid again. Without `--run` it only counts the
// cases. Prints counts, never a question or a reply; inside a clone a case is asked by `agent-service/ask-in-copy.ts`.
// `--across <run> <run> … [--baselines n]` counts the points found across runs already made, no model.

import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { clock } from "@life/server/src/core/clock";
import { digest } from "@life/server/src/core/hash";
import { releasePath, takeOwned } from "@life/server/src/core/lock";
import {
  AGENT_SERVICE_STORE,
  LIFE_CODE_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
} from "@life/server/src/core/paths";
import { MACHINE_DIR } from "@life/server/src/core/platform";
import { exec, execOk } from "@life/server/src/core/proc";
import { SECRETS, secretIn } from "@life/server/src/core/secret";
import { copyDb } from "@life/server/src/core/sqlite";
import { stage } from "@life/server/src/host/backups/export";
import { parseReadPartRef } from "@life/server/src/memory/refs/read-part";
import { ended, metered } from "@life/server/src/memory/runs/run";
import { judge, judgedBy, tally } from "@life/server/src/memory/runs/tally";
import {
  EXCHANGE_COUNTS,
  INDEX,
  MENTIONS,
  OUT,
  PASSAGES,
  RECORDED_DAYS,
  VECTORS,
} from "@life/server/src/memory/store/memory-paths";
import { dayNow } from "@life/server/src/memory/time/zone-store";
import { readVoiceServerConfig } from "@life/server/src/sources/voice-server/voice-server-call";
import type { BlockKind } from "@life/server/src/wire/answer-blocks";
import { BLOCKS, blockSplitter } from "@life/server/src/wire/answer-blocks";
import type { MainSessionAnswer } from "@life/server/src/wire/main-session-wire";
import { z } from "zod";
import { readLines } from "../../apps/server/src/core/file-lines";
import { readJson, writeJson } from "../../apps/server/src/core/files";
import { parseScriptArgs, startScriptProcess } from "../shared/script-cli";
import {
  isTranscriptFolderNamedInFull,
  removeClaudeTranscriptsOf,
} from "./claude-transcripts";
import type { ReplayMode } from "./model-replay";
import { replayProxy } from "./model-replay";

/** His cases, then the block-choice cases, made up and kept with the code they check. */
const CASE_FILES = [
  join(OWNER_DATA_DIR, "docs/evals/question-cases.json"),
  join(import.meta.dir, "block-cases.json"),
];
/** Where each run's results go: his data, never this repo. */
const RESULTS = join(OWNER_DATA_DIR, "docs/evals/question-cases");
/** His frozen copies, in Life's folder on this Mac: never in a checkout, nor inside a tree `stage()` copies. */
const SNAPSHOTS = join(MACHINE_DIR, "question-cases");
/** The engine a case spends when it asks live: his main session's, Claude Code on his subscription. */
const ENGINE = "claude";
/** A case's own second Life: its ports (its door at +2), clear of the app's and the demo's. */
const CASE_PORT = "46700";
/** A case still asking past this is ended: its row says so. */
const CASE_LIMIT_MS = 15 * 60_000;

/**
 * A question case: one of his questions, as he asked it, with what a right reply holds and what it must not say. Its
 * id starts with the letter of its kind in his question set (A where things stand, B practical, C a relationship, D
 * an arc, E a prediction, F himself). `asker`: his own question, one mined from his chats, or one made up. `block`: the one kind of
 * Life's blocks the reply must show (`BLOCKS`; `none`: plain words), its closing `question` aside; checked without a
 * judge. A case has points to hold, a `block`, or both.
 */
const Case = z
  .object({
    asker: z.enum(["owner", "mined", "made-up"]),
    block: z.enum([...(Object.keys(BLOCKS) as BlockKind[]), "none"]).optional(),
    contain: z.array(z.string().min(1)).default([]),
    id: z.string().regex(/^[A-F][\w-]*$/u),
    not: z
      .object({ contain: z.array(z.string().min(1)).default([]) })
      .strict()
      .default({ contain: [] }),
    question: z.string().min(1),
  })
  .strict()
  .refine((c) => c.contain.length > 0 || c.block, {
    message: "a case holds points or a `block`",
  });
type Case = z.infer<typeof Case>;
const Cases = z.object({ about: z.string(), cases: z.array(Case) }).strict();
/**
 * One call the main session made, as its `mcp.call` line says: the tool, its arguments as it sent them (strings
 * clipped to 200 chars by the log), how much it returned, and whether the tool only reads.
 */
interface ToolCall {
  args?: unknown;
  chars?: number;
  read?: boolean;
  tool?: string;
}

/** What each call opened, in call order, as a result file keeps it. Holds his names and queries: that file only. */
export const callsOf = (calls: ToolCall[]) =>
  calls.flatMap((k) =>
    k.tool ? [{ args: k.args ?? {}, chars: k.chars ?? 0, tool: k.tool }] : []
  );

/**
 * What the calls opened, as counts only (never an argument): by tool, and the read parts opened (`fetch` of a read
 * part ref, `read_people_and_organizations` of a name being the person's `now`, or `evidence` with a `before`); any other
 * `fetch` id, or a malformed ref, is `other`.
 */
export function openedOf(calls: { args?: unknown; tool: string }[]) {
  const tools: Record<string, number> = {};
  const parts: Record<string, number> = {};
  const count = (m: Record<string, number>, key: string) => {
    m[key] = (m[key] ?? 0) + 1;
  };
  for (const { args, tool } of calls) {
    count(tools, tool);
    const a = (args ?? {}) as {
      before?: unknown;
      id?: unknown;
      name?: unknown;
    };
    if (tool === "fetch") {
      const ref = parseReadPartRef(String(a.id ?? ""));
      count(parts, "ref" in ref ? ref.ref.part : "other");
    } else if (tool === "read_people_and_organizations" && a.name) {
      count(parts, a.before ? "evidence" : "now");
    }
  }
  return { parts, tools };
}

/** The cases of `file`, those of `only` when given. */
export function casesOf(file: unknown, only: string[] = []) {
  const { cases } = Cases.parse(file);
  return only.length > 0 ? cases.filter((c) => only.includes(c.id)) : cases;
}

/** The cases of every case file, those of `only` when given. */
const readCases = (only?: string[]) =>
  CASE_FILES.flatMap((f) => casesOf(readJson(f), only));

/** The kinds of Life's blocks a reply shows, its closing `question` aside, each once: `none` when it shows none. */
export function shownBlockOf(reply: string) {
  const kinds = new Set<string>();
  const splitter = blockSplitter({
    block: (f) => kinds.add(f.kind),
    words: () => undefined,
  });
  splitter.push(reply);
  splitter.end();
  kinds.delete("question");
  return [...kinds].join(" ") || "none";
}

/**
 * One case asked and checked: the main session's reply, then the judge on what it holds (`contain`, true facts) and must
 * not say (`not.contain`, false ones), the reply as the one claim, and its `block` (point `b0`, no judge: ok when the
 * reply shows that kind alone). It passes when every point's mark is ok; a reply the judge could not grade is its
 * error, with the reply and its points `ungraded`.
 */
export async function runCase(
  c: Case,
  o: {
    ask: (c: Case) => Promise<string>;
    dir: string;
    grade: typeof judge;
    run: string;
    today: string;
  }
) {
  const started = performance.now();
  const reply = await o.ask(c);
  const facts = [
    ...c.contain.map((fact, i) => ({ fact, id: `c${i}`, true: true })),
    ...c.not.contain.map((fact, i) => ({ fact, id: `n${i}`, true: false })),
  ];
  const shown = c.block && shownBlockOf(reply);
  const blockPoints = c.block
    ? [
        {
          fact: `shows ${c.block}, shown ${shown}`,
          id: "b0",
          mark: shown === c.block ? ("ok" as const) : ("WRONG" as const),
          true: true,
        },
      ]
    : [];
  const grades =
    facts.length === 0
      ? []
      : await o
          .grade(facts, [{ date: o.today, id: "reply", text: reply }], {
            dir: join(o.dir, "judge"),
            run: o.run,
          })
          .catch((error: Error) => error);
  if (grades instanceof Error) {
    // Not graded (no recorded grade in replay, a judge's error): the reply kept, each point `ungraded`.
    return {
      error: grades.message,
      id: c.id,
      ms: Math.round(performance.now() - started),
      points: [
        ...facts.map((f) => ({ ...f, mark: "ungraded" as const })),
        ...blockPoints,
      ],
      reply,
    };
  }
  const { marks } = tally(facts, grades);
  const points = [
    ...facts.map((f) => ({ ...f, mark: marks.get(f.id) })),
    ...blockPoints,
  ];
  return {
    id: c.id,
    ms: Math.round(performance.now() - started),
    passed: points.every((p) => p.mark === "ok"),
    points,
    reply,
  };
}

/**
 * How the cases did, as counts: by kind (the id's letter) and asker, passed of asked. A case not run has neither
 * `passed` nor `error`; one that failed to run is asked and not passed. Nothing of his.
 */
export function countsOf(
  rows: {
    asker: Case["asker"];
    error?: string;
    id: string;
    passed?: boolean;
  }[]
) {
  return [...Map.groupBy(rows, (r) => `${r.id[0]} ${r.asker}`)]
    .map(([key, list]) => ({
      asked: list.filter((r) => r.passed !== undefined || r.error).length,
      cases: list.length,
      key,
      passed: list.filter((r) => r.passed).length,
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

/** Where `p`, a path in Life's state, sits in a staged copy at `life`. */
const inStaged = (life: string, p: string) =>
  join(life, "state", relative(LIFE_STATE_DIR, p));

/** A snapshot's name: one path component (letters, digits, `-`, `_`, `.`), never a dot first, at most 40 characters. */
const SNAPSHOT_NAME = /^[\w-][\w.-]{0,39}$/u;

/**
 * Publishes the snapshot `name` under `root`: `fill` builds it in a staging folder of its own (under `root/.staging`,
 * which no read lists), `snapshot.json` is written last, and the folder renamed to `name` once whole. A failure removes
 * only that staging folder; a crash leaves it where no read looks.
 */
export async function publishSnapshot(
  root: string,
  name: string,
  fill: (staging: string) => Promise<{ day: string; now: string }>
) {
  if (!SNAPSHOT_NAME.test(name)) {
    throw new Error(`not a snapshot name: ${name}`);
  }
  const dir = join(root, name);
  if (existsSync(dir)) {
    throw new Error(`${dir} exists`);
  }
  mkdirSync(join(root, ".staging"), { mode: 0o700, recursive: true });
  const staging = mkdtempSync(join(root, ".staging", `${name}-`));
  try {
    writeJson(join(staging, "snapshot.json"), await fill(staging));
    if (existsSync(dir)) {
      throw new Error(`${dir} exists`);
    }
    renameSync(staging, dir);
    return dir;
  } catch (error) {
    rmSync(staging, { force: true, recursive: true });
    throw error;
  }
}

/**
 * Makes the frozen copy `name` (see the header): his Life staged, the stores `stage()` leaves out to be rebuilt copied
 * with his data under memory's lock (the index, passages and vectors required), no agent service, the outward writers dropped;
 * its instant and his day then.
 */
const makeSnapshot = (name: string) =>
  publishSnapshot(SNAPSHOTS, name, async (staging) => {
    const life = join(staging, "life");
    let made = { day: "", now: "" };
    await stage(life, undefined, [], () => {
      for (const p of [INDEX, PASSAGES, VECTORS]) {
        mkdirSync(dirname(inStaged(life, p)), { recursive: true });
        copyDb(p, inStaged(life, p));
      }
      for (const p of [EXCHANGE_COUNTS, MENTIONS, RECORDED_DAYS].filter(
        existsSync
      )) {
        cpSync(p, inStaged(life, p), { recursive: true });
      }
      made = { day: dayNow(), now: clock().toISOString() };
    });
    // What no read of Life opens: notes (Life's own), his working docs and the designs' screenshots.
    for (const p of [
      join(life, "notes"),
      join(life, "data", "docs"),
      inStaged(life, join(LIFE_STATE_DIR, "design-shots")),
    ]) {
      rmSync(p, { force: true, recursive: true });
    }
    rmSync(dirname(inStaged(life, AGENT_SERVICE_STORE)), {
      force: true,
      recursive: true,
    });
    // A key of the copy's own, made once (`stage()` leaves secrets out): every clone then shows the same push ids.
    secretIn("pushIdKey", inStaged(life, SECRETS.pushIdKey));
    writeMeasuredSettings(join(life, "state", "settings.json"));
    return made;
  });

/**
 * A measured copy's settings, rewritten in place at `file`: no writer outward (his to-do list, calendars, mail,
 * backup), no connector of his (a copy's is served on loopback, never his tunnel) and its agent service with no hand-out, no agents repo, every agent on Claude, whose model requests the proxy answers.
 * The question cases' snapshot and the replay's copy (`replay.ts`) share it.
 */
export function writeMeasuredSettings(file: string) {
  const {
    appointmentsCalendar: _a,
    backup: _b,
    connector: _c,
    mail: _m,
    pastCalendar: _p,
    todoList: _t,
    ...kept
  } = readJson<Record<string, unknown>>(file) ?? {};
  if (kept.desk) {
    kept.desk = {
      ...kept.desk,
      agentsRepo: undefined,
      defaultRuntime: "claude",
      roleRuntimes: undefined,
    };
  }
  writeJson(file, kept);
}

/** A snapshot: its folder and name, its instant and his local day then. */
interface Snapshot {
  day: string;
  dir: string;
  name: string;
  now: string;
}
/** The published snapshot `name` under `root`, else the newest by its instant: never a dot-folder (staging) nor one with no whole `snapshot.json`. */
export const readSnapshot = (name?: string, root = SNAPSHOTS): Snapshot => {
  const finished = (existsSync(root) ? readdirSync(root) : [])
    .filter((n) => !n.startsWith(".") && (!name || n === name))
    .flatMap((n) => {
      const made = readJson<{ day?: unknown; now?: unknown }>(
        join(root, n, "snapshot.json")
      );
      return typeof made?.day === "string" && typeof made.now === "string"
        ? [{ day: made.day, dir: join(root, n), name: n, now: made.now }]
        : [];
    });
  const snap = finished.toSorted((a, b) => a.now.localeCompare(b.now)).at(-1);
  if (!snap) {
    throw new Error(
      name
        ? `no finished snapshot ${name}`
        : "no snapshot: make one with --snapshot <name>"
    );
  }
  return snap;
};

/**
 * Runs `run` as the one question-case process on this Mac (a lock file in `SNAPSHOTS`, stale once its process is
 * gone): a snapshot being made, a run's clones and its second Life's ports are never shared.
 */
export async function alone<T>(run: () => Promise<T>) {
  mkdirSync(SNAPSHOTS, { mode: 0o700, recursive: true });
  const lock = join(SNAPSHOTS, "run.lock");
  const owner = takeOwned(lock);
  if (!owner) {
    throw new Error(`another question-case process holds ${lock}`);
  }
  try {
    return await run();
  } finally {
    releasePath(lock, owner);
  }
}

/**
 * The judge, each grade kept in `file` by what it judged (the points, the reply, `judgedBy()`): a reply judged once is
 * never paid again; the marks are still `tally()`'s, every run. In `replay` a grade not kept is refused, never asked.
 */
export function keptJudge(
  file: string,
  mode: ReplayMode,
  ask: typeof judge = judge
): typeof judge {
  const kept = new Map<string, Awaited<ReturnType<typeof judge>>>(
    existsSync(file)
      ? readLines(file, 0).map((l) => {
          const r = JSON.parse(l) as { grades: never; key: string };
          return [r.key, r.grades];
        })
      : []
  );
  return async (facts, lines, o) => {
    const asked = JSON.stringify({ by: judgedBy(), facts, lines });
    const key = digest("sha256", asked, 64);
    const hit = kept.get(key);
    if (hit) {
      return hit;
    }
    if (mode === "replay") {
      throw new Error("no recorded grade");
    }
    const grades = await ask(facts, lines, o);
    kept.set(key, grades);
    appendFileSync(file, `${JSON.stringify({ grades, key })}\n`);
    return grades;
  };
}

/** What a case's clone answered: the main session's answer and the reads' calls, from its own log. */
interface Asked {
  answer: MainSessionAnswer;
  calls: ToolCall[];
}
/** Where the clone's ask writes what it answered (`agent-service/ask-in-copy.ts`), inside the clone. */
const ASKED = "asked.json";

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/**
 * Ends the worker a killed run left in the clone at `at`, and waits for it: its own watch would end it within a second,
 * while a retry at once would remove the clone under it. Found by its command line, which names its clone's answer
 * file, never by a pid kept on disk that another process may hold by now.
 */
export async function endWorkerOf(at: string) {
  const { stdout: out } = await exec(["pgrep", "-f", "--", join(at, ASKED)]);
  const pids = out.split("\n").filter(Boolean).map(Number);
  for (const pid of pids) {
    process.kill(pid, "SIGKILL");
  }
  while (pids.some(isAlive)) {
    // biome-ignore lint/performance/noAwaitInLoops: polls until the killed workers are gone
    await Bun.sleep(50);
  }
}

/**
 * One case asked in a clone of the snapshot, as a second Life of its own (its data, state, machine folder and ports;
 * its clock frozen; its model and voice through the proxies), the clone removed after.
 */
async function askInClone(
  c: Case,
  snap: Snapshot,
  env: Record<string, string>
) {
  const at = join(snap.dir, "asking", c.id);
  if (!isTranscriptFolderNamedInFull(join(at, "state"))) {
    throw new Error(`${at} is too long for its transcripts to be found`);
  }
  await endWorkerOf(at);
  rmSync(at, { force: true, recursive: true });
  mkdirSync(dirname(at), { recursive: true });
  mkdirSync(join(snap.dir, "logs"), { recursive: true });
  let child: Bun.Subprocess | undefined;
  try {
    await execOk(["cp", "-cR", join(snap.dir, "life"), at]);
    const file = join(at, "state", "settings.json");
    writeJson(file, {
      ...readJson<object>(file),
      voice: { url: env.VOICE_URL },
    });
    child = startScriptProcess(
      [
        "bun",
        "--cwd",
        LIFE_CODE_DIR,
        "apps/server/src/agent-service/ask-in-copy.ts",
        join(at, ASKED),
      ],
      {
        env: {
          ...process.env,
          ANTHROPIC_BASE_URL: env.ANTHROPIC_BASE_URL,
          LIFE_DRIVER_PID: String(process.pid),
          LIFE_MACHINE_DIR: at,
          LIFE_NOW: snap.now,
          LIFE_OWNER_DATA_DIR: join(at, "data"),
          LIFE_PORT: CASE_PORT,
          LIFE_STATE_DIR: join(at, "state"),
          VOICE_TOKEN: env.VOICE_TOKEN,
        },
        killSignal: "SIGKILL",
        // What it printed, to see why a case failed: beside the snapshot, never in his Life's log.
        stderr: Bun.file(join(snap.dir, "logs", `${c.id}.txt`)),
        // His words on stdin: a command line is visible to every process on the Mac.
        stdin: new Blob([c.question]),
        stdout: "ignore",
        timeout: CASE_LIMIT_MS,
      }
    );
    if ((await child.exited) !== 0) {
      throw new Error(
        child.signalCode
          ? "ended past the time limit"
          : `exited ${child.exitCode}`
      );
    }
    const asked = readJson<Asked>(join(at, ASKED));
    if (!asked) {
      throw new Error("asked nothing");
    }
    return asked;
  } finally {
    // Its worker ended before its clone and transcripts go.
    child?.kill();
    await child?.exited;
    rmSync(at, { force: true, recursive: true });
    removeClaudeTranscriptsOf(join(at, "state"));
  }
}

type Row = (
  | Awaited<ReturnType<typeof runCase>>
  | { error: string; id: string }
) & {
  acts: unknown[];
  asker: Case["asker"];
  calls: ReturnType<typeof callsOf>;
  chars: number;
  refs: string[];
  snapshot: string;
  tools: string[];
};
const isPassed = (r: Row) => "passed" in r && r.passed;

/**
 * Every case in order, each asked in its clone and checked, each row handed to `keep` as soon as it is done. A case
 * that fails (an error answered, a recording the proxies missed, a grade not kept in replay) is its row, with the calls
 * it made, never the end of the run.
 */
async function runAll(
  cases: Case[],
  o: {
    dir: string;
    env: Record<string, string>;
    keep: (rows: Row[]) => void;
    misses: () => number;
    mode: ReplayMode;
    run: string;
    snap: Snapshot;
  }
) {
  const rows: Row[] = [];
  const grade = keptJudge(join(o.snap.dir, "grades.jsonl"), o.mode);
  for (const c of cases) {
    const missed = o.misses();
    let asked: Asked | undefined;
    // biome-ignore lint/performance/noAwaitInLoops: one case at a time: one second Life, on one set of ports
    const row = await runCase(c, {
      ask: async (x) => {
        asked = await askInClone(x, o.snap, o.env);
        if (asked.answer.kind === "error") {
          throw new Error(asked.answer.what);
        }
        if (o.misses() > missed) {
          throw new Error(`${o.misses() - missed} recordings missed`);
        }
        return asked.answer.text;
      },
      dir: join(o.dir, c.id),
      grade,
      run: o.run,
      today: o.snap.day,
    }).catch((error: Error) => ({ error: error.message, id: c.id }));
    // Reads only: what the session acted on is the answer's `acts`.
    const calls = (asked?.calls ?? []).filter((k) => k.read);
    const answer = asked?.answer.kind === "reply" ? asked.answer : undefined;
    rows.push({
      ...row,
      acts: answer?.acts ?? [],
      asker: c.asker,
      calls: callsOf(calls),
      chars: calls.reduce((n, k) => n + (k.chars ?? 0), 0),
      refs: answer?.refs ?? [],
      snapshot: o.snap.name,
      tools: calls.flatMap((k) => (k.tool ? [k.tool] : [])),
    });
    o.keep(rows);
  }
  return rows;
}

/** The run: the snapshot's proxies started, every case asked, the rows kept in his data, counts printed. */
async function runCases(cases: Case[], mode: ReplayMode, from?: string) {
  const snap = readSnapshot(from);
  // The voice server's address and token together, as his Life reads them now; a replay forwards nothing.
  const voiceServer =
    mode === "replay"
      ? { token: "replayed", url: "" }
      : readVoiceServerConfig();
  const model = replayProxy(join(snap.dir, "model.jsonl"), mode);
  const voice = replayProxy(
    join(snap.dir, "voice.jsonl"),
    mode,
    voiceServer.url
  );
  const env = {
    ANTHROPIC_BASE_URL: model.url,
    VOICE_TOKEN: voiceServer.token,
    VOICE_URL: voice.url,
  };
  const rec = await metered(
    "eval",
    { cases: cases.length, mode },
    mode === "replay" ? undefined : ENGINE
  );
  let rows: Row[] = [];
  try {
    // His words (questions, replies, points) go to his data only: the run's log line holds counts.
    await ended(rec, async () => {
      rows = await runAll(cases, {
        dir: join(OUT, "evals", rec.run),
        env,
        keep: (r) => writeJson(join(RESULTS, `${rec.run}.json`), { cases: r }),
        misses: () => model.misses.length + voice.misses.length,
        mode,
        run: rec.run,
        snap,
      });
      return {
        cases: rows.length,
        missed: model.misses.length + voice.misses.length,
        passed: rows.filter(isPassed).length,
      };
    });
  } finally {
    model.stop();
    voice.stop();
  }
  console.table(countsOf(rows));
  console.table({ model: model.asked, voice: voice.asked });
  if (model.misses.length + voice.misses.length > 0) {
    console.log(`missed recordings: see ${join(snap.dir, "misses")}`);
  }
  const opened = openedOf(rows.flatMap((r) => r.calls));
  console.table(opened.tools);
  console.table(opened.parts);
}

/** A key of `marksAcross` that is a must-hold point (`c…`). */
const MUST_HOLD = /^\S+ c\d+$/u;

/**
 * One case as a result file keeps it: only its id, whether it passed and each point's id and mark are read (an
 * `ungraded` point, its reply not graded, is asked and not found). Its
 * `tools` (names; every file) and `calls` (what each opened; files since) are never read across runs, so an old file
 * and a new one read the same.
 */
interface ResultCase {
  id: string;
  passed?: boolean;
  points?: { id: string; mark?: string }[];
}

/**
 * The marks of the same points across runs, as ids and marks only (never a question, a point's text or a reply). A
 * run is the rows of one result file, or of several (a run asked by several processes). Per run: points ok of all,
 * cases passed, `WRONG` marks. `never`: the must-hold points (`c…`) with no `ok` in the first `baselines` runs, each
 * with its mark in every run (`-` when the run did not ask it), and `laterOk`, how many of them are ok in at least
 * two of the later runs.
 */
export function marksAcross(runs: ResultCase[][], baselines = 0) {
  const marked = runs.map(
    (rows) =>
      new Map(
        rows.flatMap((c) =>
          (c.points ?? []).map(
            (p) => [`${c.id} ${p.id}`, p.mark ?? "-"] as const
          )
        )
      )
  );
  const never = [...new Set(marked.flatMap((m) => [...m.keys()]))]
    .filter((key) => MUST_HOLD.test(key))
    .filter((key) =>
      marked.slice(0, baselines).every((m) => m.get(key) !== "ok")
    )
    .map((key) => ({ key, marks: marked.map((m) => m.get(key) ?? "-") }));
  return {
    laterOk: never.filter(
      (n) => n.marks.slice(baselines).filter((m) => m === "ok").length >= 2
    ).length,
    never,
    runs: runs.map((rows, i) => {
      const marks = [...(marked[i]?.values() ?? [])];
      return {
        cases: rows.length,
        passed: rows.filter((c) => c.passed).length,
        points: marks.length,
        pointsOk: marks.filter((m) => m === "ok").length,
        wrong: marks.filter((m) => m === "WRONG").length,
      };
    }),
  };
}

/** A run named on the command line: one result file's id, or several joined by `+`. */
export const readRun = (arg: string) =>
  arg.split("+").flatMap((id) => {
    const file = readJson<{ cases: ResultCase[] }>(join(RESULTS, `${id}.json`));
    if (!file) {
      throw new Error(`no result file ${id}`);
    }
    return file.cases;
  });

if (import.meta.main) {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: {
      across: { type: "boolean" },
      baselines: { type: "string" },
      from: { type: "string" },
      mode: { type: "string" },
      only: { type: "string" },
      run: { type: "boolean" },
      snapshot: { type: "string" },
    },
  });
  const mode = z
    .enum(["replay", "record", "fresh"])
    .default("replay")
    .parse(values.mode);
  if (values.across) {
    const across = marksAcross(
      positionals.map(readRun),
      Number(values.baselines ?? 0)
    );
    console.table(across.runs);
    console.table(across.never);
    console.log(`laterOk: ${across.laterOk} of ${across.never.length}`);
    const last = positionals.at(-1)?.split("+")[0];
    writeJson(join(RESULTS, `across-${last}.json`), across);
  } else if (values.snapshot) {
    const name = values.snapshot;
    console.log(await alone(() => makeSnapshot(name)));
  } else if (values.run) {
    const cases = readCases(values.only?.split(","));
    if (cases.length === 0) {
      throw new Error("no question case matches --only");
    }
    await alone(() => runCases(cases, mode, values.from));
  } else {
    console.table(countsOf(readCases(values.only?.split(","))));
  }
}
