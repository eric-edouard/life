import { describe, expect, it, test } from "bun:test";
import { fileTimesOf, slowCandidatesOf, timingMapOf } from "./slow-tests";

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
