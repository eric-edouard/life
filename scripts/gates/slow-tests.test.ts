import { describe, expect, it, test } from "bun:test";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";
import {
  fileTimesOf,
  pruneTimingMap,
  SLOW_SECONDS,
  slowCandidatesOf,
  timingMapOf,
} from "./slow-tests";

const report = (rows: [string, number][]): string =>
  `<testsuites>${rows.map(([file, time]: [string, number]): string => `<testsuite name="${file}" file="${file}" tests="1" time="${time}" hostname="h">`).join("</testsuite>")}</testsuite></testsuites>`;

test("slow-test-over-5s-fails: files over 5 s in the report rerun alone, slowest first, exempt ones aside", (): void => {
  // regression case: slow-test-over-5s-fails
  const times = fileTimesOf(
    report([
      ["a.test.ts", 6.2],
      ["b.test.ts", 1],
      ["c.test.ts", 9],
      ["d.test.ts", 7],
    ])
  );
  expect(times).toStrictEqual([
    { file: "a.test.ts", seconds: 6.2 },
    { file: "b.test.ts", seconds: 1 },
    { file: "c.test.ts", seconds: 9 },
    { file: "d.test.ts", seconds: 7 },
  ]);
  expect(
    slowCandidatesOf(times, (f: string): boolean => f === "d.test.ts").map(
      (t: { file: string; seconds: number }): string => t.file
    )
  ).toStrictEqual(["c.test.ts"]);
  const many = fileTimesOf(
    report(
      Array.from({ length: 14 }, (_: unknown, i: number): [string, number] => [
        `f${i}.test.ts`,
        6 + i,
      ])
    )
  );
  expect(slowCandidatesOf(many, (): false => false)).toHaveLength(5);
});

describe("loaded-threshold-and-bun-timings: rerun over 8 s while preserving the 5 s alone policy", (): void => {
  it("loaded-threshold-and-bun-timings: rerun over 8 s while preserving the 5 s alone policy", (): void => {
    expect(
      slowCandidatesOf(
        [
          { file: "a", seconds: 8 },
          { file: "b", seconds: 8.01 },
        ],
        (): false => false
      )
    ).toStrictEqual([{ file: "b", seconds: 8.01 }]);
    expect(timingMapOf([{ file: "a.test.ts", seconds: 1.25 }])).toStrictEqual({
      "a.test.ts": 1250,
    });
  });
});

