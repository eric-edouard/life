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
  fileTimesOf,
  pruneTimingMap,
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

const STANDALONE_TIMEOUT_MS = 15_000;
const LOADED_SAMPLE_SECONDS = 9;

const runStandaloneSlowCheck = async (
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
  const reportPath = join(root, "report.xml");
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
    writeFile(reportPath, report([["sample.test.ts", LOADED_SAMPLE_SECONDS]])),
  ]);
  const proc = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      join(import.meta.dir, "slow-tests.ts"),
      reportPath,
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

describe("slow-tests portable temp directory", (): void => {
  it(
    "creates and cleans its standalone run temp dir inside OS TMPDIR",
    async (): Promise<void> => {
      const root = await mkdtemp(join(tmpdir(), "life-slow-portable-"));
      try {
        const result = await runStandaloneSlowCheck(root);
        expect(result.code, result.stderr).toBe(0);
        expect(
          result.childTmp.startsWith(join(result.customTmp, "life-slow-"))
        ).toBe(true);
        expect(result.remaining).toStrictEqual([]);
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    },
    STANDALONE_TIMEOUT_MS
  );
});
