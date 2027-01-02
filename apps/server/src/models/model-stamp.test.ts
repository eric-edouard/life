import { expect, test } from "bun:test";

import { MadeBy } from "../records/fields";
import {
  codeNameOf,
  nodeOf,
  parseCode,
  readGateCode,
} from "../test-data/architecture-gate";
import { llmFor, stamp } from "./llm";

const listOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

/** Zod shapes describe stored metadata; runtime objects must come from the canonical stamp. */
const manualStampsOf = (source: string) => {
  const nodes = parseCode(source);
  const shapes = new Set(
    nodes
      .filter(
        (node) =>
          node.type === "CallExpression" &&
          codeNameOf(nodeOf(node.callee)?.object) === "z" &&
          codeNameOf(nodeOf(node.callee)?.property) === "object"
      )
      .map((node) => listOf(node.arguments)[0])
  );
  return nodes.filter((node) => {
    if (node.type !== "ObjectExpression" || shapes.has(node)) {
      return false;
    }
    const keys = new Set(
      listOf(node.properties).map((property) =>
        codeNameOf(nodeOf(property)?.key)
      )
    );
    return ["engine", "model", "prompt", "run"].every((key) => keys.has(key));
  }).length;
};

const literalModelsOf = (source: string) => {
  const nodes = parseCode(source);
  const bindings = new Map(
    nodes
      .filter(
        (node) =>
          node.type === "VariableDeclarator" &&
          nodeOf(node.init)?.type === "StringLiteral"
      )
      .map((node) => [codeNameOf(node.id), codeNameOf(node.init)])
  );
  return nodes.filter((node) => {
    if (node.type !== "ObjectProperty" || codeNameOf(node.key) !== "model") {
      return false;
    }
    const value = nodeOf(node.value);
    return (
      value?.type === "StringLiteral" ||
      (value?.type === "Identifier" && bindings.has(codeNameOf(value)))
    );
  }).length;
};

test("model output metadata has one constructor and a caller never chooses a literal model", () => {
  const sources = readGateCode(["apps/server/src"]);
  expect(
    sources
      .filter(
        ({ file, source }) =>
          file !== "apps/server/src/models/llm.ts" && manualStampsOf(source) > 0
      )
      .map(({ file }) => file)
  ).toEqual([]);
  expect(
    sources
      .filter(
        ({ file, source }) =>
          !file.startsWith("apps/server/src/models/providers/") &&
          file !== "apps/server/src/core/embedder.ts" &&
          literalModelsOf(source) > 0
      )
      .map(({ file }) => file)
  ).toEqual([]);
  expect(
    manualStampsOf(
      "const madeBy = {engine: chosen, model: m, prompt: p, run: r};"
    )
  ).toBe(1);
  expect(
    manualStampsOf(
      "const madeBy = stamp(llm,prompt,run); const shape = z.object({engine:Engine,model:z.string(),prompt:z.string(),run:z.string()});"
    )
  ).toBe(0);
  expect(
    literalModelsOf('const MODEL = "other-model"; const call = {model: MODEL};')
  ).toBe(1);
  expect(literalModelsOf("const call = {model: llm.model};")).toBe(0);
  const made = stamp(
    llmFor("main", "claude"),
    "memory-pages.v6",
    "fabricated-run"
  );
  expect(MadeBy.parse(made)).toEqual(made);
  expect(
    MadeBy.safeParse({ model: "invented", prompt: "missing-engine-and-run" })
      .success
  ).toBe(false);
});
