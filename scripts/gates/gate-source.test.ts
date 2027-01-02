import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

import { parse } from "@babel/parser";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

const NODE_METADATA =
  /^(?:comments|innerComments|leadingComments|trailingComments|loc|extra)$/;
const SOURCE_EXTENSION = /\.(?:tsx?|jsx?)$/;
const COMMENT_CHARS = /[^\n]/g;

/** The server's code, and what is test code under `apps/`: shared by the gates so they scan the same files. */
export const ROOT = "apps/server/src/";
export const TEST_FILE =
  /\.test\.tsx?$|\/Tests\/|\/test-data\/|\/test-support\//;

// Shared syntax reads for the architecture gates; no module scanned here is executed. A `.test.ts` file with no test
// of its own: it imports `@babel/parser`, a dev dependency fallow allows only in test files.
export interface SyntaxNode {
  type: string;
  [key: string]: unknown;
}
export const isNode = (value: unknown): value is SyntaxNode =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  typeof value.type === "string";

export const nodeAt = (
  node: SyntaxNode,
  key: string
): SyntaxNode | undefined => {
  const child = node[key];
  return isNode(child) ? child : undefined;
};

/** Preserves sparse slots (`null` holes in `ArrayExpression.elements`), unlike `nodesAt`. */
export const arrayAt = (node: SyntaxNode, key: string): unknown[] => {
  const list = node[key];
  return Array.isArray(list) ? list : [];
};

export const strAt = (node: SyntaxNode, key: string): string | undefined => {
  const value = node[key];
  return typeof value === "string" ? value : undefined;
};

export const numAt = (node: SyntaxNode, key: string): number | undefined => {
  const value = node[key];
  return typeof value === "number" ? value : undefined;
};

export const quasiTextOf = (part: unknown): string => {
  if (!isNode(part)) {
    return "";
  }
  const { value } = part;
  if (typeof value !== "object" || value === null) {
    return "";
  }
  const cooked =
    "cooked" in value && typeof value.cooked === "string"
      ? value.cooked
      : undefined;
  const raw = "raw" in value && typeof value.raw === "string" ? value.raw : "";
  return cooked ?? raw;
};

export const codeChildrenOf = (node: SyntaxNode) =>
  Object.entries(node)
    .filter(([key]) => !NODE_METADATA.test(key))
    .map(([, value]) => value);
export const parseCode = (text: string, file = "a.ts") =>
  parse(text, {
    plugins: file.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"],
    sourceType: "module",
  });
export function nodesIn(value: unknown) {
  const nodes: SyntaxNode[] = [];
  function visit(child: unknown) {
    if (Array.isArray(child)) {
      for (const item of child) {
        visit(item);
      }
    } else if (isNode(child)) {
      nodes.push(child);
      for (const key of Object.keys(child)) {
        if (!NODE_METADATA.test(key)) {
          visit(child[key]);
        }
      }
    }
  }
  visit(value);
  return nodes;
}
export const nodesOf = (text: string, file = "a.ts") =>
  nodesIn(parseCode(text, file));

export const readCode = (path: string) =>
  readFileSync(join(LIFE_CODE_DIR, path), "utf8");
export const nameOf = (node: unknown): string | undefined => {
  if (!isNode(node)) {
    return undefined;
  }
  if (node.type === "Identifier") {
    return strAt(node, "name");
  }
  if (node.type === "StringLiteral") {
    return strAt(node, "value");
  }
  return undefined;
};
export const textOf = (node: SyntaxNode): string | undefined => {
  if (node.type === "StringLiteral") {
    return strAt(node, "value");
  }
  if (node.type === "TemplateLiteral") {
    return arrayAt(node, "quasis").map(quasiTextOf).join("");
  }
  return undefined;
};

/** Every module a file names: `import` and `export … from`, `import()`, `require()`, `import x = require()` and the types `import("…")`. */
export const importsOf = (nodes: SyntaxNode[]) =>
  nodes.flatMap((node) => {
    const source = nameOf(node.source);
    if (source !== undefined && source !== "") {
      return [source];
    }
    if (
      node.type === "CallExpression" &&
      (nodeAt(node, "callee")?.type === "Import" ||
        nameOf(node.callee) === "require")
    ) {
      const [argument] = nodesAt(node, "arguments");
      const spec = argument && textOf(argument);
      return spec !== undefined && spec !== "" ? [spec] : [];
    }
    const typed =
      node.type === "TSImportType"
        ? node.argument
        : node.type === "TSExternalModuleReference" && node.expression;
    const spec = isNode(typed) ? textOf(typed) : undefined;
    return spec === undefined ? [] : [spec];
  });
