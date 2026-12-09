// The gate's two flaky-test guards (owner's yes, 9 Dec 2026; docs/operations.md, "The check"): a test file a push adds
// runs 10 times and one it edits 3 (`bun scripts/flaky-tests.ts <edited…> --new <added…>`, a step of the check; his
// pick of 9 Dec: 10 for all took 14 minutes on a landing of 128 files), and a failing test step whose
// every failing file passes alone twice is a flake, not the push's fault: reported, filed, and let through.
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir, loadavg } from "node:os";
import { relative } from "node:path";
import process from "node:process";
import { iso, realTime } from "@life/server/src/core/clock";
import { startStep } from "./run-step";

const FLAKY_LOG = "derived/check/flaky.jsonl";
const RUNS_NEW = 10;
const RUNS_EDITED = 3;
const AT_ONCE = 6;
const FILE_HEADER = /^(\S+\.test\.tsx?):$/;
const FAIL = /^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/;
const UNHANDLED = "# Unhandled error between tests";
// bun's summary: its fail count includes the unhandled errors, which it also counts as errors.
const SUMMARY_FAIL = /^\s*(\d+) fail$/m;
const SUMMARY_ERROR = /^\s*(\d+) errors?$/m;
// A crashed `--parallel` worker prints only this, no `(fail)` line: `✗ <file> (worker crashed: exit code 1)`.
const CRASHED = /^✗ /m;
const PARALLEL = /\b\d+[x×] PARALLEL\b/;
const TESTCASE = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
const FAILURE = /<failure\b([^>]*)(?:\/>|>[\s\S]*?<\/failure>)/;
const FAILURE_START = /<failure\b/g;
const RELATIVE_PREFIX = /^\.\//;
const XML_ENTITY = /&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi;

/** A failed test in `bun test`'s output: its file, its name and the error it last printed. */
interface FailedTest {
  assertion: string;
  file: string;
  test: string;
}

/**
 * The failed tests in `bun test`'s output: each under its file's header line, a file-level error included. Null when
 * the output holds a failure it cannot name (a crashed worker, an error before any file, a summary counting more).
 */
export function failedTestsOf(output: string): FailedTest[] | null {
  const failed: FailedTest[] = [];
  let file = "";
  let assertion = "";
  // A file-level error prints its error after its marker; a failed test, before its `(fail)` line.
  let unhandled: FailedTest | undefined;
  for (const line of output.split("\n")) {
    const header = FILE_HEADER.exec(line)?.[1];
    const name = FAIL.exec(line)?.[1];
    if (header) {
      file = header;
      assertion = "";
      unhandled = undefined;
    } else if (line.startsWith("error: ")) {
      assertion = line;
      if (unhandled && !unhandled.assertion) {
        unhandled.assertion = line;
      }
    } else if (file && name) {
      failed.push({ assertion, file, test: name });
      // A timed-out test prints no `error:` line: it must not take the previous one.
      assertion = "";
    } else if (line === UNHANDLED) {
      if (!file) {
        return null;
      }
      unhandled = { assertion: "", file, test: "unhandled error" };
      failed.push(unhandled);
    }
  }
  const fails = SUMMARY_FAIL.exec(output)?.[1];
  const errors = Number(SUMMARY_ERROR.exec(output)?.[1] ?? 0);
  const unhandledCount = failed.filter(
    (f) => f.test === "unhandled error"
  ).length;
  if (
    PARALLEL.test(output) ||
    CRASHED.test(output) ||
    fails === undefined ||
    Number(fails) > failed.length ||
    errors > unhandledCount
  ) {
    return null;
  }
  return failed;
}

const decodeXml = (value: string) =>
  value.replace(XML_ENTITY, (_, entity: string) => {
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
const xmlAttributeOf = (text: string | undefined, key: string) => {
  const value = new RegExp(`(?:^|\\s)${key}="([^"<>]*)"`).exec(text ?? "")?.[1];
  return value === undefined ? undefined : decodeXml(value);
};

/** Bun's own per-test file identity; console totals also cover errors its XML omits. */
export function reportedFailuresOf(
  output: string,
  report: string
): FailedTest[] | null {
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
      const file = xmlAttributeOf(match[1], "file");
      const test = xmlAttributeOf(match[1], "name");
      if (
        !(file && test) ||
        [
          "(worker crashed)",
          "(aborted)",
          "(interrupted)",
          "(unhandled error)",
        ].includes(test)
      ) {
        return null;
      }
      failed.push({
        assertion: xmlAttributeOf(failure[1], "message") ?? "",
        file: file.startsWith("/")
          ? relative(process.cwd(), file)
          : file.replace(RELATIVE_PREFIX, ""),
        test,
      });
    }
  } catch {
    return null;
  }
  return Number(count) === failed.length &&
    failed.length === [...report.matchAll(FAILURE_START)].length
    ? failed
    : null;
}

/**
 * Whether a failed test step was only flaky: every failing file passed both of its runs alone (`alone`), and none is a
 * file the push changed (the 10 runs judge those). No failing file found (a crash, a time limit) is never flaky.
 */
export const isOnlyFlaky = (
  failedFiles: string[],
  alone: Record<string, boolean[]>,
  changed: Set<string>
) =>
  failedFiles.length > 0 &&
  failedFiles.every(
    (f) =>
      !changed.has(f) &&
      (alone[f]?.length ?? 0) >= 2 &&
      (alone[f] ?? []).every(Boolean)
  );

/** A rerun's wall-clock limit: a test spinning in a synchronous loop outlives bun's `--timeout`. */
const RERUN_LIMIT_MS = 5 * 60_000;
const GH_LIMIT_MS = 20_000;

