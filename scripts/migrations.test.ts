import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import {
  calledOf,
  codeNameOf,
  nodeOf,
  nodesOf,
  parseCode,
} from "@life/server/src/test-data/architecture-gate";

function migrationsOf(source: string) {
  const nodes = parseCode(source);
  const definitions = new Map(
    nodes.flatMap((n) => {
      if (n.type === "FunctionDeclaration") {
        return [[codeNameOf(n.id), n] as const];
      }
      if (
        n.type === "VariableDeclarator" &&
        FUNCTION_EXPRESSION.test(nodeOf(n.init)?.type ?? "")
      ) {
        return [[codeNameOf(n.id), nodeOf(n.init)] as const];
      }
      return [];
    })
  );
  const callsOf = (n: unknown) =>
    nodesOf(n)
      .filter((part) => part.type === "CallExpression")
      .map((part) => calledOf(part.callee));
  const exports = nodes
    .filter((n) => n.type === "ExportNamedDeclaration")
    .flatMap((n) => {
      const declaration = nodeOf(n.declaration);
      return declaration?.type === "FunctionDeclaration"
        ? [codeNameOf(declaration.id)]
        : nodesOf(declaration)
            .filter((part) => part.type === "VariableDeclarator")
            .map((part) => codeNameOf(part.id));
    })
    .filter((name) => MIGRATION_NAME.test(name));
  const onceOf = (name: string, seen = new Set<string>()): boolean => {
    if (seen.has(name)) {
      return false;
    }
    seen.add(name);
    const calls = callsOf(definitions.get(name));
    return (
      calls.includes("onMemoryOnce") ||
      calls.some((call) => definitions.has(call) && onceOf(call, new Set(seen)))
    );
  };
  return {
    exports: exports
      .filter((name) => name !== "migrateSettingsFile" && !onceOf(name))
      .toSorted(),
    release: callsOf(definitions.get("runReleaseMigrations"))
      .filter((name) => name !== "migrateSettingsFile" && !onceOf(name))
      .toSorted(),
    rewrites: Object.fromEntries(
      [...definitions].flatMap(([name, n]) => {
        const count = callsOf(n).filter(
          (call) => call === "rewriteMemoryLines"
        ).length;
        return count ? [[name, count]] : [];
      })
    ),
  };
}

// Under the rebuild ruling (docs/plans/2026-12-10-rebuild-data-changes.md), all already-run release steps
// in host/migrate.ts are deleted. If host/migrate.ts is ever re-introduced, every exported repair/release step
// must use a completion marker (zero unmarked legacy steps).
test("architecture-migration-legacy-ratchet: no unmarked release steps remain in host/migrate.ts", () => {
  const path = join(LIFE_CODE_DIR, "apps/server/src/host/migrate.ts");
  if (!existsSync(path)) {
    return;
  }
  expect(migrationsOf(readFileSync(path, "utf8"))).toEqual({
    exports: [],
    release: [],
    rewrites: {},
  });
});

test("architecture-migration-legacy-ratchet: a new bypass or rewrite is detected; marked steps pass", () => {
  const marked =
    "function onMemoryOnce() {} export const repairNew = () => onMemoryOnce(); export async function runReleaseMigrations() { await repairNew(); }";
  expect(migrationsOf(marked)).toEqual({
    exports: [],
    release: [],
    rewrites: {},
  });
  expect(
    migrationsOf(
      marked.replace("() => onMemoryOnce()", "() => rewriteMemoryLines()")
    )
  ).toEqual({
    exports: ["repairNew"],
    release: ["repairNew"],
    rewrites: { repairNew: 1 },
  });
});

const FUNCTION_EXPRESSION = /FunctionExpression$/;

const MIGRATION_NAME = /^(migrate|repair)/;
