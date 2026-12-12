// Slow tests (rule 13, owner, 10 Dec 2026): a test file over 5 s alone is deleted in the push that met it (its case
// re-homed first), and logged on #3004. A passing test step's report names the files over 8 s under load; each (the 5
// slowest at most) reruns alone, and one still over 5 s fails the step. Per-file times go to
// `derived/check/test-times.jsonl` either way. Exempt: a dated `slow-tests` row in `exemptions.json`.
import { existsSync } from "node:fs";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { iso, MIN, realTime, SECOND } from "@life/server/src/core/clock";
import { gitOut } from "@life/server/src/core/git";
import { oneAtATimeAcross } from "@life/server/src/core/lock";
import { parseScriptArgs } from "../shared/script-cli";
import { mapPool } from "../shared/worker-pool";
import { isExempt } from "./exemptions";
import { createAbortGroup, installSpawnGuard, startStep } from "./run-step";

installSpawnGuard();

const APPS_VOICE_SERVER_PATTERN =
  /^(?:apps\/voice-server|packages\/voice-db)\//u;

const RERUN_MINUTES = 5;
const TEST_TIMEOUT_MS = { other: 30_000, voice: 60_000 };
const STALL_MS = { other: 150_000, voice: 180_000 };
const FAILURE_TAIL_LINES = 12;
export const SLOW_SECONDS = 5;
// Load can inflate a healthy file; only the five slowest over 8 s rerun, with two workers.
const MAX_RERUNS = 5;
const LOADED_SECONDS = 8;
const TESTSUITE_TAG = /<testsuite\b(?<attrs>[^>]*)>/gu;
const ATTR_FILE = /\bfile="(?<value>[^"]+)"/u;
const ATTR_TIME = /\btime="(?<value>[\d.]+)"/u;
const ATTR_LINE = /\bline="/u;

const topLevelSuiteOf = (
  attrs: string
): { file: string; seconds: number } | undefined => {
  if (ATTR_LINE.test(attrs)) {
    return undefined;
  }
  const file = ATTR_FILE.exec(attrs)?.groups?.value;
  const rawTime = ATTR_TIME.exec(attrs)?.groups?.value;
  const seconds = rawTime === undefined ? Number.NaN : Number(rawTime);
  return file !== undefined && Number.isFinite(seconds)
    ? { file, seconds }
    : undefined;
};

const recordSuiteTime = (byFile: Map<string, number>, attrs: string): void => {
  const suite = topLevelSuiteOf(attrs);
  if (suite !== undefined) {
    const previous = byFile.get(suite.file);
    if (previous === undefined || suite.seconds > previous) {
      byFile.set(suite.file, suite.seconds);
    }
  }
};

/**
 * Each test file's seconds in a bun junit report. Only top-level file suites (no `line="..."` attribute, which Bun
 * puts on nested `describe()` suites) count, deduplicated by file so nested describes never overwrite file totals or
 * consume duplicate slow-test rerun slots. Pure.
 */
export const fileTimesOf = (
  junit: string
): { file: string; seconds: number }[] => {
  const byFile = new Map<string, number>();
  for (const match of junit.matchAll(TESTSUITE_TAG)) {
    recordSuiteTime(byFile, match.groups?.attrs ?? "");
  }
  return [...byFile.entries()].map(([file, seconds]) => ({ file, seconds }));
};

/** The files to rerun alone: over the limit in the loaded report, not exempt, slowest first, at most MAX_RERUNS. Pure. */
export const slowCandidatesOf = (
  times: { file: string; seconds: number }[],
  exempt: (file: string) => boolean
): { file: string; seconds: number }[] =>
  times
    .filter(
      (t: { file: string; seconds: number }): boolean =>
        t.seconds > LOADED_SECONDS && !exempt(t.file)
    )
    .toSorted(
      (
        a: { file: string; seconds: number },
        b: { file: string; seconds: number }
      ): number => b.seconds - a.seconds
    )
    .slice(0, MAX_RERUNS);

const rerunCmdOf = (file: string, isVoice: boolean): string[] => [
  "bun",
  "test",
  "--isolate",
  "--timeout",
  String(isVoice ? TEST_TIMEOUT_MS.voice : TEST_TIMEOUT_MS.other),
  "--preload",
  "./scripts/gates/note-test-file.ts",
  `./${file}`,
];

