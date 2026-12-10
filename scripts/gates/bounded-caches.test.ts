import { expect, test } from "bun:test";
import {
  calledOf,
  codeNameOf,
  nodeOf,
  parseCode,
  readGateCode,
} from "@life/server/src/test-data/architecture-gate";
import { isExempt } from "./exemptions";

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

const fnParamCount = (n: ReturnType<typeof nodeOf>) =>
  n &&
  (n.type === "ArrowFunctionExpression" ||
    n.type === "FunctionExpression" ||
    n.type === "FunctionDeclaration")
    ? (n.params as unknown[]).length
    : undefined;

function startParamCountsOf(nodes: ReturnType<typeof parseCode>) {
  const counts = new Map<string, number>();
  for (const n of nodes) {
    if (n.type === "FunctionDeclaration" && n.id) {
      const len = fnParamCount(n);
      if (len !== undefined) {
        counts.set(codeNameOf(n.id), len);
      }
    }
    if (n.type === "VariableDeclarator" && n.id) {
      const len = fnParamCount(nodeOf(n.init));
      if (len !== undefined) {
        counts.set(codeNameOf(n.id), len);
      }
    }
  }
  return counts;
}

function hasInPlaceTrue(optNode: ReturnType<typeof nodeOf>) {
  if (optNode?.type !== "ObjectExpression") {
    return false;
  }
  return (optNode.properties as unknown[]).some((p) => {
    const prop = nodeOf(p);
    const val = nodeOf(prop?.value);
    return (
      prop?.type === "ObjectProperty" &&
      codeNameOf(prop.key) === "inPlace" &&
      val?.type === "BooleanLiteral" &&
      val.value === true
    );
  });
}

/** Finds `readAppended(...)` calls whose `start` callback takes a `last` parameter (inline or named). */
function cloningReadAppendedOf(source: string, file = "code.ts"): number {
  const nodes = parseCode(source, file);
  const declParams = startParamCountsOf(nodes);
  let count = 0;
  for (const n of nodes) {
    if (n.type !== "CallExpression" || calledOf(n.callee) !== "readAppended") {
      continue;
    }
    const start = nodeOf((n.arguments as unknown[])[2]);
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

/** Finds `readAppended(...)` calls that omit `{ inPlace: true }`. */
function missingInPlaceReadAppendedOf(
  source: string,
  file = "code.ts"
): number {
  const nodes = parseCode(source, file);
  let count = 0;
  for (const n of nodes) {
    if (n.type !== "CallExpression" || calledOf(n.callee) !== "readAppended") {
      continue;
    }
    if (!hasInPlaceTrue(nodeOf((n.arguments as unknown[])[4]))) {
      count += 1;
    }
  }
  return count;
}

const MEMORY_JSONL_DEFS = new Set([
  "apps/server/src/memory/store/memory-paths.ts",
  "apps/server/src/memory/ledger/complaint-record.ts",
  "apps/server/src/memory/units/told-life.ts",
  "apps/server/src/memory/ledger/icon-picks.ts",
  "apps/server/src/memory/ledger/instructions.ts",
]);
const MEMORY_JSONL_BASENAME = /^[a-z0-9-]+\.jsonl$/;
// Pre-existing non-memory references to memory/*.jsonl basenames, lowered as each shrinks; at 0 it leaves.
const MEMORY_JSONL_CAPS: Record<string, number> = {
  "apps/server/src/host/design/design-catalog-store.ts": 1,
  "apps/server/src/host/setup/init.ts": 1,
};

function stringLiteralsOf(source: string, file: string): string[] {
  return parseCode(source, file).flatMap((n) =>
    n.type === "StringLiteral" && typeof n.value === "string" ? [n.value] : []
  );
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

test("architecture-bounded-caches: no non-matters readAppended caller clones its previous fold or omits { inPlace: true }", () => {
  const cloning: Record<string, number> = {};
  const missingInPlace: Record<string, number> = {};
  for (const { file, source } of readGateCode(["apps/server/src"])) {
    if (isExempt("bounded-caches", file)) {
      continue;
    }
    const c = cloningReadAppendedOf(source, file);
    if (c > 0) {
      cloning[file] = c;
    }
    const m = missingInPlaceReadAppendedOf(source, file);
    if (m > 0) {
      missingInPlace[file] = m;
    }
  }
  // `host/watcher/inbound.ts` intentionally omits `{ inPlace: true }` and clones via `copyTodoLedger` for snapshot isolation.
  expect(cloning).toEqual({ "apps/server/src/host/watcher/inbound.ts": 1 });
  expect(missingInPlace).toEqual({
    "apps/server/src/host/watcher/inbound.ts": 1,
  });
});

test("architecture-bounded-caches: every memory/*.jsonl basename literal has one canonical definition", () => {
  const files = readGateCode(["apps/server/src"]).filter(
    ({ file }) =>
      !(
        file.startsWith("apps/server/src/records/") ||
        isExempt("bounded-caches", file)
      )
  );
  const basenames = new Set(
    files
      .filter(({ file }) => MEMORY_JSONL_DEFS.has(file))
      .flatMap(({ file, source }) =>
        stringLiteralsOf(source, file).filter((s) =>
          MEMORY_JSONL_BASENAME.test(s)
        )
      )
  );
  expect(basenames.size).toBeGreaterThan(0);
  const cappedCounts: Record<string, number> = {};
  const uncappedCounts = new Map<string, string[]>();
  for (const { file, source } of files) {
    const hits = stringLiteralsOf(source, file).filter((s) => basenames.has(s));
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

test("architecture-bounded-caches: catches module Maps, factory-closure Maps, and cloning/non-inPlace readAppended callbacks", () => {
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
      readAppended(p, S, () => [], (a, r) => a.push(r), { inPlace: true });
    `)
  ).toBe(2);
  expect(
    missingInPlaceReadAppendedOf(`
      readAppended(p, S, () => [], (a, r) => a.push(r));
      readAppended(p, S, () => [], (a, r) => a.push(r), { inPlace: true });
    `)
  ).toBe(1);
});
