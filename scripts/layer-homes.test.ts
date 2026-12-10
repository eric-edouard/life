// One home per module (codebase-health, 10 Dec; core/'s single-layer gate is in surfaces.test.ts). records/ holds the
// stored schemas, each named in docs/SCHEMA.md; wire/ holds never-stored boundary shapes and imports only core/;
// neither records/ nor wire/ reads voice's code.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, dirname, join, normalize } from "node:path";

const SERVER = "apps/server/src/";
const SPEC = /(?:from|import)\s*\(?\s*"([^"]+)"/g;
const TS = /\.tsx?$/;
const NOT_PRODUCTION =
  /\.test\.tsx?$|\/test-support\/|\/test-data\/|\/fixtures\//;
const isProduction = (f: string) => TS.test(f) && !NOT_PRODUCTION.test(f);

const listed = (...paths: string[]) =>
  Bun.spawnSync([
    "git",
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    ...paths,
  ])
    .stdout.toString()
    .split("\n")
    .filter(isProduction);

/** The repo path an import `spec` in `from` names, or null for a package. */
const targetOf = (from: string, spec: string) => {
  if (spec.startsWith("@life/server/")) {
    return `apps/server/${spec.slice("@life/server/".length)}`;
  }
  return spec.startsWith(".") ? normalize(join(dirname(from), spec)) : null;
};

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

/** The imports in `files` that break wire/'s and records/' rules. */
export function wrongFoundationImportsOf(files: [string, string][]) {
  return files.flatMap(([file, text]) =>
    [...text.matchAll(SPEC)].flatMap(([, spec = ""]) => {
      const target = targetOf(file, spec) ?? "";
      const voice =
        target.startsWith("apps/voice/") || spec.startsWith("@life/voice");
      const wireToRecords =
        file.startsWith(`${SERVER}wire/`) &&
        target.startsWith(`${SERVER}records/`);
      return voice || wireToRecords ? [`${file}: ${spec}`] : [];
    })
  );
}

test("wire/ imports no record, and neither records/ nor wire/ reads voice's code", () => {
  expect(
    wrongFoundationImportsOf(
      filesWithText([`${SERVER}records`, `${SERVER}wire`])
    )
  ).toEqual([]);
  expect(
    wrongFoundationImportsOf([
      [`${SERVER}wire/a.ts`, 'import { Unit } from "../records/unit";'],
      [
        `${SERVER}records/b.ts`,
        'import x from "../../../voice/apps/server/src/x";',
      ],
    ])
  ).toEqual([
    `${SERVER}wire/a.ts: ../records/unit`,
    `${SERVER}records/b.ts: ../../../voice/apps/server/src/x`,
  ]);
});

// Core is shared with the voice server (docs/architecture.md): these are the core files it runs, imported directly or
// through another listed one, so a change to one is a change to voice too. A new one fails here until it is listed.
const CORE_USED_BY_VOICE = [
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
