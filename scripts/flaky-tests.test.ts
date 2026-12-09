import { expect, test } from "bun:test";
import {
  excuseFlaky,
  failedTestsOf,
  flakyIssuesOf,
  isOnlyFlaky,
  repeatsOf,
  reportedFailuresOf,
} from "./flaky-tests";

// Regression case: flaky-test-never-stalls-a-push. A test failing only at load 40+ blocked his pushes (Dec 2026).

test("a failure is flaky only when every failing file passed alone twice and the push changed none", () => {
  const files = ["scripts/a.test.ts", "scripts/b.test.ts"];
  const none = new Set<string>();
  const passed = { "scripts/a.test.ts": [true, true] };
  expect(
    isOnlyFlaky(files, { ...passed, "scripts/b.test.ts": [true, true] }, none)
  ).toBe(true);
  // One file failing alone once is a real failure.
  expect(
    isOnlyFlaky(files, { ...passed, "scripts/b.test.ts": [true, false] }, none)
  ).toBe(false);
  // A file not rerun, or rerun once, is not excused.
  expect(isOnlyFlaky(files, passed, none)).toBe(false);
  expect(
    isOnlyFlaky(files, { ...passed, "scripts/b.test.ts": [true] }, none)
  ).toBe(false);
  // A file the push changed is never excused: its repeated runs judge it.
  expect(
    isOnlyFlaky(
      files,
      { ...passed, "scripts/b.test.ts": [true, true] },
      new Set(["scripts/b.test.ts"])
    )
  ).toBe(false);
  // No failing file found (a crash, a time limit) is a real failure.
  expect(isOnlyFlaky([], {}, none)).toBe(false);
});

test("the failed tests are read from bun test's output, each under its file", () => {
  const output = [
    "bun test v1.4.2 (744846f84)",
    "",
    "scripts/a.test.ts:",
    "3 | test(…)",
    "error: expect(received).toBe(expected)",
    "(fail) waits for the answer [0.17ms]",
    "",
    "scripts/b.test.ts:",
    "error: noisy log of a passing test",
    "",
    "scripts/c.test.ts:",
    "",
    "# Unhandled error between tests",
    "error: at import",
    "",
    " 2 pass",
    " 2 fail",
    " 1 error",
  ].join("\n");
  expect(failedTestsOf(output)).toEqual([
    {
      assertion: "error: expect(received).toBe(expected)",
      file: "scripts/a.test.ts",
      test: "waits for the answer",
    },
    {
      assertion: "error: at import",
      file: "scripts/c.test.ts",
      test: "unhandled error",
    },
  ]);
});

test("a timed-out test takes no earlier assertion", () => {
  const output = [
    "scripts/a.test.ts:",
    "error: expect(received).toBe(expected)",
    "(fail) bad [0.21ms]",
    "(fail) slow [51.22ms]",
    "  ^ this test timed out after 50ms.",
    "",
    " 1 pass",
    " 2 fail",
  ].join("\n");
  expect(failedTestsOf(output)?.map((f) => f.assertion)).toEqual([
    "error: expect(received).toBe(expected)",
    "",
  ]);
});

test("output with a failure no file names is never read as flaky", () => {
  const passing = ["scripts/a.test.ts:", "(fail) bad [0.21ms]", ""];
  // A crashed --parallel worker prints no (fail) line.
  expect(
    failedTestsOf(
      [
        ...passing,
        "✗ scripts/b.test.ts (worker crashed: exit code 1)",
        " 3 pass",
        " 1 fail",
      ].join("\n")
    )
  ).toBeNull();
  // An error before any file's header.
  expect(
    failedTestsOf(
      [
        "bun test v1.4.2 (744846f84)",
        "",
        "# Unhandled error between tests",
        "error: at preload",
        ...passing,
        " 3 pass",
        " 2 fail",
        " 1 error",
      ].join("\n")
    )
  ).toBeNull();
  // No summary (a killed run), or one counting more failures or errors than were named.
  expect(failedTestsOf(passing.join("\n"))).toBeNull();
  expect(
    failedTestsOf([...passing, " 3 pass", " 2 fail"].join("\n"))
  ).toBeNull();
  expect(
    failedTestsOf([...passing, " 3 pass", " 1 fail", " 1 error"].join("\n"))
  ).toBeNull();
  expect(
    failedTestsOf([...passing, " 3 pass", " 1 fail"].join("\n"))
  ).toHaveLength(1);
});

