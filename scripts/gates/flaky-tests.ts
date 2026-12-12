// The gate's two flaky-test guards (owner's yes, 9 Dec 2026; docs/operations.md, "The check"): a test file a push adds
// runs 10 times and one it edits 3 (`bun scripts/gates/flaky-tests.ts <edited…> --new <added…>`, a step of the check; his
// pick of 9 Dec: 10 for all took 14 minutes on a landing of 128 files), and a failing test step whose
// every failing file passes alone twice is a flake: logged once on the rebuild's tracker (#3004) and still failing the
// step until the push deletes it (rule 13, owner, 10 Dec 2026: a flaky test is removed in the same push).

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, loadavg, tmpdir } from "node:os";
import { join, relative } from "node:path";
import process from "node:process";
import { iso, MIN, realTime } from "@life/server/src/core/clock";
import { parseScriptArgs } from "../shared/script-cli";
import { mapPool } from "../shared/worker-pool";
import { createAbortGroup, installSpawnGuard, startStep } from "./run-step";
import { maskCredentials } from "./scrub-check";

installSpawnGuard();

const VOICE_TEST_FILE = /^(?:apps\/voice-server|packages\/voice-db)\//u;
const STALL_MS = { other: 150_000, voice: 180_000 };
const FAILURE_TAIL_LINES = 12;