/**
 * One run of a test file alone, under the check's per-test limit (the voice server's is longer) and a wall-clock one;
 * `onStart` gets its kill, so a stopped check stops it too.
 */
const passesAlone = async (
  file: string,
  onStart: (kill: () => unknown) => void = () => undefined
) => {
  const { kill, result } = startStep(
    [
      "bun",
      "test",
      "--isolate",
      "--timeout",
      file.startsWith("apps/voice/") ? "60000" : "30000",
      `./${file}`,
    ],
    RERUN_LIMIT_MS,
    `${process.cwd()}/derived/check/running/rerun`
  );
  onStart(kill);
  return (await result).code === 0;
};

/** `gh`'s output, or null when it fails or outlives GH_LIMIT_MS. */
async function runGh(args: string[]) {
  const { code, output } = await startStep(
    ["gh", ...args],
    GH_LIMIT_MS,
    `${process.cwd()}/derived/check/running/gh`
  ).result;
  return code === 0 ? output : null;
}

/** The assertion as filed or logged: his home folder and the checkout's path left out. */
const redacted = (text: string) =>
  text.replaceAll(homedir(), "~").replaceAll(process.cwd(), ".");

/**
 * The debt issues a flake files: one a failing file, its tests and their errors in the body. A file is the unit the
 * reruns prove, and bun's error line (`expect(received).toBe(expected)`) tells no two causes apart.
 */
export function flakyIssuesOf(failed: FailedTest[], load: string) {
  const files = [...new Set(failed.map((f) => f.file))];
  return files.map((file) => ({
    body: [
      `\`${file}\` failed in the check, then passed alone twice (load ${load}).`,
      ...failed
        .filter((f) => f.file === file)
        .map(
          (f) =>
            `- ${f.test}: ${f.assertion ? `\`${f.assertion}\`` : "no error printed (a time limit)"}`
        ),
    ].join("\n\n"),
    title: `Flaky: ${file}`,
  }));
}

/** Files a debt issue with `gh`: a new one, or a comment on its open one of the same title. Never stops the push. */
async function fileIssue({ body, title }: { body: string; title: string }) {
  const open = await runGh([
    "issue",
    "list",
    "--state",
    "open",
    "--label",
    "debt",
    "--limit",
    "1000",
    "--json",
    "number,title",
  ]);
  let issues: { number: number; title: string }[];
  try {
    issues = JSON.parse(open ?? "");
  } catch {
    console.error(`  could not file "${title}": no open issues read`);
    return;
  }
  const same = issues.find((i) => i.title === title);
  const filed = same
    ? await runGh(["issue", "comment", String(same.number), "--body", body])
    : await runGh([
        "issue",
        "create",
        "--label",
        "debt",
        "--title",
        title,
        "--body",
        body,
      ]);
  if (filed === null) {
    console.error(`  could not file "${title}"`);
  }
}

/**
 * Whether the test step's failures (its `output`) were only flaky: each failing file runs alone twice; if all pass and
 * none is in `changed`, they are logged to `derived/check/flaky.jsonl`, filed as debt issues, and the push goes on.
 * A file the push changed fails at once; the reruns wait for `othersDone` (the check's other steps), so they run on a
 * quieter Mac (#2709). `onRerun` gets each rerun's kill, for the check to stop with the rest.
 */
export async function excuseFlaky(
  output: string,
  changed: Set<string>,
  onRerun: (kill: () => unknown) => void,
  othersDone: Promise<unknown>,
  report?: string
) {
  const found =
    report === undefined
      ? failedTestsOf(output)
      : reportedFailuresOf(output, report);
  if (!found) {
    return false;
  }
  const failed = found.map((f) => ({ ...f, assertion: redacted(f.assertion) }));
  const files = [...new Set(failed.map((f) => f.file))];
  if (files.length === 0 || files.some((f) => changed.has(f))) {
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
    .map((l) => l.toFixed(1))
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
  await Promise.all(flakyIssuesOf(failed, load).map(fileIssue));
  return true;
}

/** Each file's runs: a file the push adds `RUNS_NEW`, one it edits `RUNS_EDITED`, from the step's `<edited…> --new <added…>`. Pure. */
export function repeatsOf(argv: string[]) {
  const at = argv.indexOf("--new");
  const edited = at === -1 ? argv : argv.slice(0, at);
  const added = at === -1 ? [] : argv.slice(at + 1);
  return [
    ...edited.map((file) => ({ file, runs: RUNS_EDITED })),
    ...added.map((file) => ({ file, runs: RUNS_NEW })),
  ];
}

/** Runs each file its runs, AT_ONCE at a time; the files with any failed run, as "<file>: 3/10 failed: flaky". */
async function repeatTests(repeats: { file: string; runs: number }[]) {
  const runs = repeats.flatMap((r) =>
    Array.from({ length: r.runs }, () => r.file)
  );
  const of = new Map(repeats.map((r) => [r.file, r.runs]));
  const failures = new Map<string, number>();
  for (let i = 0; i < runs.length; i += AT_ONCE) {
    const batch = runs.slice(i, i + AT_ONCE);
    // biome-ignore lint/performance/noAwaitInLoops: one batch at a time bounds the load
    const passed = await Promise.all(batch.map((f) => passesAlone(f)));
    batch.forEach((f, j) => {
      if (!passed[j]) {
        failures.set(f, (failures.get(f) ?? 0) + 1);
      }
    });
  }
  return [...failures].map(
    ([f, n]) =>
      `${f}: ${n}/${of.get(f)} failed: flaky (inject a clock or a trigger)`
  );
}

if (import.meta.main) {
  const flaky = await repeatTests(repeatsOf(process.argv.slice(2)));
  console.log(flaky.join("\n"));
  process.exit(flaky.length > 0 ? 1 : 0);
}