// Regression case: flaky-rerun-waits-for-other-steps (#2709). The reruns ran while the Swift builds still loaded the Mac.
test("flaky-rerun-waits-for-other-steps: no failing file reruns before the other steps are done", async () => {
  const output = [
    "scripts/made-up-missing.test.ts:",
    "error: expect(received).toBe(expected)",
    "(fail) made-up test [0.2ms]",
    "",
    " 0 pass",
    " 1 fail",
  ].join("\n");
  const events: string[] = [];
  const { promise: othersDone, resolve: release } = Promise.withResolvers();
  const excused = excuseFlaky(
    output,
    new Set(),
    () => events.push("rerun"),
    othersDone
  );
  events.push("others done");
  release();
  // The missing file fails both runs alone: a real failure, nothing filed.
  expect(await excused).toBe(false);
  expect(events).toEqual(["others done", "rerun", "rerun"]);
});

// Regression case: flaky-issues-one-per-file. One load spike on 9 Dec filed 18 issues, one per test name, over 6 files.
test("flaky-issues-one-per-file: a flake files one issue per failing file, its tests in the body", () => {
  const assertion = "error: expect(received).toBe(expected)";
  const issues = flakyIssuesOf(
    [
      { assertion, file: "scripts/a.test.ts", test: "first" },
      { assertion, file: "scripts/a.test.ts", test: "second" },
      { assertion: "error: other", file: "scripts/a.test.ts", test: "third" },
      { assertion: "", file: "scripts/b.test.ts", test: "slow" },
    ],
    "1.0 2.0 3.0"
  );
  expect(issues.map((i) => i.title)).toEqual([
    "Flaky: scripts/a.test.ts",
    "Flaky: scripts/b.test.ts",
  ]);
  expect(issues[0]?.body).toContain("- third: `error: other`");
  expect(issues[1]?.body).toContain("- slow: no error printed (a time limit)");
});

test("changed-tests-repeat-by-kind: a test file the push adds runs 10 times, one it edits 3", () => {
  expect(repeatsOf(["a.test.ts", "--new", "b.test.ts"])).toEqual([
    { file: "a.test.ts", runs: 3 },
    { file: "b.test.ts", runs: 10 },
  ]);
  expect(repeatsOf(["a.test.ts"])).toEqual([{ file: "a.test.ts", runs: 3 }]);
  expect(repeatsOf(["--new", "b.test.ts"])).toEqual([
    { file: "b.test.ts", runs: 10 },
  ]);
});

// Compound: copied verbatim from the real Bun 1.4.2 binary (bun test --parallel=6).
const parallelHeader = "bun test v1.4.2 (744846f84) 6x PARALLEL";
const parallelOutput = `${parallelHeader}\nscripts/a.test.ts:\nscripts/b.test.ts:\n(fail) first worker\n 1 fail`;
const report =
  '<testsuites failures="1"><testsuite><testcase file="scripts/a.test.ts" name="first &amp; worker"><failure message="bad&#10;value">bad</failure></testcase></testsuite></testsuites>';
test("parallel-flaky-failure-file-identity: the report owns attribution, never the last header", async () => {
  expect(failedTestsOf(parallelOutput)).toBeNull();
  // Bun also uses the Unicode multiplication sign on other output surfaces.
  expect(failedTestsOf(parallelOutput.replace("6x", "6×"))).toBeNull();
  expect(reportedFailuresOf(parallelOutput, report)).toEqual([
    {
      assertion: "bad\nvalue",
      file: "scripts/a.test.ts",
      test: "first & worker",
    },
  ]);
  expect(
    await excuseFlaky(
      parallelOutput,
      new Set(["scripts/a.test.ts"]),
      () => {
        throw new Error("must not rerun B");
      },
      Promise.resolve(),
      report
    )
  ).toBe(false);
  for (const output of [
    `${parallelOutput}\n 1 error`,
    `${parallelOutput}\n✗ scripts/c.test.ts (worker crashed)`,
    parallelOutput.replace("1 fail", "2 fail"),
    "no summary",
  ]) {
    expect(reportedFailuresOf(output, report)).toBeNull();
  }
  expect(reportedFailuresOf(parallelOutput, "")).toBeNull();
  expect(
    reportedFailuresOf(parallelOutput, report.replace("</testcase>", ""))
  ).toBeNull();
});
