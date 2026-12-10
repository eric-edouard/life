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
    "apps/voice-server/src",
    "packages/voice-db/src",
  ]);
  const known = new Set(code.map(({ file }) => file));
  const http: string[] = [];
  const voiceImports: string[] = [];
  for (const { file, source } of code.filter((entry) =>
    entry.file.startsWith("apps/server/src/")
  )) {
    for (const spec of importsOf(source, file)) {
      const resolved = importedFileOf(file, spec, known);
      if (
        spec.startsWith("@voice/") ||
        resolved?.startsWith("apps/voice-server/") ||
        resolved?.startsWith("packages/voice-db/") ||
        resolved?.startsWith("apps/voice-identity/")
      ) {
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
  expect(cyclesIn(["apps/voice-server/src", "packages/voice-db/src"])).toEqual(
    VOICE_CYCLES
  );
});

test("architecture-zone-cycle-ratchet: the voice server bundle never transitively reaches core/paths (Life.app guard) or host/", () => {
  const all = readGateCode([
    "apps/voice-server/src",
    "packages/voice-db/src",
    "apps/server/src",
  ]);
  const byFile = new Map(all.map((entry) => [entry.file, entry.source]));
  const known = new Set(byFile.keys());
  const seen = new Set<string>();
  const queue = all
    .filter((entry) => entry.file.startsWith("apps/voice-server/src/"))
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
      new Set(["packages/voice-db/src/index.ts"])
    )
  ).toBe("packages/voice-db/src/index.ts");
});

const IMPORT_NODE =
  /^(ImportDeclaration|ExportNamedDeclaration|ExportAllDeclaration)$/;

const HTTP_ENTRY = /\/host\/(cli|gateway)\.ts$/;

test("voice-reader-route-contract: relative Life imports cannot bypass the voice REST boundary", () => {
  const known = new Set([
    "apps/voice-server/src/app.ts",
    "packages/voice-db/src/index.ts",
    "apps/voice-identity/src/index.ts",
  ]);
  for (const spec of [
    "../../../voice-server/src/app",
    "../../../../packages/voice-db/src/index",
    "../../../voice-identity/src/index",
  ]) {
    expect(
      known.has(
        importedFileOf("apps/server/src/host/voice.ts", spec, known) ?? ""
      )
    ).toBe(true);
  }
});

test("voice-zones-routes-thin: declared production voice zones form an acyclic order", async () => {
  const config = await Bun.file(".fallowrc.json").json();
  const rules = config.boundaries.rules as { from: string; allow: string[] }[];
  const edges = new Map(
    rules
      .filter(({ from }) => from.startsWith("voice-") && from !== "voice-tests")
      .map(({ from, allow }) => [
        from,
        allow.filter((to) => to.startsWith("voice-")),
      ])
  );
  expect(cyclesOf(edges)).toEqual([]);
  const reverse = new Map(
    [...edges].map(([from, allow]) => [from, [...allow]])
  );
  reverse.get("voice-naming")?.push("voice-workers");
  expect(cyclesOf(reverse).flat().join("\n")).toContain(
    "voice-workers -> voice-naming"
  );
});
