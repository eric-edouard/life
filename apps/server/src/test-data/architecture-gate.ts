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

export const nodeOf = (value: unknown): CodeNode | undefined =>
  value && typeof value === "object" && "type" in value
    ? (value as CodeNode)
    : undefined;

/** Code nodes only: comments and source locations never become calls or imports. */
export function nodesOf(value: unknown): CodeNode[] {
  if (Array.isArray(value)) {
    return value.flatMap(nodesOf);
  }
  const node = nodeOf(value);
  return node
    ? [
        node,
        ...Object.entries(node).flatMap(([key, child]) =>
          NOT_CODE.test(key) ? [] : nodesOf(child)
        ),
      ]
    : [];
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
  return String(node?.name ?? node?.value ?? "");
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

/** Immediate syntax children from an array field; nested descendants stay with their own scope. */
export const codeItemsOf = (value: unknown): CodeNode[] =>
  Array.isArray(value)
    ? value.flatMap((item) => {
        const node = nodeOf(item);
        return node ? [node] : [];
      })
    : [];
