import { describe, expect, it, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import {
  confirmFlaky,
  flakyCommentOf,
  formatRepeatFailure,
  isOnlyFlaky,
  isPureSyncTest,
  repeatsOf,
  reportedFailuresOf,
} from "./flaky-tests";

// Regression case: flaky-test-never-stalls-a-push. A test failing only at load 40+ blocked his pushes (Dec 2026).

test("a failure is flaky only when every failing file passed alone twice and the push changed none", (): void => {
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

// Regression case: flaky-rerun-waits-for-other-steps (#2709). The reruns ran while the Swift builds still loaded the Mac.
test("flaky-rerun-waits-for-other-steps: no failing file reruns before the other steps are done", async (): Promise<void> => {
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
  const excused = confirmFlaky(
    output,
    new Set(),
    (): number => events.push("rerun"),
    othersDone,
    report.replaceAll("scripts/a.test.ts", "scripts/made-up-missing.test.ts")
  );
  events.push("others done");
  release();
  // The missing file fails both runs alone: a real failure, nothing filed.
  expect(await excused).toBe(false);
  expect(events).toStrictEqual(["others done", "rerun", "rerun"]);
});

// Regression case: flaky-test-blocks-until-removed. A flake no longer passes the push: one comment on #3004 names each
// file and the deletion rule 13 asks of this push (per-file issues are gone: one load spike filed 18 on 9 Dec).
test("flaky-test-blocks-until-removed: one tracker comment names each flaky file and its deletion", (): void => {
  const assertion = "error: expect(received).toBe(expected)";
  const body = flakyCommentOf(
    [
      { assertion, file: "scripts/a.test.ts", test: "first" },
      { assertion: "error: other", file: "scripts/a.test.ts", test: "third" },
      { assertion: "", file: "scripts/b.test.ts", test: "slow" },
    ],
    "1.0 2.0 3.0"
  );
  expect(body).toContain(
    "`scripts/a.test.ts` failed in the check, then passed alone twice (load 1.0 2.0 3.0): delete it in this push (rule 13)."
  );
  expect(body).toContain("- third: `error: other`");
  expect(body).toContain("`scripts/b.test.ts`");
  expect(body).toContain("- slow: no error printed (a time limit)");
});

test("changed-tests-repeat-by-kind: a test file the push adds runs 10 times, one it edits 3", (): void => {
  expect(repeatsOf(["a.test.ts", "--new", "b.test.ts"])).toStrictEqual([
    { file: "a.test.ts", runs: 3 },
    { file: "b.test.ts", runs: 10 },
  ]);
  expect(repeatsOf(["a.test.ts"])).toStrictEqual([
    { file: "a.test.ts", runs: 3 },
  ]);
  expect(repeatsOf(["--new", "b.test.ts"])).toStrictEqual([
    { file: "b.test.ts", runs: 10 },
  ]);
});

// Compound: copied verbatim from the real Bun 1.4.2 binary (bun test --parallel=6).
const parallelHeader = "bun test v1.4.2 (744846f84) 6x PARALLEL";
const parallelOutput = `${parallelHeader}\nscripts/a.test.ts:\nscripts/b.test.ts:\n(fail) first worker\n 1 fail`;
const report =
  '<testsuites failures="1"><testsuite><testcase file="scripts/a.test.ts" name="first &amp; worker"><failure message="bad&#10;value">bad</failure></testcase></testsuite></testsuites>';
test("parallel-flaky-failure-file-identity: the report owns attribution, never the last header", async (): Promise<void> => {
  expect(reportedFailuresOf(parallelOutput, report)).toStrictEqual([
    {
      assertion: "bad\nvalue",
      file: "scripts/a.test.ts",
      test: "first & worker",
    },
  ]);
  expect(
    await confirmFlaky(
      parallelOutput,
      new Set(["scripts/a.test.ts"]),
      (): never => {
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

describe("pure-sync-repeats: unknown imports and every async primitive retain full coverage", (): void => {
  it("pure-sync-repeats: unknown imports and every async primitive retain full coverage", (): void => {
    const sync =
      'import { test, expect } from "bun:test"; test("a", () => expect(1).toBe(1));';
    expect(isPureSyncTest(sync)).toBe(true);
    expect(repeatsOf(["a", "--new", "b"], (): string => sync)).toStrictEqual([
      { file: "a", runs: 2 },
      { file: "b", runs: 3 },
    ]);
    for (const source of [
      `${sync} async`,
      `${sync} setTimeout`,
      `${sync} Promise`,
      `${sync} spawn`,
      `${sync} import { x } from "./helper";`,
      `${sync} import "./helper";`,
    ]) {
      expect(isPureSyncTest(source)).toBe(false);
      expect(
        repeatsOf(["a", "--new", "b"], (): string => source)
      ).toStrictEqual([
        { file: "a", runs: 3 },
        { file: "b", runs: 10 },
      ]);
    }
  });

  it("repeat-failure-shows-count-and-output: failing repeats report exact failure ratio and tail output", (): void => {
    const timedOutCode = 124;
    expect(
      formatRepeatFailure("a.test.ts", 3, [
        { code: 0, ok: true, output: "pass" },
        { code: 0, ok: true, output: "pass" },
        { code: 0, ok: true, output: "pass" },
      ])
    ).toBeUndefined();
    const summary = formatRepeatFailure("a.test.ts", 10, [
      { code: 0, ok: true, output: "" },
      { code: 1, ok: false, output: "error: expect(1).toBe(2)\n 1 fail\n" },
      { code: timedOutCode, ok: false, output: "stuck: worker 42 stalled" },
    ]);
    expect(summary).toContain("a.test.ts: 2/10 failed (code 1)");
    expect(summary).toContain("expect(1).toBe(2)");
  });
});

const STANDALONE_TIMEOUT_MS = 15_000;

const runStandaloneFlakyCheck = async (
  root: string
): Promise<{
  childTmp: string;
  code: number;
  customTmp: string;
  remaining: string[];
  stderr: string;
}> => {
  const cwd = join(root, "work");
  const customTmp = join(root, "tmp");
  const marker = join(root, "tmpdir.txt");
  await Promise.all([
    mkdir(join(cwd, "scripts/gates"), { recursive: true }),
    mkdir(customTmp, { recursive: true }),
  ]);
  await Promise.all([
    writeFile(join(cwd, "scripts/gates/note-test-file.ts"), ""),
    writeFile(
      join(cwd, "sample.test.ts"),
      `import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
test("records tmpdir", () => {
  writeFileSync(${JSON.stringify(marker)}, Bun.env.TMPDIR ?? "");
  expect(true).toBe(true);
});\n`
    ),
  ]);
  const proc = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      join(import.meta.dir, "flaky-tests.ts"),
      "sample.test.ts",
    ],
    {
      cwd,
      env: Object.fromEntries([
        ...Object.entries(Bun.env).filter(([key]) => key !== "NODE_ENV"),
        ["LIFE_CHECK_RUN_TMP", ""],
        ["TMPDIR", customTmp],
      ]),
      stderr: "pipe",
      stdout: "ignore",
      timeout: STANDALONE_TIMEOUT_MS,
    }
  );
  const [code, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stderr).text(),
  ]);
  return {
    childTmp: (await readFile(marker, "utf8")).trim(),
    code,
    customTmp,
    remaining: await readdir(customTmp),
    stderr,
  };
};

describe("flaky-tests portable temp directory", (): void => {
  it(
    "creates and cleans its standalone run temp dir inside OS TMPDIR",
    async (): Promise<void> => {
      const root = await mkdtemp(join(tmpdir(), "life-flaky-portable-"));
      try {
        const result = await runStandaloneFlakyCheck(root);
        expect(result.code, result.stderr).toBe(0);
        expect(
          result.childTmp.startsWith(join(result.customTmp, "life-flaky-"))
        ).toBe(true);
        expect(result.remaining).toStrictEqual([]);
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    },
    STANDALONE_TIMEOUT_MS
  );
});
