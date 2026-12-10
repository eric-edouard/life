import { expect, test } from "bun:test";
import { PROCESSING_STEPS } from "@life/server/src/host/processing-steps";
import { nameOf, nodesOf, readCode, type SyntaxNode } from "./gate-source.test";

const SHARED_PRIMITIVES = new Set([
  "DAYS",
  "NIGHT_CALLS",
  "VOICE_NAMING_CALLS",
  "dayNow",
  "gather",
  "isDay",
  "lastDays",
  "localDate",
  "readPeople",
  "readWithPeople",
]);

const FROZEN_MATTERS_NIGHT_STEPS = new Set([
  "icons",
  "matter situations",
  "matters",
]);

const STEP_SOURCE = /^\.\.\/(?:memory|personal)\//;

/** Non-type value imports from `../memory/*` or `../personal/*` in `source` as `<module>:<imported>`. */
function stepImportsOf(source: string): string[] {
  const nodes = nodesOf(source);
  const found: string[] = [];
  for (const node of nodes) {
    if (node.type !== "ImportDeclaration" || node.importKind === "type") {
      continue;
    }
    const spec = nameOf(node.source);
    if (!(spec && STEP_SOURCE.test(spec))) {
      continue;
    }
    for (const item of (node.specifiers as SyntaxNode[] | undefined) ?? []) {
      if (item.type !== "ImportSpecifier" || item.importKind === "type") {
        continue;
      }
      const imported = nameOf(item.imported);
      if (imported && !SHARED_PRIMITIVES.has(imported)) {
        found.push(`${spec}:${imported}`);
      }
    }
  }
  return found;
}

/** Every literal `steps.at = "..."` or `steps.step("...", ...)` name in `source`. */
function nightStepNamesOf(source: string): string[] {
  const nodes = nodesOf(source);
  const found: string[] = [];
  for (const node of nodes) {
    if (node.type === "AssignmentExpression") {
      const left = node.left as SyntaxNode;
      const right = node.right as SyntaxNode;
      if (
        left.type === "MemberExpression" &&
        nameOf(left.object) === "steps" &&
        nameOf(left.property) === "at" &&
        right.type === "StringLiteral"
      ) {
        const value = nameOf(right);
        if (value) {
          found.push(value);
        }
      }
    }
    if (node.type === "CallExpression") {
      const callee = node.callee as SyntaxNode;
      const [first] = (node.arguments as SyntaxNode[] | undefined) ?? [];
      if (
        callee.type === "MemberExpression" &&
        nameOf(callee.object) === "steps" &&
        nameOf(callee.property) === "step" &&
        first?.type === "StringLiteral"
      ) {
        const value = nameOf(first);
        if (value) {
          found.push(value);
        }
      }
    }
  }
  return found;
}

const ownedStepImports = () =>
  new Set(stepImportsOf(readCode("apps/server/src/host/processing-steps.ts")));

const declaredNightNames = () =>
  new Set(PROCESSING_STEPS.map((s) => s.nightName ?? s.name));

test("processing-steps: every step has a unique name and nightly/CLI/backfill never import step runners directly", () => {
  const names = PROCESSING_STEPS.map((s) => s.name);
  expect(new Set(names).size).toBe(names.length);

  const owned = ownedStepImports();
  expect(owned.size).toBeGreaterThan(15);

  for (const file of [
    "apps/server/src/host/nightly.ts",
    "apps/server/src/host/memory-command.ts",
    "apps/server/src/host/backfill.ts",
  ]) {
    const direct = stepImportsOf(readCode(file)).filter((imp) =>
      owned.has(imp)
    );
    expect([file, direct]).toEqual([file, []]);
  }
});

test("processing-steps: every steps.at and steps.step in nightly.ts is in PROCESSING_STEPS or frozen matters", () => {
  const allowed = new Set([
    ...declaredNightNames(),
    ...FROZEN_MATTERS_NIGHT_STEPS,
  ]);
  const used = nightStepNamesOf(readCode("apps/server/src/host/nightly.ts"));
  const unknown = used.filter((name) => !allowed.has(name));
  expect(unknown).toEqual([]);
});

test("processing-steps: gate rejects a bypassed step import and an undeclared night step name", () => {
  const owned = ownedStepImports();
  const bypass = stepImportsOf(
    'import { episodes } from "../memory/episodes";'
  ).filter((imp) => owned.has(imp));
  expect(bypass).toEqual(["../memory/episodes:episodes"]);

  const allowed = new Set([
    ...declaredNightNames(),
    ...FROZEN_MATTERS_NIGHT_STEPS,
  ]);
  const badNight = nightStepNamesOf(
    'steps.at = "unlisted step"; steps.step("also unlisted", async () => ({ failed: 0 }));'
  ).filter((name) => !allowed.has(name));
  expect(badNight).toEqual(["unlisted step", "also unlisted"]);
});
