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

const HTTP_IMPORTERS: string[] = [
  "apps/server/src/host/answer-result.ts -> apps/server/src/host/http/mcp-tool.ts",
  "apps/server/src/host/app-answer.ts -> apps/server/src/host/http/http.ts",
  "apps/server/src/host/app-answer.ts -> apps/server/src/host/http/local-key.ts",
  "apps/server/src/host/app-answer.ts -> apps/server/src/host/http/oauth.ts",
  "apps/server/src/host/change-registered-agent.ts -> apps/server/src/host/http/mcp-tool.ts",
  "apps/server/src/host/chat-marks.ts -> apps/server/src/host/http/oauth.ts",
  "apps/server/src/host/correct-matter.ts -> apps/server/src/host/http/mcp-tool.ts",
  "apps/server/src/host/grants-command.ts -> apps/server/src/host/http/oauth.ts",
  "apps/server/src/host/mac-steps.ts -> apps/server/src/host/http/oauth.ts",
  "apps/server/src/host/settings-gate.ts -> apps/server/src/host/http/oauth.ts",
  "apps/server/src/host/voice.ts -> apps/server/src/host/http/http.ts",
  "apps/server/src/host/voice.ts -> apps/server/src/host/http/mac-link.ts",
  "apps/server/src/host/windows/setup-server.ts -> apps/server/src/host/http/http.ts",
  "apps/server/src/host/windows/setup-server.ts -> apps/server/src/host/http/local-key.ts",
];
const VOICE_CYCLES: string[][] = [
  [
    "apps/voice/apps/server/src/mac-llm.ts -> apps/voice/apps/server/src/providers.ts",
    "apps/voice/apps/server/src/mac-socket.ts -> apps/voice/apps/server/src/mac-llm.ts",
    "apps/voice/apps/server/src/mac-socket.ts -> apps/voice/apps/server/src/providers.ts",
    "apps/voice/apps/server/src/mac-socket.ts -> apps/voice/apps/server/src/quiet-ranges.ts",
    "apps/voice/apps/server/src/providers.ts -> apps/voice/apps/server/src/mac-socket.ts",
    "apps/voice/apps/server/src/quiet-ranges.ts -> apps/voice/apps/server/src/mac-socket.ts",
  ],
  [
    "apps/voice/apps/server/src/naming-queue.ts -> apps/voice/apps/server/src/voice-map.ts",
    "apps/voice/apps/server/src/voice-map.ts -> apps/voice/apps/server/src/naming-queue.ts",
  ],
];

test("architecture-zone-cycle-ratchet: Life uses the voice REST boundary; host/http has named importers", () => {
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
