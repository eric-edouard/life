import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SourceName } from "@life/server/src/core/names";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

// Code asks a source's kind or what it can do, never its name (sources/contract.ts): only sources/ may branch on a
// source's name. Elsewhere, a step that calls one source's own reader asks `isSourceOn(name)` (memory/sources.ts).

const NAMES = SourceName.options.join("|");
const NAMED = "[\\w.]*(?:name|source|Name|Source)\\b";
const BRANCH = new RegExp(
  `${NAMED}\\s*[!=]==\\s*"(?:${NAMES})"|"(?:${NAMES})"\\s*[!=]==\\s*${NAMED}`
);

test("the guard sees a name branch either way round", () => {
  expect(BRANCH.test('d.name === "gmail"')).toBe(true);
  expect(BRANCH.test('"whatsapp" !== e.source')).toBe(true);
  expect(BRANCH.test('s.kind === "mail"')).toBe(false);
});

test("no code outside sources/ branches on a source's name", () => {
  const found = repoFiles(LIFE_CODE_DIR, ["apps/server/src"], [".ts", ".js"])
    .filter(
      (f) =>
        !(f.startsWith("apps/server/src/sources/") || f.endsWith(".test.ts"))
    )
    .flatMap((f) =>
      readFileSync(join(LIFE_CODE_DIR, f), "utf8")
        .split("\n")
        .flatMap((line, i) => (BRANCH.test(line) ? [`${f}:${i + 1}`] : []))
    );
  expect(found).toEqual([]);
});
