import "./only-in-tests";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { parse } from "@babel/parser";

import { repoFiles } from "../core/git";
import { LIFE_CODE_DIR } from "../core/paths";

export interface CodeNode {
  type: string;
  [key: string]: unknown;
}

const isCodeNode = (value: unknown): value is CodeNode =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  typeof value.type === "string";

export const nodeOf = (value: unknown): CodeNode | undefined =>
  isCodeNode(value) ? value : undefined;

/** Code nodes only: comments and source locations never become calls or imports. */
export function nodesOf(value: unknown): CodeNode[] {
  const out: CodeNode[] = [];
  const visit = (item: unknown): void => {
    if (Array.isArray(item)) {
      for (const child of item) {
        visit(child);
      }
      return;
    }
    const node = nodeOf(item);
    if (!node) {
      return;
    }
    out.push(node);
    for (const key of Object.keys(node)) {
      if (!NOT_CODE.test(key)) {
        visit(node[key]);
      }
    }
  };
  visit(value);
  return out;
}

export const parseCode = (source: string, file = "code.ts") =>
  nodesOf(
    parse(source, {
      plugins: file.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"],
      sourceType: "module",
    }).program
  );

export const codeNameOf = (value: unknown): string => {
  const node = nodeOf(value);
  const raw = node?.name ?? node?.value;
  return typeof raw === "string" ||
    typeof raw === "number" ||
    typeof raw === "boolean"
    ? String(raw)
    : "";
};

export const calledOf = (value: unknown): string => {
  const node = nodeOf(value);
  return node?.type === "MemberExpression" ||
    node?.type === "OptionalMemberExpression"
    ? codeNameOf(node.property)
    : codeNameOf(node);
};

export const readGateCode = (dirs: string[]) =>
  repoFiles(LIFE_CODE_DIR, dirs, [".ts", ".tsx"])
    .filter((file) => !TEST_FILE.test(file))
    .map((file) => ({
      file,
      source: readFileSync(join(LIFE_CODE_DIR, file), "utf8"),
    }));

/** Resolve relative and workspace imports to the same graph, including type-only edges. */
export function importedFileOf(file: string, spec: string, known: Set<string>) {
  let base = spec;
  if (spec.startsWith(".")) {
    base = join(dirname(file), spec);
  } else if (spec.startsWith("@life/server/")) {
    base = `apps/server/${spec.slice(13)}`;
  } else if (spec.startsWith("@voice/db")) {
    base = `packages/voice-db/src${spec.slice(9) || "/index"}`;
  } else if (spec.startsWith("@voice/server/")) {
    base = `apps/voice-server/${spec.slice(14)}`;
  }
  return [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find(
    (candidate) => known.has(candidate)
  );
}

const NOT_CODE = /^(?:loc|extra|.*Comments|comments)$/;

const TEST_FILE =
  /\.test\.tsx?$|\.d\.ts$|\/fixtures\/|\/test-data\/|\/test-support\//;
