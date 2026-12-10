import { expect, test } from "bun:test";
import { PROCESSING_STEPS } from "@life/server/src/host/night/processing-steps";
import type { SyntaxNode } from "./gate-source.test";
import { nameOf, nodesOf, readCode } from "./gate-source.test";

const SHARED_PRIMITIVES = new Set([
  "DAYS",
  "NIGHT_CALLS",
  "dayStart",
  "VOICE_NAMING_CALLS",
  "dayNow",
  "gather",
  "isDay",
  "isOpenMatter",
  "lastDays",
  "listening",
  "localDate",
  "readMatterRecords",
  "readPeople",
  "readWithPeople",
]);

const FROZEN_MATTERS_NIGHT_STEPS = new Set([
  "icons",
  "matter situations",
  "matters",
]);

const NIGHT_ORCHESTRATOR_LABELS = new Set(["actions", "commit", "spending"]);

const STEP_SOURCE = /^(?:\.\.\/)+(?:memory|personal)\//;

/** Non-type value imports from `memory/*` or `personal/*` in `source` as `<module>:<imported>`. */
function stepImportsOf(source: string): string[] {
  const found: string[] = [];
  for (const node of nodesOf(source)) {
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
  const found: string[] = [];
  for (const node of nodesOf(source)) {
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

/** Ordered step names invoked via `runNightStep(steps, "<name>", ...)` or `runProcessingStep("<name>", ...)` in `source`. */
function invokedStepsOf(source: string): string[] {
  const found: string[] = [];
  for (const node of nodesOf(source)) {
    if (node.type !== "CallExpression") {
      continue;
    }
    const callee = nameOf(node.callee as SyntaxNode);
    const args = (node.arguments as SyntaxNode[] | undefined) ?? [];
    const [firstArg, secondArg] = args;
    let arg: (typeof args)[number] | undefined;
    if (callee === "runNightStep") {
      arg = secondArg;
    } else if (callee === "runProcessingStep") {
      arg = firstArg;
    }
    if (arg?.type === "StringLiteral") {
      const value = nameOf(arg);
      if (value) {
        found.push(value);
      }
    }
  }
  return found;
}

const ownedStepImports = () =>
  new Set(
    stepImportsOf(readCode("apps/server/src/host/night/processing-steps.ts"))
  );

const allowedNightLabels = () =>
  new Set([
    ...PROCESSING_STEPS.map((s) => s.nightName ?? s.name),
    ...FROZEN_MATTERS_NIGHT_STEPS,
    ...NIGHT_ORCHESTRATOR_LABELS,
  ]);

test("processing-steps: every step has a unique name and nightly/CLI/backfill never import step runners directly", () => {
  const names = PROCESSING_STEPS.map((s) => s.name);
  expect(new Set(names).size).toBe(names.length);

  const owned = ownedStepImports();
  expect(owned.size).toBeGreaterThan(15);

  for (const file of [
    "apps/server/src/host/night/nightly.ts",
    "apps/server/src/host/commands/memory-command.ts",
    "apps/server/src/host/night/backfill.ts",
  ]) {
    const direct = stepImportsOf(readCode(file)).filter((imp) =>
      owned.has(imp)
    );
    expect([file, direct]).toEqual([file, []]);
  }
});

test("processing-steps: nightly.ts steps match PROCESSING_STEPS order and allowed labels", () => {
  const nightly = readCode("apps/server/src/host/night/nightly.ts");
  const allowed = allowedNightLabels();
  expect(nightStepNamesOf(nightly).filter((n) => !allowed.has(n))).toEqual([]);

  const indexOf = new Map<string, number>(
    PROCESSING_STEPS.map((s, i) => [s.name, i])
  );
  const invoked = invokedStepsOf(nightly);
  expect(invoked.length).toBeGreaterThan(10);
  const indices = invoked.map((name) => indexOf.get(name) ?? -1);
  expect(indices.every((i) => i >= 0)).toBe(true);
  expect(indices).toEqual([...indices].sort((a, b) => a - b));
});

test("processing-steps: gate rejects a bypassed step import and an undeclared night step name", () => {
  const owned = ownedStepImports();
  expect(
    stepImportsOf(
      'import { episodes } from "../../memory/episodes/episodes";'
    ).filter((imp) => owned.has(imp))
  ).toEqual(["../../memory/episodes/episodes:episodes"]);

  const allowed = allowedNightLabels();
  expect(
    nightStepNamesOf(
      'steps.at = "unlisted step"; steps.step("also unlisted", async () => ({ failed: 0 }));'
    ).filter((name) => !allowed.has(name))
  ).toEqual(["unlisted step", "also unlisted"]);
});