export const targetOf = (file: string, spec: string) => {
  let path = spec;
  if (spec.startsWith(".")) {
    path = normalize(join(dirname(file), spec));
  } else if (spec.startsWith("@life/server/src/")) {
    path = spec.replace("@life/server/src/", "apps/server/src/");
  }
  return path.replace(SOURCE_EXTENSION, "");
};

/** The nodes in one of a node's lists (`specifiers`, `arguments`), none when it has none. */
export const nodesAt = (node: SyntaxNode, key: string): SyntaxNode[] => {
  const list = node[key];
  return Array.isArray(list) ? list.filter(isNode) : [];
};

/** One import or re-export: the names it takes, or `undefined` when it holds the whole module (`* as`, `import()`, `require()`). */
const namesTakenBy = (node: SyntaxNode): string[] | undefined => {
  if (
    node.type !== "ImportDeclaration" &&
    node.type !== "ExportNamedDeclaration"
  ) {
    return undefined;
  }
  const names: string[] = [];
  for (const { imported, local, type } of nodesAt(node, "specifiers")) {
    const name = nameOf(type === "ImportSpecifier" ? imported : local);
    if (
      name === undefined ||
      !(type === "ImportSpecifier" || type === "ExportSpecifier")
    ) {
      return undefined;
    }
    names.push(name);
  }
  return names;
};

/**
 * Whether `file` can use any of `names` of a module whose path ends in `module`: named, aliased or re-exported, or by
 * holding the whole module, in every form `importsOf` sees. An `import type` can call nothing.
 */
export const takesFrom = (
  file: string,
  text: string,
  module: string,
  names: readonly string[]
) =>
  text.includes(module.split("/").at(-1) ?? module) &&
  nodesOf(text, file).some((node) => {
    if (
      node.importKind === "type" ||
      node.exportKind === "type" ||
      node.type === "TSImportType" ||
      !importsOf([node]).some((spec) =>
        targetOf(file, spec).endsWith(`/${module}`)
      )
    ) {
      return false;
    }
    const taken = namesTakenBy(node);
    return taken === undefined || taken.some((name) => names.includes(name));
  });

// Preserve quoted URLs and comment-like strings; Swift block comments can nest.
const SWIFT_TOKEN = /(#*)("""|")|\/\*|\/\/[^\n]*/g;
function blockCommentEnd(text: string, start: number) {
  let depth = 1;
  let end = start + 2;
  while (depth > 0 && end < text.length) {
    if (text.startsWith("/*", end)) {
      depth += 1;
      end += 2;
    } else if (text.startsWith("*/", end)) {
      depth -= 1;
      end += 2;
    } else {
      end += 1;
    }
  }
  return end;
}
function quotedEnd(text: string, start: number, quote: string, raw: boolean) {
  let end = start;
  while (end < text.length) {
    if (text.startsWith(quote, end)) {
      return end + quote.length;
    }
    if (text[end] === "\\" && !raw) {
      end += 1;
    }
    end += 1;
  }
  return end;
}
export function swiftCodeOf(text: string) {
  let out = "";
  let end = 0;
  for (const match of text.matchAll(SWIFT_TOKEN)) {
    const start = match.index;
    if (start < end) {
      continue;
    }
    out += text.slice(end, start);
    if (match[0] === "/*") {
      end = blockCommentEnd(text, start);
      out += text.slice(start, end).replace(COMMENT_CHARS, " ");
    } else if (match[0].startsWith("//")) {
      end = start + match[0].length;
      out += " ".repeat(match[0].length);
    } else {
      end = quotedEnd(
        text,
        start + match[0].length,
        `${match[2]}${match[1]}`,
        Boolean(match[1])
      );
      out += text.slice(start, end);
    }
  }
  return out + text.slice(end);
}

/**
 * His instructions' files in `memory/matters/`. They came from `ledger/`, so a gate that still skips `matters/`
 * (#2881) counts them as before: what they were held to never lapsed.
 */
export const isInstructionsFile = (file: string) =>
  /memory\/matters\/(?:apply-instruction|convert-instructions-v2|instructions|rule-matches)\.ts$/u.test(
    file
  );

// Nightly learning still needs writer separation and rerun proof inside observer/.
export const isLearningFile = (file: string) =>
  /memory\/observer\/(?:change-learned-skill|learn-skills-writer|learned-skills-feedback)\.ts$/u.test(
    file
  );
