import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { syncStatusOf } from "./shown-kind";

const DESIGN_DIR = join(import.meta.dir, "..");
const SCRIPTS_GEN_IMPORT =
  /(?:from\s+|import\s*\(\s*)["'][^"']*scripts\/gen\//u;

test("a shown kind's sync status comes from its design and its view", () => {
  const of = (designed: boolean, drawn: boolean) =>
    syncStatusOf({ designed, drawn });
  expect([
    of(true, false),
    of(false, false),
    of(false, true),
    of(true, true),
  ]).toEqual(["designed, not built", "can't show", "no design", "matches"]);
});

test("apps/design never imports from scripts/gen/", () => {
  const files = readdirSync(DESIGN_DIR, { encoding: "utf8", recursive: true })
    .filter(
      (file) =>
        !file.startsWith("node_modules/") && /\.(?:ts|tsx|mts|cts)$/u.test(file)
    )
    .toSorted();
  const leaks = files.filter((file) =>
    SCRIPTS_GEN_IMPORT.test(readFileSync(join(DESIGN_DIR, file), "utf8"))
  );
  expect(leaks).toStrictEqual([]);
});