const formatRerunFailure = (
  file: string,
  outcome: { code: number; output: string }
): string => {
  const tail = outcome.output
    .trim()
    .split("\n")
    .slice(-FAILURE_TAIL_LINES)
    .join("\n");
  return `${file} failed on its slow-test rerun (code ${outcome.code}):\n${tail}`;
};

/** `file` run alone, in seconds, under process-group cleanup and stall protection. */
const secondsAlone = async (
  file: string,
  onStart?: (
    kill: (signal?: NodeJS.Signals) => unknown,
    noteDir: string
  ) => void
): Promise<number> => {
  const isVoice = APPS_VOICE_SERVER_PATTERN.test(file);
  const noteDir = `${process.cwd()}/derived/check/running/slow-${crypto.randomUUID()}`;
  const started = performance.now();
  const step = startStep(
    rerunCmdOf(file, isVoice),
    RERUN_MINUTES * MIN,
    noteDir,
    undefined,
    { maxMs: isVoice ? STALL_MS.voice : STALL_MS.other }
  );
  onStart?.(step.kill, noteDir);
  const outcome = await step.result.finally(() =>
    rm(noteDir, { force: true, recursive: true })
  );
  if (outcome.code !== 0) {
    throw new Error(formatRerunFailure(file, outcome));
  }
  return (performance.now() - started) / SECOND;
};

/** Bun's --timings format is an object of file paths to milliseconds; merge reports rather than losing the sibling suite. */
export const timingMapOf = (
  times: { file: string; seconds: number }[]
): Record<string, number> =>
  Object.fromEntries(
    times.map(
      ({
        file,
        seconds,
      }: {
        file: string;
        seconds: number;
      }): [string, number] => [file, seconds * SECOND]
    )
  );

/** Prunes deleted or moved test files from a `--timings` map so stale keys never accumulate. Pure. */
export const pruneTimingMap = (
  files: Record<string, number>,
  isPresent: (file: string) => boolean = existsSync
): Record<string, number> =>
  Object.fromEntries(
    Object.entries(files).filter(
      ([file, ms]) => Number.isFinite(ms) && ms >= 0 && isPresent(file)
    )
  );

const sharedTimingsPath = (name: string): string | undefined => {
  try {
    const common = gitOut(".", [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]);
    return common ? join(common, `life-${name}.json`) : undefined;
  } catch {
    return undefined;
  }
};

const readTimingFiles = async (
  path: string
): Promise<Record<string, number>> => {
  try {
    const raw: unknown = JSON.parse(await readFile(path, "utf8"));
    const files =
      typeof raw === "object" && raw !== null && "files" in raw
        ? raw.files
        : undefined;
    if (typeof files !== "object" || files === null) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(files).filter(
        (entry): entry is [string, number] => typeof entry[1] === "number"
      )
    );
  } catch {
    return {};
  }
};

const writeTimingAtomic = async (
  path: string,
  files: Record<string, number>
): Promise<void> => {
  const tmp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify({ files, version: 1 }));
  await rename(tmp, path);
};

/** Reuse the latest recorded file durations on the first optimized run, too. Timings never decide pass/fail. */
const readTimingLog = async (
  log: string
): Promise<{ file: string; seconds: number }[]> => {
  const byFile = new Map<string, number>();
  const contents = await Bun.file(log).text();
  for (const line of contents.split("\n").filter(Boolean)) {
    try {
      const row = JSON.parse(line);
      if (
        typeof row.file === "string" &&
        Number.isFinite(row.seconds) &&
        row.seconds >= 0
      ) {
        byFile.set(row.file, row.seconds);
      }
    } catch {
      /* A stopped check can leave its last timing line incomplete. */
    }
  }
  return [...byFile.entries()].map(([file, seconds]) => ({ file, seconds }));
};

const seedSuiteTimings = async (
  name: string,
  isVoice: boolean,
  logTimes: { file: string; seconds: number }[]
): Promise<void> => {
  const timingFile = `derived/check/${name}.json`;
  if (await Bun.file(timingFile).exists()) {
    return;
  }
  const sharedPath = sharedTimingsPath(name);
  const shared =
    sharedPath === undefined ? {} : await readTimingFiles(sharedPath);
  const fromLog = timingMapOf(
    logTimes.filter(
      ({ file }: { file: string; seconds: number }): boolean =>
        APPS_VOICE_SERVER_PATTERN.test(file) === isVoice
    )
  );
  const merged = pruneTimingMap({ ...shared, ...fromLog });
  if (Object.keys(merged).length > 0) {
    await writeTimingAtomic(timingFile, merged);
  }
};

