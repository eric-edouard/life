// The gate's two flaky-test guards (owner's yes, 9 Dec 2026; docs/operations.md, "The check"): a test file a push adds
// or changes runs 10 times (`bun scripts/flaky-tests.ts <files…>`, a step of the check), and a failing test step whose
// every failing file passes alone twice is a flake, not the push's fault: reported, filed, and let through.
import { appendFileSync, mkdirSync } from "node:fs";
import { loadavg } from "node:os";
import process from "node:process";
import { iso, realTime } from "@life/server/src/core/clock";

const FLAKY_LOG = "derived/check/flaky.jsonl";
const RUNS = 10;
const AT_ONCE = 10;
const FILE_HEADER = /^(\S+\.test\.tsx?):$/;
const FAIL = /^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/;
const UNHANDLED = "# Unhandled error between tests";

/** A failed test in `bun test`'s output: its file, its name and the error it last printed. */
interface FailedTest {
  assertion: string;
  file: string;
  test: string;
}

/** The failed tests in `bun test`'s output: each under its file's header line, a file-level error included. */
export function failedTestsOf(output: string): FailedTest[] {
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
    } else if (file && line === UNHANDLED) {
      unhandled = { assertion: "", file, test: "unhandled error" };
      failed.push(unhandled);
    }
  }
  return failed;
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

/** One run of a test file alone, under the check's per-test limit (the voice server's is longer). */
const passesAlone = async (file: string) =>
  (await Bun.spawn(
    [
      "bun",
      "test",
      "--isolate",
      "--timeout",
      file.startsWith("apps/voice/") ? "60000" : "30000",
      `./${file}`,
    ],
    { stderr: "ignore", stdout: "ignore" }
  ).exited) === 0;

/** Files a debt issue with `gh`: a new one per test, or a comment on its open one. Never stops the push. */
async function fileIssue(failed: FailedTest, load: string) {
  const title = `Flaky: ${failed.test}`;
  const body = `\`${failed.file}\` failed in the check, then passed alone twice (load ${load}).\n\n\`\`\`\n${failed.assertion}\n\`\`\``;
  const open =
    await Bun.$`gh issue list --state open --label debt --search ${`in:title "${title}"`} --json number,title`
      .nothrow()
      .quiet();
  const same = (
    open.exitCode === 0
      ? (JSON.parse(open.text()) as { number: number; title: string }[])
      : []
  ).find((i) => i.title === title);
  const filed = same
    ? await Bun.$`gh issue comment ${same.number} --body ${body}`
        .nothrow()
        .quiet()
    : await Bun.$`gh issue create --label debt --title ${title} --body ${body}`
        .nothrow()
        .quiet();
  if (filed.exitCode !== 0) {
    console.error(`  could not file "${title}": ${filed.stderr.toString()}`);
  }
}

/**
 * Whether the test step's failures (its `output`) were only flaky: each failing file runs alone twice; if all pass and
 * none is in `changed`, they are logged to `derived/check/flaky.jsonl`, filed as debt issues, and the push goes on.
 */
export async function excuseFlaky(output: string, changed: Set<string>) {
  const failed = failedTestsOf(output);
  const files = [...new Set(failed.map((f) => f.file))];
  if (files.length === 0 || files.some((f) => changed.has(f))) {
    return false;
  }
  const alone: Record<string, boolean[]> = {};
  for (const f of files) {
    // biome-ignore lint/performance/noAwaitInLoops: alone means one at a time, so load cannot fail it again
    alone[f] = [await passesAlone(f), await passesAlone(f)];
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
  // One issue a title: two failures of one test name file once.
  await Promise.all(
    failed
      .filter((f, i) => failed.findIndex((g) => g.test === f.test) === i)
      .map((f) => fileIssue(f, load))
  );
  return true;
}

/** Runs each of `files` RUNS times, AT_ONCE at a time; the files with any failed run, as "<file>: 3/10 failed: flaky". */
async function repeatTests(files: string[]) {
  const runs = files.flatMap((f) => Array.from({ length: RUNS }, () => f));
  const failures = new Map<string, number>();
  for (let i = 0; i < runs.length; i += AT_ONCE) {
    const batch = runs.slice(i, i + AT_ONCE);
    // biome-ignore lint/performance/noAwaitInLoops: one batch at a time bounds the load
    const passed = await Promise.all(batch.map(passesAlone));
    batch.forEach((f, j) => {
      if (!passed[j]) {
        failures.set(f, (failures.get(f) ?? 0) + 1);
      }
    });
  }
  return [...failures].map(
    ([f, n]) => `${f}: ${n}/${RUNS} failed: flaky (inject a clock or a trigger)`
  );
}

if (import.meta.main) {
  const flaky = await repeatTests(process.argv.slice(2));
  console.log(flaky.join("\n"));
  process.exit(flaky.length > 0 ? 1 : 0);
}
