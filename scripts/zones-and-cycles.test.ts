import { expect, test } from "bun:test";
import {
  codeNameOf,
  importedFileOf,
  nodeOf,
  parseCode,
  readGateCode,
} from "@life/server/src/test-data/architecture-gate";

function importsOf(source: string, file: string) {
  return parseCode(source, file).flatMap((node) => {
    if (IMPORT_NODE.test(node.type) && node.source) {
      return [codeNameOf(node.source)];
    }
    if (node.type === "ImportExpression") {
      return [codeNameOf(node.source)];
    }
    if (node.type === "TSImportType") {
      return [codeNameOf(node.argument)];
    }
    if (
      node.type === "CallExpression" &&
      (nodeOf(node.callee)?.type === "Import" ||
        codeNameOf(node.callee) === "require")
    ) {
      return [codeNameOf((node.arguments as unknown[])[0])];
    }
    return [];
  });
}

/** Strongly connected components include every edge in a cycle, not just a DFS back edge. */
function cyclesOf(edges: Map<string, string[]>) {
  const indices = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const active = new Set<string>();
  const cycles: string[][] = [];
  let index = 0;
  const visit = (file: string) => {
    indices.set(file, index);
    low.set(file, index);
    index += 1;
    stack.push(file);
    active.add(file);
    for (const to of edges.get(file) ?? []) {
      if (!indices.has(to)) {
        visit(to);
        low.set(file, Math.min(low.get(file) as number, low.get(to) as number));
      } else if (active.has(to)) {
        low.set(
          file,
          Math.min(low.get(file) as number, indices.get(to) as number)
        );
      }
    }
    if (low.get(file) !== indices.get(file)) {
      return;
    }
    const component: string[] = [];
    let member: string;
    do {
      member = stack.pop() as string;
      active.delete(member);
      component.push(member);
    } while (member !== file);
    if (component.length > 1 || edges.get(file)?.includes(file)) {
      const inComponent = new Set(component);
      cycles.push(
        component
          .flatMap((from) =>
            (edges.get(from) ?? [])
              .filter((to) => inComponent.has(to))
              .map((to) => `${from} -> ${to}`)
          )
          .toSorted()
      );
    }
  };
  for (const file of edges.keys()) {
    if (!indices.has(file)) {
      visit(file);
    }
  }
  return cycles.toSorted((a, b) => (a[0] ?? "").localeCompare(b[0] ?? ""));
}

const HTTP_IMPORTERS: string[] = [];
const VOICE_CYCLES: string[][] = [];

test("case host-http-layer-order: Life uses the voice REST boundary; host/http has named importers", () => {
  const code = readGateCode([
    "apps/server/src",
    "apps/voice/apps/server/src",
    "apps/voice/packages/db/src",
  ]);
  const known = new Set(code.map(({ file }) => file));
  const http: string[] = [];
  const voiceImports: string[] = [];
  for (const { file, source } of code.filter((entry) =>
    entry.file.startsWith("apps/server/src/")
  )) {
    for (const spec of importsOf(source, file)) {
      if (spec.startsWith("@voice/")) {
        voiceImports.push(`${file}: ${spec}`);
      }
      const to = importedFileOf(file, spec, known);
      if (
        file.startsWith("apps/server/src/host/") &&
        to?.startsWith("apps/server/src/host/http/") &&
        !file.startsWith("apps/server/src/host/http/") &&
        !HTTP_ENTRY.test(file)
      ) {
        http.push(`${file} -> ${to}`);
      }
    }
  }
  expect(voiceImports).toEqual([]);
  expect(http.toSorted()).toEqual(HTTP_IMPORTERS);
});

function cyclesIn(dirs: string[]) {
  const code = readGateCode(dirs);
  const known = new Set(code.map(({ file }) => file));
  return cyclesOf(
    new Map(
      code.map(({ file, source }) => [
        file,
        importsOf(source, file).flatMap(
          (spec) => importedFileOf(file, spec, known) ?? []
        ),
      ])
    )
  );
}

test("architecture-zone-cycle-ratchet: no import cycles in the server's code, including type-only edges", () => {
  expect(cyclesIn(["apps/server/src"])).toEqual([]);
});

test("architecture-zone-cycle-ratchet: voice cycles including type-only edges can only shrink", () => {
  expect(
    cyclesIn(["apps/voice/apps/server/src", "apps/voice/packages/db/src"])
  ).toEqual(VOICE_CYCLES);
});

test("architecture-zone-cycle-ratchet: the voice server bundle never transitively reaches core/paths (Life.app guard) or host/", () => {
  const all = readGateCode([
    "apps/voice/apps/server/src",
    "apps/voice/packages/db/src",
    "apps/server/src",
  ]);
  const byFile = new Map(all.map((entry) => [entry.file, entry.source]));
  const known = new Set(byFile.keys());
  const seen = new Set<string>();
  const queue = all
    .filter((entry) => entry.file.startsWith("apps/voice/apps/server/src/"))
    .map((entry) => entry.file);
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    const source = byFile.get(file);
    if (!source) {
      continue;
    }
    for (const spec of importsOf(source, file)) {
      const target = importedFileOf(file, spec, known);
      if (target && !seen.has(target)) {
        queue.push(target);
      }
    }
  }
  const forbidden = [...seen]
    .filter(
      (f) =>
        f === "apps/server/src/core/paths.ts" ||
        f.startsWith("apps/server/src/host/")
    )
    .toSorted();
  expect(forbidden).toEqual([]);
});

test("architecture-zone-cycle-ratchet: apps/web-relay is self-contained and imports nothing from apps/server or apps/voice", () => {
  const relay = readGateCode(["apps/web-relay"]);
  expect(relay.length).toBeGreaterThan(0);
  const outside = relay.flatMap(({ file, source }) =>
    importsOf(source, file)
      .filter(
        (spec) =>
          spec.startsWith("@life/") ||
          spec.startsWith("@voice/") ||
          spec.includes("/apps/server/") ||
          spec.includes("/apps/voice/") ||
          spec.startsWith("../server") ||
          spec.startsWith("../voice")
      )
      .map((spec) => `${file} -> ${spec}`)
  );
  expect(outside).toEqual([]);
});

test("architecture-zone-cycle-ratchet: a new cycle, type import or workspace edge cannot hide", () => {
  expect(
    cyclesOf(
      new Map([
        ["a", ["b"]],
        ["b", ["a"]],
        ["c", []],
      ])
    )
  ).toEqual([["a -> b", "b -> a"]]);
  expect(
    cyclesOf(
      new Map([
        ["a", ["b"]],
        ["b", []],
      ])
    )
  ).toEqual([]);
  expect(
    importsOf(
      `import type { T } from './a'; export type { U } from './b';`,
      "a.ts"
    )
  ).toEqual(["./a", "./b"]);
  expect(
    importsOf(
      `const v = import("@voice/db"); type V = import("@voice/db").Db;`,
      "a.ts"
    )
  ).toEqual(["@voice/db", "@voice/db"]);
  expect(
    importedFileOf(
      "a.ts",
      "@voice/db",
      new Set(["apps/voice/packages/db/src/index.ts"])
    )
  ).toBe("apps/voice/packages/db/src/index.ts");
});

const IMPORT_NODE =
  /^(ImportDeclaration|ExportNamedDeclaration|ExportAllDeclaration)$/;

const HTTP_ENTRY = /\/host\/(cli|gateway)\.ts$/;