export const prepareTestTimings = async (): Promise<void> => {
  await mkdir("derived/check", { recursive: true });
  const log = "derived/check/test-times.jsonl";
  const hasLog = await Bun.file(log).exists();
  const logTimes = hasLog ? await readTimingLog(log) : [];
  const suites: readonly (readonly [string, boolean])[] = [
    ["test-times", false],
    ["voice-test-times", true],
  ];
  await Promise.all(
    suites.map(
      ([name, isVoice]: readonly [string, boolean]): Promise<void> =>
        seedSuiteTimings(name, isVoice, logTimes)
    )
  );
};

const syncSharedTimings = async (
  suiteName: string,
  merged: Record<string, number>
): Promise<void> => {
  const sharedPath = sharedTimingsPath(suiteName);
  if (sharedPath === undefined) {
    return;
  }
  try {
    const serialized = oneAtATimeAcross(`${sharedPath}.lock`);
    await serialized(async (): Promise<void> => {
      const existing = await readTimingFiles(sharedPath);
      await writeTimingAtomic(
        sharedPath,
        pruneTimingMap({ ...existing, ...merged })
      );
    });
  } catch {
    // Shared timing cache is purely an optimization; never fail the check on lock contention.
  }
};

const persistSuiteTimings = async (
  report: string,
  times: { file: string; seconds: number }[]
): Promise<void> => {
  await mkdir("derived/check", { recursive: true });
  const at = iso(realTime());
  await appendFile(
    "derived/check/test-times.jsonl",
    times
      .map(
        (t: { file: string; seconds: number }): string =>
          `${JSON.stringify({ at, ...t })}\n`
      )
      .join("")
  );
  // Each suite has its own timings file: concurrent voice/server reports cannot overwrite one another.
  const suiteName = report.includes("voice test-")
    ? "voice-test-times"
    : "test-times";
  const timingFile = `derived/check/${suiteName}.json`;
  const merged = pruneTimingMap({
    ...(await readTimingFiles(timingFile)),
    ...timingMapOf(times),
  });
  await writeTimingAtomic(timingFile, merged);
  await syncSharedTimings(suiteName, merged);
};

const runSlowCheck = async (
  report: string,
  onStart?: (
    kill: (signal?: NodeJS.Signals) => unknown,
    noteDir: string
  ) => void
): Promise<0 | 1> => {
  const times = fileTimesOf(await readFile(report, "utf8"));
  await persistSuiteTimings(report, times);
  const candidates = slowCandidatesOf(times, (file: string): boolean =>
    isExempt("slow-tests", file)
  );
  const measured = await mapPool(
    candidates,
    2,
    async (t: {
      file: string;
      seconds: number;
    }): Promise<{ alone: number; file: string; seconds: number }> => ({
      ...t,
      alone: await secondsAlone(t.file, onStart),
    })
  );
  const slow = measured.filter((t): boolean => t.alone > SLOW_SECONDS);
  for (const t of slow) {
    console.error(
      `  slow: ${t.file} took ${t.alone.toFixed(1)} s alone (over ${SLOW_SECONDS} s): delete it in this push, its case re-homed first (rule 13, log it on #3004)`
    );
  }
  return slow.length > 0 ? 1 : 0;
};

if (import.meta.main) {
  const usage = "Usage: bun scripts/gates/slow-tests.ts <junit report>";
  const [report] = parseScriptArgs({
    allowPositionals: true,
    options: {},
    usage,
  }).positionals;
  if (!report) {
    console.error(usage);
    process.exit(2);
  }
  const ownTmp = Bun.env.LIFE_CHECK_RUN_TMP
    ? undefined
    : await mkdtemp(join(tmpdir(), "life-slow-"));
  if (ownTmp !== undefined) {
    Bun.env.TMPDIR = `${ownTmp}/`;
  }
  const abort = createAbortGroup();
  if (ownTmp !== undefined) {
    abort.addDir(ownTmp);
  }
  let code = 1;
  try {
    code = await runSlowCheck(report, (kill, dir): void => {
      abort.addKill(kill);
      abort.addDir(dir);
    });
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`
    );
  } finally {
    if (ownTmp !== undefined) {
      await rm(ownTmp, { force: true, recursive: true });
    }
  }
  process.exit(code);
}
