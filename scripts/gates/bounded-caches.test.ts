import { expect, test } from "bun:test";

import type { CodeNode } from "@life/server/src/test-data/architecture-gate";
import {
  calledOf,
  codeNameOf,
  nodeOf,
  parseCode,
  readGateCode,
} from "@life/server/src/test-data/architecture-gate";

import { isExempt } from "./exemptions";

const parsedServerCode: () => {
  file: string;
  nodes: CodeNode[];
  source: string;
}[] = (() => {
  let cached: { file: string; nodes: CodeNode[]; source: string }[] | undefined;
  return (): { file: string; nodes: CodeNode[]; source: string }[] => {
    cached ??= readGateCode(["apps/server/src"]).map(({ file, source }) => ({
      file,
      nodes: parseCode(source, file),
      source,
    }));
    return cached;
  };
})();

// Bounded by closed fixed enum cardinality or strictly cleaned up on completion (never grows with history).
const BOUNDED_BY_CONSTRUCTION: Record<string, string[]> = {
  "apps/server/src/core/cached.ts": ["entries"],
  "apps/server/src/core/gog.ts": ["BOOLEAN_FLAGS"],
  "apps/server/src/core/lock.ts": ["serviceOwners", "tails"],
  "apps/server/src/core/log-line.ts": ["PROCESSES", "writers"],
  "apps/server/src/core/shape-report.ts": ["STRUCTURAL"],
};

const isNewMapOrSet = (node: unknown) => {
  const n = nodeOf(node);
  return (
    n?.type === "NewExpression" &&
    (codeNameOf(n.callee) === "Map" || codeNameOf(n.callee) === "Set")
  );
};

function declMapNames(stmt: ReturnType<typeof nodeOf>): string[] {
  if (
    stmt?.type !== "VariableDeclaration" ||
    !Array.isArray(stmt.declarations)
  ) {
    return [];
  }
  const out: string[] = [];
  for (const d of stmt.declarations) {
    const vd = nodeOf(d);
    if (vd && isNewMapOrSet(vd.init)) {
      out.push(codeNameOf(vd.id));
    }
  }
  return out;
}

const isFnNode = (n: ReturnType<typeof nodeOf>) =>
  n?.type === "FunctionDeclaration" ||
  n?.type === "FunctionExpression" ||
  n?.type === "ArrowFunctionExpression";

function returnsClosure(stmts: readonly unknown[]) {
  return stmts.some((st) => {
    const r = nodeOf(st);
    if (r?.type !== "ReturnStatement") {
      return false;
    }
    const arg = nodeOf(r.argument);
    return (
      arg?.type === "ArrowFunctionExpression" ||
      arg?.type === "FunctionExpression"
    );
  });
}

function factoryBlockOf(decl: ReturnType<typeof nodeOf>) {
  let fn: ReturnType<typeof nodeOf>;
  if (decl?.type === "FunctionDeclaration") {
    fn = decl;
  } else if (
    decl?.type === "VariableDeclaration" &&
    Array.isArray(decl.declarations)
  ) {
    fn = nodeOf(nodeOf(decl.declarations[0])?.init);
  }
  if (!isFnNode(fn)) {
    return undefined;
  }
  const body = nodeOf(fn?.body);
  return body?.type === "BlockStatement" && Array.isArray(body.body)
    ? body.body
    : undefined;
}

/**
 * Finds unbounded `new Map()` / `new Set()` declarations in `source` at module scope OR inside factory functions that
 * return a closure capturing the map/set (catching `keptReader` / `keptOver` patterns like `files.ts:91,118`).
 */
function unboundedCachesOf(
  source: string,
  file = "code.ts",
  nodes = parseCode(source, file)
): string[] {
  const found: string[] = [];
  for (const n of nodes) {
    if (n.type !== "Program" || !Array.isArray(n.body)) {
      continue;
    }
    for (const stmt of n.body) {
      const s = nodeOf(stmt);
      const decl =
        s?.type === "ExportNamedDeclaration" ? nodeOf(s.declaration) : s;
      found.push(...declMapNames(decl));
      const stmts = factoryBlockOf(decl);
      if (stmts && returnsClosure(stmts)) {
        for (const st of stmts) {
          found.push(...declMapNames(nodeOf(st)));
        }
      }
    }
  }
  return found.toSorted();
}

const fnParamCount = (n: ReturnType<typeof nodeOf>) =>
  n &&
  (n.type === "ArrowFunctionExpression" ||
    n.type === "FunctionExpression" ||
    n.type === "FunctionDeclaration") &&
  Array.isArray(n.params)
    ? n.params.length
    : undefined;

function startParamCountsOf(nodes: ReturnType<typeof parseCode>) {
  const counts = new Map<string, number>();
  for (const n of nodes) {
    if (n.type === "FunctionDeclaration" && nodeOf(n.id)) {
      const len = fnParamCount(n);
      if (len !== undefined) {
        counts.set(codeNameOf(n.id), len);
      }
    }
    if (n.type === "VariableDeclarator" && nodeOf(n.id)) {
      const len = fnParamCount(nodeOf(n.init));
      if (len !== undefined) {
        counts.set(codeNameOf(n.id), len);
      }
    }
  }
  return counts;
}

