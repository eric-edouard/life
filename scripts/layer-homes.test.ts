// One home per module (codebase-health, 10 Dec). records/ holds the stored schemas, each named in docs/SCHEMA.md.
// core/'s single-layer gate is in surfaces.test.ts; wire/'s and records/' import rules are fallow zones.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { repoFiles } from "@life/server/src/core/git";

const SERVER = "apps/server/src/";
const NOT_PRODUCTION =
  /\.test\.tsx?$|\/test-support\/|\/test-data\/|\/fixtures\//;

const listed = (...paths: string[]) =>
  repoFiles(".", paths, [".ts", ".tsx"]).filter((f) => !NOT_PRODUCTION.test(f));

const filesWithText = (paths: string[]): [string, string][] =>
  listed(...paths).map((f) => [f, readFileSync(f, "utf8")]);

test("every records/ file is named in docs/SCHEMA.md", () => {
  const schema = readFileSync("docs/SCHEMA.md", "utf8");
  const unnamed = (files: string[], doc: string) =>
    files.filter((f) => !doc.includes(`\`records/${basename(f)}\``));
  expect(unnamed(listed(`${SERVER}records`), schema)).toEqual([]);
  expect(unnamed(["apps/server/src/records/made-up.ts"], schema)).toEqual([
    "apps/server/src/records/made-up.ts",
  ]);
});

// Core is shared with the voice server (docs/architecture.md): these are the core files it runs, imported directly or
// through another listed one, so a change to one is a change to voice too. A new one fails here until it is listed.
const CORE_USED_BY_VOICE = [
  "cached",
  "clock",
  "distance",
  "embedder",
  "fusion",
  "git",
  "hash",
  "log-line",
  "paths",
  "platform",
  "prices",
  "proc",
  "quiet",
  "restic",
  "sqlite",
  "thrown-error",
  "time-zone",
];
const SERVER_SPEC = /\bfrom\s+"@life\/server\/([^"]+)"/g;
const SIBLING_SPEC = /\bfrom\s+"\.\/([^"]+)"/g;
test("the voice server runs only the core files listed as shared with it", () => {
  const files = new Map(filesWithText(["apps"]));
  const used = new Set(
    [...files].flatMap(([f, text]) =>
      f.startsWith("apps/voice/")
        ? [...text.matchAll(SERVER_SPEC)].map(([, file = ""]) => file)
        : []
    )
  );
  // Each core file it reaches pulls in its own siblings; any other server file it imports (a model, a reader) fails too.
  for (const served of used) {
    const text = files.get(`apps/server/${served}.ts`) ?? "";
    for (const [, sibling = ""] of text.matchAll(SIBLING_SPEC)) {
      used.add(`${dirname(served)}/${sibling}`);
    }
  }
  expect([...used].sort()).toEqual(
    CORE_USED_BY_VOICE.map((f) => `src/core/${f}`)
  );
});
