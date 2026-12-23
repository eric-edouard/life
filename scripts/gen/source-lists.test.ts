import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { settingRows, sourceLists } from "./source-lists";

test.each(sourceLists())(
  "$path holds the sources as their entries say: else run bun scripts/gen/source-lists.ts",
  ({ path, text }) => {
    expect(readFileSync(join(import.meta.dir, "../..", path), "utf8")).toBe(
      text
    );
  }
);

test("source-lists-write-a-new-source: a list that changed is written to both settings, the rest kept", () => {
  const { path } = sourceLists()[0] ?? { path: "" };
  const now = readFileSync(join(import.meta.dir, "../..", path), "utf8");
  const rows = settingRows(now, [{ label: "A new one" }]);
  expect(rows.split('"label": "A new one"')).toHaveLength(3);
  expect(rows.length).toBeLessThan(now.length);
  expect(rows.startsWith(now.slice(0, 200))).toBe(true);
});
