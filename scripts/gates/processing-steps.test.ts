import { expect, test as it } from "bun:test";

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

const NIGHT_ORCHESTRATOR_LABELS = new Set(["actions", "commit", "spending"]);

const STEP_SOURCE = /^(?:\.\.\/)+(?:memory|personal)\//u;

/** Non-type value imports from `memory/*` or `personal/*` in `source` as `<module>:<imported>`. */
function stepImportsOf(source: string): string[] {
  const found: string[] = [];
  for (const node of nodesOf(source)) {
    if (node.type !== "ImportDeclaration" || node.importKind === "type") {
      continue;
    }
    const spec = nameOf(node.source);
    if (!(spec !== undefined && spec !== "" && STEP_SOURCE.test(spec))) {
      continue;
    }
    for (const item of (node.specifiers as SyntaxNode[] | undefined) ?? []) {
      if (item.type !== "ImportSpecifier" || item.importKind === "type") {
        continue;
      }
      const imported = nameOf(item.imported);
      if (
        imported !== undefined &&
        imported !== "" &&
        imported !== "ADD_ON_STEPS" &&
        !SHARED_PRIMITIVES.has(imported)
      ) {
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
        if (value !== undefined && value !== "") {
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
        if (value !== undefined && value !== "") {
          found.push(value);
        }
      }
    }
  }
  return found;
}

/** There is one inventory loop; callers cannot select a second execution order. */
function inventoryProblems(source: string) {
  const nodes = nodesOf(source);
  const loops = nodes.filter(
    (n) => n.type === "ForOfStatement" && nameOf(n.right) === "inventory"
  );
  const calls = nodes.filter(
    (n) => n.type === "CallExpression" && nameOf(n.callee) === "runNightStep"
  );
  const names = nodes.filter(
    (n) =>
      n.type === "MemberExpression" &&
      nameOf(n.object) === "entry" &&
      nameOf(n.property) === "name"
  );
  return loops.length === 1 && calls.length === 1 && names.length > 0
    ? []
    : ["inventory bypass or outcome lost"];
}

function invokedStepsOf(source: string) {
  return nodesOf(source).filter(
    (n) =>
      n.type === "CallExpression" &&
      ["runNightStep", "runProcessingStep"].includes(nameOf(n.callee) ?? "")
  );
}

const ownedStepImports = () =>
  new Set(
    stepImportsOf(readCode("apps/server/src/host/night/processing-steps.ts"))
  );

const allowedNightLabels = () =>
  new Set([
    ...PROCESSING_STEPS.map((s) => s.nightName ?? s.name),
    ...NIGHT_ORCHESTRATOR_LABELS,
  ]);

it("processing-steps: every step has a unique name and nightly/CLI/backfill never import step runners directly", (): void => {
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
    expect([file, direct]).toStrictEqual([file, []]);
  }
});

it("processing-steps: nightly.ts steps match PROCESSING_STEPS order and allowed labels", (): void => {
  const nightly = readCode("apps/server/src/host/night/nightly.ts");
  const allowed = allowedNightLabels();
  expect(
    nightStepNamesOf(nightly).filter((n) => !allowed.has(n))
  ).toStrictEqual([]);

  expect(invokedStepsOf(nightly)).toStrictEqual([]);
  const table = readCode("apps/server/src/host/night/processing-steps.ts");
  expect(inventoryProblems(table)).toStrictEqual([]);
  const names = PROCESSING_STEPS.map((s) => s.name);
  expect(names.indexOf("matters")).toBeGreaterThan(names.indexOf("extract"));
  expect(names.indexOf("icons")).toBeGreaterThan(names.indexOf("matters"));
});

it("processing-steps: gate rejects a bypassed step import and an undeclared night step name", (): void => {
  const owned = ownedStepImports();
  expect(
    stepImportsOf(
      'import { episodes } from "../../memory/episodes/episodes";'
    ).filter((imp) => owned.has(imp))
  ).toStrictEqual(["../../memory/episodes/episodes:episodes"]);

  const allowed = allowedNightLabels();
  expect(
    nightStepNamesOf(
      'steps.at = "unlisted step"; steps.step("also unlisted", async () => ({ failed: 0 }));'
    ).filter((name) => !allowed.has(name))
  ).toStrictEqual(["unlisted step", "also unlisted"]);
});

it("processing-steps: rejects a second ordering loop or dropped inventory outcomes", (): void => {
  const source = readCode("apps/server/src/host/night/processing-steps.ts");
  expect(
    inventoryProblems(
      source.replace(
        "for (const entry of inventory)",
        "for (const entry of [...inventory].reverse())"
      )
    )
  ).not.toStrictEqual([]);
  expect(
    inventoryProblems(source.replace("[entry.name]: result", "ignored: result"))
  ).not.toStrictEqual([]);
  expect(invokedStepsOf('runNightStep(steps, "extract", ctx)')).toHaveLength(1);
});