describe("junit-nested-describes-keep-file-total", (): void => {
  it("ignores nested describe testsuites with line attributes and prunes deleted files", (): void => {
    const nested = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="3">
  <testsuite name="a.test.ts" file="a.test.ts" tests="2" time="9.25" hostname="h">
    <testsuite name="slow block" file="a.test.ts" line="4" tests="1" time="9.20" hostname="h" />
    <testsuite name="fast block" file="a.test.ts" line="20" tests="1" time="0.05" hostname="h" />
  </testsuite>
  <testsuite name="b.test.ts" file="b.test.ts" tests="1" time="1.40" hostname="h" />
</testsuites>`;
    const times = fileTimesOf(nested);
    expect(times).toStrictEqual([
      { file: "a.test.ts", seconds: 9.25 },
      { file: "b.test.ts", seconds: 1.4 },
    ]);
    expect(timingMapOf(times)).toStrictEqual({
      "a.test.ts": 9250,
      "b.test.ts": 1400,
    });
    expect(
      slowCandidatesOf(times, (): false => false).map((t) => t.file)
    ).toStrictEqual(["a.test.ts"]);
    expect(
      pruneTimingMap(
        { "a.test.ts": 9250, "gone.test.ts": 4000, "bad.test.ts": -1 },
        (file) => file === "a.test.ts"
      )
    ).toStrictEqual({ "a.test.ts": 9250 });
  });
});

const RERUN_TIMEOUT = 15_000;
const setupRerun = async (cwd: string): Promise<string> => {
  const marker = join(cwd, "child-tmp");
  await mkdir(join(cwd, "scripts/gates"), { recursive: true });
  await writeFile(join(cwd, "scripts/gates/note-test-file.ts"), "");
  await writeFile(
    join(cwd, "sample.test.ts"),
    `import { test } from "bun:test";
test("reports its scratch directory", async () => {
  await Bun.write(${JSON.stringify(marker)}, Bun.env.TMPDIR ?? "");
});`
  );
  const seconds = 9;
  await writeFile(
    join(cwd, "report.xml"),
    report([["sample.test.ts", seconds]])
  );
  return marker;
};

const runRerunScript = async (
  cwd: string,
  tmp: string,
  kind = "slow"
): Promise<{ code: number; stderr: string }> => {
  const proc = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      join(import.meta.dir, `${kind}-tests.ts`),
      kind === "slow" ? "report.xml" : "sample.test.ts",
    ],
    {
      cwd,
      env: Object.fromEntries([
        ["PATH", Bun.env.PATH ?? "/usr/bin:/bin"],
        ["HOME", cwd],
        ["TMPDIR", tmp],
      ]),
      stderr: "pipe",
      stdout: "ignore",
      timeout: RERUN_TIMEOUT,
    }
  );
  const [code, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stderr).text(),
  ]);
  return { code, stderr };
};

describe("standalone rerun scratch space", (): void => {
  it.each(["slow", "flaky"])(
    "cleans %s reruns inside the supplied temporary directory",
    async (kind): Promise<void> => {
      using cwd = testWorkspace();
      using tmp = testWorkspace();
      const marker = await setupRerun(cwd.path);
      const { code, stderr: error } = await runRerunScript(
        cwd.path,
        tmp.path,
        kind
      );
      expect(code, error).toBe(0);
      expect(
        (await readFile(marker, "utf8")).startsWith(
          join(tmp.path, `life-${kind}-`)
        )
      ).toBe(true);
      expect(await readdir(tmp.path)).toStrictEqual([]);
    },
    RERUN_TIMEOUT
  );
});

const EXPECTED_SLOW_SECONDS = 5;
const LOADED_TIMES = { fast: 7, slowA: 12, slowB: 15, slowC: 9 } as const;

const writeSerialCandidate = (
  cwdPath: string,
  name: string,
  activeLock: string,
  eventsLog: string
): Promise<void> =>
  writeFile(
    join(cwdPath, name),
    `import { test } from "bun:test";
import { appendFileSync, mkdirSync, rmdirSync } from "node:fs";
test(${JSON.stringify(name)}, () => {
  mkdirSync(${JSON.stringify(activeLock)});
  appendFileSync(${JSON.stringify(eventsLog)}, ${JSON.stringify(`start:${name}\n`)});
  appendFileSync(${JSON.stringify(eventsLog)}, ${JSON.stringify(`end:${name}\n`)});
  rmdirSync(${JSON.stringify(activeLock)});
});`
  );

const setupSerialSuite = async (cwdPath: string): Promise<string> => {
  await mkdir(join(cwdPath, "scripts/gates"), { recursive: true });
  const eventsLog = join(cwdPath, "events.log");
  const activeLock = join(cwdPath, "active.lock");
  await Promise.all([
    writeFile(join(cwdPath, "scripts/gates/note-test-file.ts"), ""),
    writeSerialCandidate(cwdPath, "a.test.ts", activeLock, eventsLog),
    writeSerialCandidate(cwdPath, "b.test.ts", activeLock, eventsLog),
    writeSerialCandidate(cwdPath, "c.test.ts", activeLock, eventsLog),
    writeSerialCandidate(cwdPath, "fast.test.ts", activeLock, eventsLog),
    writeFile(
      join(cwdPath, "report.xml"),
      report([
        ["a.test.ts", LOADED_TIMES.slowA],
        ["b.test.ts", LOADED_TIMES.slowB],
        ["c.test.ts", LOADED_TIMES.slowC],
        ["fast.test.ts", LOADED_TIMES.fast],
      ])
    ),
  ]);
  return eventsLog;
};

const setupFailureSuite = async (cwdPath: string): Promise<string> => {
  await mkdir(join(cwdPath, "scripts/gates"), { recursive: true });
  const skippedMarker = join(cwdPath, "after-ran");
  await Promise.all([
    writeFile(join(cwdPath, "scripts/gates/note-test-file.ts"), ""),
    writeFile(
      join(cwdPath, "fail.test.ts"),
      `import { expect, test } from "bun:test";
test("genuine failure", () => {
  expect(1).toBe(2);
});`
    ),
    writeFile(
      join(cwdPath, "after.test.ts"),
      `import { test } from "bun:test";
import { writeFileSync } from "node:fs";
test("should not run after earlier failure", () => {
  writeFileSync(${JSON.stringify(skippedMarker)}, "ran");
});`
    ),
    writeFile(
      join(cwdPath, "report.xml"),
      report([
        ["fail.test.ts", LOADED_TIMES.slowA],
        ["after.test.ts", LOADED_TIMES.slowC],
      ])
    ),
  ]);
  return skippedMarker;
};

describe("serial slow-test reruns", (): void => {
  it(
    "serial-slow-reruns: runs candidates one at a time in slowest-first order",
    async (): Promise<void> => {
      using cwd = testWorkspace();
      using tmp = testWorkspace();
      const eventsLog = await setupSerialSuite(cwd.path);
      const { code, stderr } = await runRerunScript(cwd.path, tmp.path);
      expect(SLOW_SECONDS).toBe(EXPECTED_SLOW_SECONDS);
      expect(code, stderr).toBe(0);
      expect(
        (await readFile(eventsLog, "utf8")).trim().split("\n")
      ).toStrictEqual([
        "start:b.test.ts",
        "end:b.test.ts",
        "start:a.test.ts",
        "end:a.test.ts",
        "start:c.test.ts",
        "end:c.test.ts",
      ]);
      expect(await readdir(tmp.path)).toStrictEqual([]);
    },
    RERUN_TIMEOUT
  );

  it(
    "stops on a genuine rerun failure, propagates exit code 1, and cleans up scratch space",
    async (): Promise<void> => {
      using cwd = testWorkspace();
      using tmp = testWorkspace();
      const skippedMarker = await setupFailureSuite(cwd.path);
      const { code, stderr } = await runRerunScript(cwd.path, tmp.path);
      expect(code).toBe(1);
      expect(stderr).toContain("fail.test.ts failed on its slow-test rerun");
      expect(await Bun.file(skippedMarker).exists()).toBe(false);
      expect(await readdir(tmp.path)).toStrictEqual([]);
    },
    RERUN_TIMEOUT
  );
});
