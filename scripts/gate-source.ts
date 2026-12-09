import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { parse } from "@babel/parser";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

const NODE_METADATA =
  /^(?:comments|innerComments|leadingComments|trailingComments|loc|extra)$/;
const SOURCE_EXTENSION = /\.(?:tsx?|jsx?)$/;
const COMMENT_CHARS = /[^\n]/g;

// Shared syntax reads for the architecture gates; no module scanned here is executed.
export interface SyntaxNode {
  type: string;
  [key: string]: unknown;
}
const isNode = (value: unknown): value is SyntaxNode =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as SyntaxNode).type === "string";

export function nodesOf(text: string) {
  const nodes: SyntaxNode[] = [];
  function visit(value: unknown) {
    if (Array.isArray(value)) {
      for (const child of value) {
        visit(child);
      }
    } else if (isNode(value)) {
      nodes.push(value);
      for (const [key, child] of Object.entries(value)) {
        if (!NODE_METADATA.test(key)) {
          visit(child);
        }
      }
    }
  }
  visit(parse(text, { plugins: ["typescript", "jsx"], sourceType: "module" }));
  return nodes;
}

export const readCode = (path: string) =>
  readFileSync(join(LIFE_CODE_DIR, path), "utf8");
export const nameOf = (node: unknown): string | undefined => {
  if (!isNode(node)) {
    return;
  }
  if (node.type === "Identifier") {
    return node.name as string;
  }
  if (node.type === "StringLiteral") {
    return node.value as string;
  }
};
export const textOf = (node: SyntaxNode): string | undefined => {
  if (node.type === "StringLiteral") {
    return node.value as string;
  }
  if (node.type === "TemplateLiteral") {
    return (node.quasis as { value: { cooked: string | null; raw: string } }[])
      .map((part) => part.value.cooked ?? part.value.raw)
      .join("");
  }
};

export const importsOf = (text: string) =>
  nodesOf(text).flatMap((node) => {
    const source = nameOf(node.source);
    if (source) {
      return [source];
    }
    if (
      node.type === "CallExpression" &&
      ((node.callee as SyntaxNode).type === "Import" ||
        nameOf(node.callee) === "require")
    ) {
      const spec = nameOf((node.arguments as SyntaxNode[])[0]);
      return spec ? [spec] : [];
    }
    return [];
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