const IMPORT_PATTERN = /\bimport\s*["']/u;
const ASYNC_AWAIT_PROMISE_PATTERN =
  /\b(?:async|await|Promise|setTimeout|setInterval|spawn|spawnSync|watch|sleep|fetch|require|Bun|process|Date|performance|crypto|random|mock|spyOn|import\s*\()\b/u;
const IMPORT_FROM_PATTERN =
  /\b(?:import|export)\b[^;]*?\bfrom\s*["'](?<capture1>[^"']+)["']/gu;

const FLAKY_LOG = "derived/check/flaky.jsonl";
const RUNS_NEW = 10;
const RUNS_EDITED = 3;
const RUNS_SYNC_EDITED = 2;
const RUNS_SYNC_NEW = 3;
const AT_ONCE = 6;
// bun's summary: its fail count includes the unhandled errors, which it also counts as errors.
const SUMMARY_FAIL = /^\s*(?<capture1>\d+) fail$/mu;
const SUMMARY_ERROR = /^\s*(?<capture1>\d+) errors?$/mu;
// A crashed `--parallel` worker prints only this, no `(fail)` line: `✗ <file> (worker crashed: exit code 1)`.
const CRASHED = /^✗ /mu;
const TESTCASE =
  /<testcase\b(?<capture1>[^>]*?)(?:\/>|>(?<capture2>[\s\S]*?)<\/testcase>)/gu;
const FAILURE = /<failure\b(?<capture1>[^>]*)(?:\/>|>[\s\S]*?<\/failure>)/u;
const FAILURE_START = /<failure\b/gu;
const RELATIVE_PREFIX = /^\.\//u;
const XML_ENTITY = /&(?<capture1>#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi;

/** A failed test in Bun's report: its file, its name and its reported error. */
interface FailedTest {
  assertion: string;
  file: string;
  test: string;
}

const decodeXml = (value: string): string =>
  value.replace(XML_ENTITY, (_: string, entity: string): string => {
    if (entity.startsWith("#")) {
      return String.fromCodePoint(
        Number.parseInt(
          entity.slice(entity[1] === "x" ? 2 : 1),
          entity[1] === "x" ? 16 : 10
        )
      );
    }
    return (
      (
        { amp: "&", apos: "'", gt: ">", lt: "<", quot: '"' } as Record<
          string,
          string
        >
      )[entity] ?? ""
    );
  });
const xmlAttributeOf = (
  text: string | undefined,
  key: string
): string | undefined => {
  const value = new RegExp(`(?:^|\\s)${key}="([^"<>]*)"`).exec(text ?? "")?.[1];
  return value === undefined ? undefined : decodeXml(value);
};

/** One failed testcase, or null when Bun names no real test (a crash, an interrupt). */
const failedTestOf = (
  testcase: string | undefined,
  failure: string | undefined
): FailedTest | undefined => {
  const file = xmlAttributeOf(testcase, "file");
  const test = xmlAttributeOf(testcase, "name");
  const isUnnamed =
    file === undefined ||
    file.length === 0 ||
    test === undefined ||
    test.length === 0 ||
    [
      "(worker crashed)",
      "(aborted)",
      "(interrupted)",
      "(unhandled error)",
    ].includes(test);
  return isUnnamed
    ? undefined
    : {
        assertion: xmlAttributeOf(failure, "message") ?? "",
        file: file.startsWith("/")
          ? relative(process.cwd(), file)
          : file.replace(RELATIVE_PREFIX, ""),
        test,
      };
};

/** Bun's own per-test file identity; console totals also cover errors its XML omits. */
export const reportedFailuresOf = (
  output: string,
  report: string
): FailedTest[] | null => {
  const count = SUMMARY_FAIL.exec(output)?.[1];
  if (
    CRASHED.test(output) ||
    Number(SUMMARY_ERROR.exec(output)?.[1] ?? 0) > 0 ||
    count === undefined ||
    !report.trimEnd().endsWith("</testsuites>")
  ) {
    return null;
  }
  const failed: FailedTest[] = [];
  try {
    for (const match of report.matchAll(TESTCASE)) {
      const body = match[2] ?? "";
      const failure = FAILURE.exec(body);
      if (!failure) {
        continue;
      }
      const row = failedTestOf(match[1], failure[1]);
      if (row === undefined) {
        return null;
      }
      failed.push(row);
    }
  } catch {
    return null;
  }
  return Number(count) === failed.length &&
    failed.length === [...report.matchAll(FAILURE_START)].length
    ? failed
    : null;
};

/**
 * Whether a failed test step was only flaky: every failing file passed both of its runs alone (`alone`), and none is a
 * file the push changed (the 10 runs judge those). No failing file found (a crash, a time limit) is never flaky.
 */
export const isOnlyFlaky = (
  failedFiles: string[],
  alone: Record<string, boolean[]>,
  changed: Set<string>
): boolean =>
  failedFiles.length > 0 &&
  failedFiles.every(
    (f: string): boolean =>
      !changed.has(f) &&
      (alone[f]?.length ?? 0) >= 2 &&
      (alone[f] ?? []).every(Boolean)
  );

/** A rerun's wall-clock limit: a test spinning in a synchronous loop outlives bun's `--timeout`. */
const RERUN_MINUTES = 5;
const RERUN_LIMIT_MS = RERUN_MINUTES * MIN;
const GH_LIMIT_MS = 20_000;

/**
 * One run of a test file alone, under the check's per-test limit (voice's is longer), a stall guard, and a wall-clock
 * limit; `onStart` gets its kill, so a stopped check stops it too. Returns pass status plus captured output.
 */
const runAlone = async (
  file: string,
  onStart: (
    kill: (signal?: NodeJS.Signals) => unknown
  ) => void = (): undefined => undefined
): Promise<{ code: number; ok: boolean; output: string }> => {
  const isVoice = VOICE_TEST_FILE.test(file);
  const noteDir = `${process.cwd()}/derived/check/running/rerun-${crypto.randomUUID()}`;
  try {
    const { kill, result } = startStep(
      [
        "bun",
        "test",
        "--isolate",
        "--timeout",
        isVoice ? "60000" : "30000",
        "--preload",
        "./scripts/gates/note-test-file.ts",
        `./${file}`,
      ],
      RERUN_LIMIT_MS,
      noteDir,
      undefined,
      { maxMs: isVoice ? STALL_MS.voice : STALL_MS.other }
    );
    onStart(kill);
    const { code, output } = await result;
    return { code, ok: code === 0, output };
  } finally {
    await rm(noteDir, { force: true, recursive: true });
  }
};

const passesAlone = async (
  file: string,
  onStart: (
    kill: (signal?: NodeJS.Signals) => unknown
  ) => void = (): undefined => undefined
): Promise<boolean> => (await runAlone(file, onStart)).ok;

/** `gh`'s output, or null when it fails or outlives GH_LIMIT_MS. */
const runGh = async (args: string[]): Promise<string | null> => {
  const { code, output } = await startStep(
    ["gh", ...args],
    GH_LIMIT_MS,
    `${process.cwd()}/derived/check/running/gh`
  ).result;
  return code === 0 ? output : null;
};

/** The assertion as filed or logged: his home folder, the checkout's path and any credential left out. */
const redacted = (text: string): string =>
  maskCredentials(
    text.replaceAll(homedir(), "~").replaceAll(process.cwd(), ".")
  );

/** The rebuild's tracker of slow and flaky test purges (rule 13). */
export const FLAKY_TRACKER = 3004;

/** The tracker comment a flake writes: each failing file, its tests and errors, and what the push must do. Pure. */
export const flakyCommentOf = (failed: FailedTest[], load: string): string => {
  const files = [...new Set(failed.map((f: FailedTest): string => f.file))];
  return files
    .map((file: string): string =>
      [
        `\`${file}\` failed in the check, then passed alone twice (load ${load}): delete it in this push (rule 13).`,
        ...failed
          .filter((f: FailedTest): boolean => f.file === file)
          .map(
            (f: FailedTest): string =>
              `- ${f.test}: ${f.assertion ? `\`${f.assertion}\`` : "no error printed (a time limit)"}`
          ),
      ].join("\n")
    )
    .join("\n\n");
};

/**
 * Whether the test step's failures (its `output`) were only flaky: each failing file runs alone twice; if all pass and
 * none is in `changed`, they are logged to `derived/check/flaky.jsonl` and once on #3004. The step fails either way: a
 * flake is deleted in the push that met it (rule 13); this only names it as one.
 * A file the push changed fails at once; the reruns wait for `othersDone` (the check's other steps), so they run on a
 * quieter Mac (#2709). `onRerun` gets each rerun's kill, for the check to stop with the rest.
 */
export const confirmFlaky = async (
  output: string,
  changed: Set<string>,
  onRerun: (kill: (signal?: NodeJS.Signals) => unknown) => void,
  othersDone: Promise<unknown>,
  report: string
): Promise<boolean> => {
  const found = reportedFailuresOf(output, report);
  if (!found) {
    return false;
  }
  const failed = found.map(
    (f: FailedTest): { assertion: string; file: string; test: string } => ({
      ...f,
      assertion: redacted(f.assertion),
    })
  );
  const files = [
    ...new Set(
      failed.map(
        (f: { assertion: string; file: string; test: string }): string => f.file
      )
    ),
  ];
  if (
    files.length === 0 ||
    files.some((f: string): boolean => changed.has(f))
  ) {
    return false;
  }
  await othersDone;
  const alone: Record<string, boolean[]> = {};
  for (const f of files) {
    // biome-ignore lint/performance/noAwaitInLoops: alone means one at a time, so load cannot fail it again
    alone[f] = [await passesAlone(f, onRerun), await passesAlone(f, onRerun)];
  }
  if (!isOnlyFlaky(files, alone, changed)) {
    return false;
  }
  const load = loadavg()
    .map((l: number): string => l.toFixed(1))
    .join(" ");
  mkdirSync("derived/check", { recursive: true });
  for (const f of failed) {
    console.log(
      `  flaky, passed alone twice: ${f.file} "${f.test}" (load ${load})`
    );
    appendFileSync(
      FLAKY_LOG,
      `${JSON.stringify({ at: iso(realTime()), load, ...f })}\n`
    );
  }
  const commented = await runGh([
    "issue",
    "comment",
    String(FLAKY_TRACKER),
    "--body",
    flakyCommentOf(failed, load),
  ]);
  if (commented === null) {
    console.error(`  could not log the flake on #${FLAKY_TRACKER}`);
  }
  return true;
};

/** Each file's runs: a file the push adds `RUNS_NEW`, one it edits `RUNS_EDITED`, from the step's `<edited…> --new <added…>`. Pure. */
export const repeatsOf = (
  argv: string[],
  sourceOf?: (file: string) => string
): { file: string; runs: number }[] => {
  const { tokens } = parseScriptArgs(
    {
      allowPositionals: true,
      options: {
        new: { type: "boolean" },
      },
      tokens: true,
    },
    argv
  );
  const at = tokens.findIndex(
    (token): boolean => token.kind === "option" && token.name === "new"
  );
  const filesOf = (slice: typeof tokens): string[] =>
    slice.flatMap((token): string[] =>
      token.kind === "positional" ? [token.value] : []
    );
  const edited = filesOf(at === -1 ? tokens : tokens.slice(0, at));
  const added = at === -1 ? [] : filesOf(tokens.slice(at + 1));
  return [
    ...edited.map((file: string): { file: string; runs: number } => ({
      file,
      runs:
        sourceOf !== undefined && isPureSyncTest(sourceOf(file))
          ? RUNS_SYNC_EDITED
          : RUNS_EDITED,
    })),
    ...added.map((file: string): { file: string; runs: number } => ({
      file,
      runs:
        sourceOf !== undefined && isPureSyncTest(sourceOf(file))
          ? RUNS_SYNC_NEW
          : RUNS_NEW,
    })),
  ];
};

/** Only local, synchronous tests qualify: any dependency outside bun:test or a concurrency primitive keeps full repeats. */
export const isPureSyncTest = (source: string): boolean =>
  !(IMPORT_PATTERN.test(source) || ASYNC_AWAIT_PROMISE_PATTERN.test(source)) &&
  [...source.matchAll(IMPORT_FROM_PATTERN)].every(
    (match: RegExpExecArray): boolean => match[1] === "bun:test"
  );

/** Formats a failing file's repeat summary with its exact failure count and first failure's tail output. Pure. */
export const formatRepeatFailure = (
  file: string,
  runs: number,
  outcomes: { code: number; ok: boolean; output: string }[]
): string | undefined => {
  const failed = outcomes.filter((o) => !o.ok);
  const [sample] = failed;
  if (sample === undefined) {
    return undefined;
  }
  const tail = sample.output
    .trim()
    .split("\n")
    .slice(-FAILURE_TAIL_LINES)
    .join("\n");
  return tail
    ? `${file}: ${failed.length}/${runs} failed (code ${sample.code}): flaky (inject a clock or a trigger)\n${tail}`
    : `${file}: ${failed.length}/${runs} failed (code ${sample.code}): flaky (inject a clock or a trigger)`;
};

/**
 * Each repeat runs in its own process so stateful tests get a fresh data copy (`--rerun-each` in one process keeps
 * files a test wrote across passes); workers take the next run immediately.
 */
const repeatTests = async (
  repeats: { file: string; runs: number }[],
  onStart?: (kill: (signal?: NodeJS.Signals) => unknown) => void
): Promise<string[]> => {
  const jobs = repeats.flatMap(({ file, runs }): string[] =>
    Array.from({ length: runs }, (): string => file)
  );
  const outcomes = await mapPool(
    jobs,
    AT_ONCE,
    (file: string): Promise<{ code: number; ok: boolean; output: string }> =>
      runAlone(file, onStart)
  );
  return repeats.flatMap(({ file, runs }): string[] => {
    const forFile = outcomes.filter(
      (_outcome, index: number): boolean => jobs[index] === file
    );
    const report = formatRepeatFailure(file, runs, forFile);
    return report ? [report] : [];
  });
};

if (import.meta.main) {
  const hasRunTmp =
    Bun.env.LIFE_CHECK_RUN_TMP !== undefined &&
    Bun.env.LIFE_CHECK_RUN_TMP.length > 0;
  const ownTmp = hasRunTmp
    ? undefined
    : await mkdtemp(join(tmpdir(), "life-flaky-"));
  if (ownTmp !== undefined) {
    Bun.env.TMPDIR = `${ownTmp}/`;
  }
  const abort = createAbortGroup();
  if (ownTmp !== undefined) {
    abort.addDir(ownTmp);
  }
  let code = 1;
  try {
    const flaky = await repeatTests(
      repeatsOf(process.argv.slice(2), (file: string): string =>
        readFileSync(file, "utf8")
      ),
      (kill): void => {
        abort.addKill(kill);
      }
    );
    if (flaky.length > 0) {
      process.stderr.write(`${flaky.join("\n\n")}\n`);
    }
    code = flaky.length > 0 ? 1 : 0;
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
