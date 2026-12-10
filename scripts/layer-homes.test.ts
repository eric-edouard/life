// One home per module (codebase-health, 10 Dec: core/ held nine modules only one layer used). core/ holds what two
// layers or more share; records/ holds the stored schemas, each named in docs/SCHEMA.md; wire/ holds never-stored
// boundary shapes and imports only core/; neither records/ nor wire/ reads voice's code.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, dirname, join, normalize } from "node:path";

const SERVER = "apps/server/src/";
// Core modules one layer uses, each with why it stays in core/. Exact: a module that gains a second layer leaves the
// list, a new single-layer one is moved to its layer instead.
const SINGLE_LAYER_CORE: Record<string, string> = {
  "setting-editor":
    "the setting definitions' editor shapes, read only by core/setting-definitions.ts",
};

const SPEC = /(?:from|import)\s*\(?\s*"([^"]+)"/g;
const TS = /\.tsx?$/;
const NOT_PRODUCTION =
  /\.test\.tsx?$|\/test-support\/|\/test-data\/|\/fixtures\//;
const CORE_MODULE = /^apps\/server\/src\/core\/([^/]+?)(?:\.ts)?$/;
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

/** The layer a file sits in: the server's top folder, or the app or tool around it. */
const layerOf = (f: string) => {
  if (f.startsWith(SERVER)) {
    return f.slice(SERVER.length).split("/")[0]?.replace(TS, "") ?? f;
  }
  return f.startsWith("apps/") ? f.split("/").slice(0, 2).join("/") : "scripts";
};

/** Each core module's importing layers, from `files` and their text. */
export function coreLayersOf(files: [string, string][]) {
  const layers = new Map<string, Set<string>>();
  for (const [file, text] of files) {
    for (const [, spec = ""] of text.matchAll(SPEC)) {
      const name = targetOf(file, spec)?.match(CORE_MODULE)?.[1];
      if (name && !file.startsWith(`${SERVER}core/${name}`)) {
        layers.set(name, (layers.get(name) ?? new Set()).add(layerOf(file)));
      }
    }
  }
  return layers;
}

const filesWithText = (paths: string[]): [string, string][] =>
  listed(...paths).map((f) => [f, readFileSync(f, "utf8")]);

test("every core module is shared by two layers or more, or listed with why", () => {
  const layers = coreLayersOf(filesWithText(["apps", "scripts", "tools"]));
  const single = listed(`${SERVER}core`)
    .map((f) => basename(f).replace(TS, ""))
    .filter((name) => (layers.get(name)?.size ?? 0) < 2)
    .sort();
  expect(single).toEqual(Object.keys(SINGLE_LAYER_CORE).sort());
  // A module only host imports is caught.
  const made = coreLayersOf([
    [`${SERVER}host/a.ts`, 'import { x } from "../core/only-host";'],
    [`${SERVER}host/b.ts`, 'import { y } from "../core/only-host";'],
  ]);
  expect([...(made.get("only-host") ?? [])]).toEqual(["host"]);
});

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
