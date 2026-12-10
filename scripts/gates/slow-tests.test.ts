import { expect, test } from "bun:test";
import { fileTimesOf, slowCandidatesOf } from "./slow-tests";

const report = (rows: [string, number][]) =>
  `<testsuites>${rows.map(([file, time]) => `<testsuite name="${file}" file="${file}" tests="1" time="${time}" hostname="h">`).join("</testsuite>")}</testsuite></testsuites>`;

test("slow-test-over-5s-fails: files over 5 s in the report rerun alone, slowest first, exempt ones aside", () => {
  // regression case: slow-test-over-5s-fails
  const times = fileTimesOf(
    report([
      ["a.test.ts", 6.2],
      ["b.test.ts", 1],
      ["c.test.ts", 9],
      ["d.test.ts", 7],
    ])
  );
  expect(times).toEqual([
    { file: "a.test.ts", seconds: 6.2 },
    { file: "b.test.ts", seconds: 1 },
    { file: "c.test.ts", seconds: 9 },
    { file: "d.test.ts", seconds: 7 },
  ]);
  expect(
    slowCandidatesOf(times, (f) => f === "d.test.ts").map((t) => t.file)
  ).toEqual(["c.test.ts", "a.test.ts"]);
  const many = fileTimesOf(
    report(Array.from({ length: 14 }, (_, i) => [`f${i}.test.ts`, 6 + i]))
  );
  expect(slowCandidatesOf(many, () => false)).toHaveLength(10);
});
