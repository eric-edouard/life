import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// The words of his screen reach an answer he asked for and nothing else (the owner, 23 Dec 2026; SECURITY.md): no unit,
// episode, fact, passage, embedding or background model call is ever made of them. Held by who may import what: the
// raw store has two users, the read door three, and none of them is background work.

const SRC = join(import.meta.dir, "../../apps/server/src");
const files = readdirSync(SRC, { recursive: true, withFileTypes: true })
  .filter(
    (e) => e.isFile() && e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")
  )
  .map((e) => relative(SRC, join(e.parentPath, e.name)).replaceAll("\\", "/"));
const naming = (words: RegExp) =>
  files.filter((f) => words.test(readFileSync(join(SRC, f), "utf8"))).sort();

test("screen-words-gate: the table is named by its store and its one reader", () => {
  expect(naming(/\bscreen_words\b/)).toEqual([
    "sources/archive/archive-store.ts",
    "sources/screen/screen-words.ts",
  ]);
});

test("screen-words-gate: only the helper's process writes them and only the read door reads them", () => {
  expect(naming(/screen\/screen-words"/)).toEqual([
    "host/processes/remember-screen.ts",
    "memory/search/screen-words-read.ts",
  ]);
  expect(naming(/\breadScreenWordRows\b/)).toEqual([
    "memory/search/screen-words-read.ts",
    "sources/screen/screen-words.ts",
  ]);
  expect(naming(/\bwithScreenWordsArchive\b/)).toEqual([
    "sources/archive/archive-store.ts",
    "sources/screen/screen-words.ts",
  ]);
});

test("screen-words-gate: the read door opens for his search, his fetch and his deletion alone", () => {
  // `search.ts` re-exports `openScreenWords` and `screenWordsFound` for `memory`'s public surface without calling them.
  expect(naming(/screen-words-read"/)).toEqual([
    "memory/deletion-targets.ts",
    "memory/search/search.ts",
  ]);
  expect(naming(/\bopenScreenWords\b/)).toEqual([
    "host/http/tools/memory-read-tools.ts",
    "memory/search/screen-words-read.ts",
    "memory/search/search.ts",
  ]);
  expect(naming(/\bscreenWordsFound\b/)).toEqual([
    "memory/search/screen-words-read.ts",
    "memory/search/search.ts",
  ]);
  expect(naming(/\bscreenWordsFoundWithMeaning\b/)).toEqual([
    "host/search/search-worker.ts",
    "memory/search/screen-words-read.ts",
    "memory/search/search.ts",
  ]);
  expect(naming(/\bsearchScreenWordsForPhone\b/)).toEqual([
    "host/search/phone-search.ts",
    "memory/search/screen-words-read.ts",
    "memory/search/search.ts",
  ]);
  expect(naming(/\breadScreenWordsToDelete\b/)).toEqual([
    "memory/deletion-targets.ts",
    "memory/search/screen-words-read.ts",
  ]);
  // His own Settings: Life's window on this computer, and his phone with his own token.
  expect(naming(/\breadScreenWordsToday\b/)).toEqual([
    "host/commands/computer-screen-command.ts",
    "host/http/tools/life-status-tools.ts",
    "host/status/read-overview.ts",
    "host/status/screen-words-today.ts",
  ]);
  expect(naming(/\breadScreenWordsDaySummary\b/)).toEqual([
    "host/status/screen-words-today.ts",
    "memory/search/screen-words-read.ts",
    "memory/search/search.ts",
  ]);
  expect(
    readFileSync(join(SRC, "memory/search/search.ts"), "utf8").match(
      /\b(openScreenWords|readScreenWordsDaySummary|screenWordsFound|screenWordsFoundWithMeaning|searchScreenWordsForPhone)\b/g
    )
  ).toEqual([
    "openScreenWords",
    "readScreenWordsDaySummary",
    "screenWordsFound",
    "screenWordsFoundWithMeaning",
    "searchScreenWordsForPhone",
  ]);
  // The one search that asks for them is the connector's tool, and it asks only for his own reads.
  expect(naming(/\bseesScreen\b/)).toEqual([
    "host/http/tools/memory-read-tools.ts",
    "host/search/search-in-worker.ts",
    "host/search/search-worker.ts",
  ]);
  expect(
    readFileSync(join(SRC, "host/http/tools/memory-read-tools.ts"), "utf8")
  ).toContain("seesScreen: answersHim(call)");
});
