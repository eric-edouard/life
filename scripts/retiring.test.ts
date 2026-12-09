import { expect, test } from "bun:test";
import {
  checkRetiring,
  labelOf,
  readNonTestTexts,
  readRetiringList,
} from "./retiring";

// Regression case: epic-guards-retiring-ratchet
test("retired modules and symbols do not gain new non-test importers or callers", () => {
  const entries = readRetiringList();
  const exceeded = checkRetiring(entries, readNonTestTexts());
  expect(
    exceeded.map(
      ({ count, entry, files }) =>
        `${labelOf(entry)} (#${entry.issue}): ${count} > max ${entry.max} (${files.join(", ")})`
    )
  ).toEqual([]);
});

test("checkRetiring fails when a retired module gains an importer", () => {
  const texts = new Map([
    [
      "apps/server/src/a.ts",
      'import { x } from "./memory/matters/matter-legacy";\nexport const a = x;',
    ],
    [
      "apps/server/src/b.ts",
      'import { y } from "@life/server/src/memory/matters/matter-legacy";\nexport const b = y;',
    ],
  ]);
  const entries = [
    {
      issue: 2443,
      max: 1,
      module: "apps/server/src/memory/matters/matter-legacy",
    },
  ];
  const exceeded = checkRetiring(entries, texts);
  expect(exceeded).toHaveLength(1);
  expect(exceeded[0]?.count).toBe(2);
  expect(exceeded[0]?.files).toEqual([
    "apps/server/src/a.ts",
    "apps/server/src/b.ts",
  ]);
});

test("checkRetiring fails when a retired symbol gains a direct caller, and ignores comments and its defining file", () => {
  const texts = new Map([
    [
      "apps/server/src/memory/matters/matter-store.ts",
      "export function appendMatter() { return appendMatter(); }",
    ],
    [
      "apps/server/src/comment-only.ts",
      "// mentions appendMatter() in a comment\nexport const ok = 1;",
    ],
    [
      "apps/server/src/caller-1.ts",
      "export const run = () => appendMatter(1);",
    ],
    [
      "apps/server/src/caller-2.ts",
      "export const run2 = () => appendMatter(2);",
    ],
  ]);
  const entry = {
    definedIn: "apps/server/src/memory/matters/matter-store.ts",
    issue: 2443,
    max: 1,
    symbol: "appendMatter",
  };
  const exceeded = checkRetiring([entry], texts);
  expect(exceeded).toHaveLength(1);
  expect(exceeded[0]?.count).toBe(2);
  expect(exceeded[0]?.files).toEqual([
    "apps/server/src/caller-1.ts",
    "apps/server/src/caller-2.ts",
  ]);
  expect(checkRetiring([{ ...entry, max: 2 }], texts)).toEqual([]);
});
