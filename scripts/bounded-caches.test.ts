import { expect, test } from "bun:test";
import {
  calledOf,
  codeNameOf,
  nodeOf,
  parseCode,
  readGateCode,
} from "@life/server/src/test-data/architecture-gate";

// Bounded by closed fixed enum cardinality or strictly cleaned up on completion (never grows with history).
const BOUNDED_BY_CONSTRUCTION: Record<string, string[]> = {
  "apps/server/src/core/cached.ts": ["entries"],
  "apps/server/src/core/gog.ts": ["BOOLEAN_FLAGS"],
  "apps/server/src/core/lock.ts": ["serviceOwners", "tails"],
  "apps/server/src/core/log-line.ts": ["PROCESSES", "REFUSALS", "writers"],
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
  if (stmt?.type !== "VariableDeclaration") {
    return [];
  }
  const out: string[] = [];
  for (const d of stmt.declarations as unknown[]) {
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
  } else if (decl?.type === "VariableDeclaration") {
    fn = nodeOf(nodeOf((decl.declarations as unknown[])[0])?.init);
  }
  if (!isFnNode(fn)) {
    return;
  }
  const body = nodeOf(fn?.body);
  return body?.type === "BlockStatement" ? (body.body as unknown[]) : undefined;
}

/**
 * Finds unbounded `new Map()` / `new Set()` declarations in `source` at module scope OR inside factory functions that
 * return a closure capturing the map/set (catching `keptReader` / `keptOver` patterns like `files.ts:91,118`).
 */
function unboundedCachesOf(source: string, file = "code.ts"): string[] {
  const found: string[] = [];
  for (const n of parseCode(source, file)) {
    if (n.type !== "Program") {
      continue;
    }
    for (const stmt of n.body as unknown[]) {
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

/** Finds `readAppended(...)` calls whose `start` callback takes a `last` parameter (the old O(N) cloning shape). */
function cloningReadAppendedOf(source: string, file = "code.ts"): number {
  const nodes = parseCode(source, file);
  let count = 0;
  for (const n of nodes) {
    if (n.type !== "CallExpression" || calledOf(n.callee) !== "readAppended") {
      continue;
    }
    const start = nodeOf((n.arguments as unknown[])[2]);
    if (
      start &&
      (start.type === "ArrowFunctionExpression" ||
        start.type === "FunctionExpression") &&
      (start.params as unknown[]).length > 0
    ) {
      count += 1;
    }
  }
  return count;
}

test("architecture-bounded-caches: every long-lived cache in core/ (module or factory closure) is bounded", () => {
  const unexpected: Record<string, string[]> = {};
  for (const { file, source } of readGateCode(["apps/server/src/core"])) {
    const allowed = new Set(BOUNDED_BY_CONSTRUCTION[file] ?? []);
    const bad = unboundedCachesOf(source, file).filter((n) => !allowed.has(n));
    if (bad.length > 0) {
      unexpected[file] = bad;
    }
  }
  expect(unexpected).toEqual({});
});

test("architecture-bounded-caches: no non-matters readAppended caller clones its previous fold", () => {
  const found: Record<string, number> = {};
  for (const { file, source } of readGateCode(["apps/server/src"])) {
    if (file.startsWith("apps/server/src/memory/matters/")) {
      continue;
    }
    const n = cloningReadAppendedOf(source, file);
    if (n > 0) {
      found[file] = n;
    }
  }
  expect(found).toEqual({});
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
      readAppended(p, S, (last) => [...(last ?? [])], (a, r) => a.push(r));
      readAppended(p, S, () => [], (a, r) => a.push(r));
    `)
  ).toBe(1);
});
