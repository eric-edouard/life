import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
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

const LEGACY_EXPORTS = [
  "migrateCorrections",
  "migrateDecisionEventTags",
  "migrateDecisionNames",
  "migrateDraftFiles",
  "migrateMatterNames",
  "migrateMessageSenders",
];
const LEGACY_RELEASE = LEGACY_EXPORTS.filter(
  (name) => name !== "migrateDecisionEventTags"
);

// Existing unmarked steps are debt under #2872. A new exported repair or release step must use onMemoryOnce.
test("architecture-migration-legacy-ratchet: all exported repairs and release steps use the one marker or the shrinking legacy list", () => {
  const source = readFileSync(
    join(LIFE_CODE_DIR, "apps/server/src/host/migrate.ts"),
    "utf8"
  );
  expect(migrationsOf(source)).toEqual({
    exports: LEGACY_EXPORTS,
    release: LEGACY_RELEASE,
    rewrites: {
      migrateCorrections: 1,
      migrateDecisionNames: 3,
      migrateDraftFiles: 1,
      migrateMatterNames: 1,
      migrateMessageSenders: 1,
    },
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
