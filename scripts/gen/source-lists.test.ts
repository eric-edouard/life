import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { sourceLists } from "./source-lists";

test.each(sourceLists())(
  "$path holds the sources as their entries say: else run bun scripts/gen/source-lists.ts",
  ({ path, text }) => {
    expect(readFileSync(join(import.meta.dir, "../..", path), "utf8")).toBe(
      text
    );
  }
);