/** Finds `readAppended(...)` calls whose `start` callback takes a `last` parameter (inline or named). */
function cloningReadAppendedOf(
  source: string,
  file = "code.ts",
  nodes = parseCode(source, file)
): number {
  const declParams = startParamCountsOf(nodes);
  let count = 0;
  for (const n of nodes) {
    if (
      n.type !== "CallExpression" ||
      calledOf(n.callee) !== "readAppended" ||
      !Array.isArray(n.arguments)
    ) {
      continue;
    }
    const start = nodeOf(n.arguments[2]);
    const paramLen =
      start?.type === "Identifier"
        ? (declParams.get(codeNameOf(start)) ?? 0)
        : (fnParamCount(start) ?? 0);
    if (paramLen > 0) {
      count += 1;
    }
  }
  return count;
}

const MEMORY_JSONL_DEFS = new Set([
  "apps/server/src/memory/store/memory-paths.ts",
  "apps/server/src/memory/units/told-life.ts",
  "apps/server/src/memory/ledger/icon-picks.ts",
  "apps/server/src/memory/matters/instructions.ts",
]);
const MEMORY_JSONL_BASENAME = /^[a-z0-9-]+\.jsonl$/;
// Pre-existing non-memory references to memory/*.jsonl basenames, lowered as each shrinks; at 0 it leaves.
const MEMORY_JSONL_CAPS: Record<string, number> = {
  "apps/server/src/host/setup/init.ts": 1,
};

/** These retired daemon caches grew with every export or whole-history card fold. */
const retiredHostCachesOf = (
  source: string,
  file: string,
  nodes = parseCode(source, file)
): string[] =>
  nodes
    .filter((n) => n.type === "VariableDeclarator")
    .map((n) => codeNameOf(n.id))
    .filter((name) => ["triedExports", "cardActsCache"].includes(name));

test("architecture-bounded-caches: host history caches stay retired", () => {
  expect(
    parsedServerCode()
      .filter(({ file }) => file.startsWith("apps/server/src/host/"))
      .flatMap(({ file, nodes, source }) =>
        retiredHostCachesOf(source, file, nodes).map(
          (name) => `${file}:${name}`
        )
      )
  ).toEqual([]);
  expect(
    retiredHostCachesOf(
      "const triedExports = new Set(); const cardActsCache = new WeakMap();",
      "apps/server/src/host/processes/archive.ts"
    )
  ).toEqual(["triedExports", "cardActsCache"]);
});

function stringLiteralsOf(nodes: CodeNode[]): string[] {
  return nodes.flatMap((n) =>
    n.type === "StringLiteral" && typeof n.value === "string" ? [n.value] : []
  );
}

test("architecture-bounded-caches: every long-lived cache in core/ (module or factory closure) is bounded", () => {
  const unexpected: Record<string, string[]> = {};
  const coreFiles = parsedServerCode().filter((entry) =>
    entry.file.startsWith("apps/server/src/core/")
  );
  for (const { file, nodes, source } of coreFiles) {
    const allowed = new Set(BOUNDED_BY_CONSTRUCTION[file]);
    const bad = unboundedCachesOf(source, file, nodes).filter(
      (n) => !allowed.has(n)
    );
    if (bad.length > 0) {
      unexpected[file] = bad;
    }
  }
  expect(unexpected).toEqual({});
});

test("architecture-bounded-caches: no readAppended caller clones its previous fold (in place is its only mode)", () => {
  const cloning: Record<string, number> = {};
  for (const { file, nodes, source } of parsedServerCode()) {
    const c = cloningReadAppendedOf(source, file, nodes);
    if (c > 0) {
      cloning[file] = c;
    }
  }
  expect(cloning).toEqual({});
});

test("architecture-bounded-caches: every memory/*.jsonl basename literal has one canonical definition", () => {
  const files = parsedServerCode().filter(
    ({ file }) =>
      !(
        file.startsWith("apps/server/src/records/") ||
        isExempt("bounded-caches", file)
      )
  );
  const basenames = new Set(
    files
      .filter(({ file }) => MEMORY_JSONL_DEFS.has(file))
      .flatMap(({ nodes }) =>
        stringLiteralsOf(nodes).filter((s) => MEMORY_JSONL_BASENAME.test(s))
      )
  );
  expect(basenames.size).toBeGreaterThan(0);
  const cappedCounts: Record<string, number> = {};
  const uncappedCounts = new Map<string, string[]>();
  for (const { file, nodes } of files) {
    const hits = stringLiteralsOf(nodes).filter((s) => basenames.has(s));
    if (hits.length === 0) {
      continue;
    }
    if (file in MEMORY_JSONL_CAPS) {
      cappedCounts[file] = hits.length;
    } else {
      for (const hit of hits) {
        uncappedCounts.set(hit, [...(uncappedCounts.get(hit) ?? []), file]);
      }
    }
  }
  expect(cappedCounts).toEqual(MEMORY_JSONL_CAPS);
  const duplicates = Object.fromEntries(
    [...uncappedCounts].filter(([, where]) => where.length > 1)
  );
  expect(duplicates).toEqual({});
});

test("architecture-bounded-caches: catches module Maps, factory-closure Maps, and cloning readAppended callbacks", () => {
  expect(
    unboundedCachesOf(`
      const globalCache = new Map<string, number>();
      export function makeReader() {
        const kept = new Map<string, string>();
        return (k: string) => kept.get(k);
      }
      export function localOnly() {
        const scratch = new Map<string, number>();
        return scratch.size;
      }
    `)
  ).toEqual(["globalCache", "kept"]);
  expect(
    cloningReadAppendedOf(`
      const copyFn = (last?: number[]) => [...(last ?? [])];
      readAppended(p, S, (last) => [...(last ?? [])], (a, r) => a.push(r));
      readAppended(p, S, copyFn, (a, r) => a.push(r));
      readAppended(p, S, () => [], (a, r) => a.push(r));
    `)
  ).toBe(2);
});
