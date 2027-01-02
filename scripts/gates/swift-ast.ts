import { readFileSync } from "node:fs";

import { z } from "zod";

import type { GateFinding } from "./findings-baseline";
import { checkFindingBaseline, runFindingGate } from "./findings-baseline";
import { swiftCommand } from "./swift-baseline";

type Truth = boolean | null;
const and = (a: Truth, b: Truth): Truth => {
  if (a === false || b === false) {
    return false;
  }
  return a === true && b === true ? true : null;
};
const or = (a: Truth, b: Truth): Truth => {
  if (a === true || b === true) {
    return true;
  }
  return a === false && b === false ? false : null;
};
const WHITESPACE = /\s+/;
const not = (a: Truth): Truth => (a === null ? null : !a);

// Prove a branch cannot run without DEBUG; unknown platform/compiler predicates stay unknown.
function withoutDebug(expression: string): Truth {
  const tokens =
    expression
      .replaceAll(/\b\w+\([^()]*\)/g, "unknown")
      .match(/&&|\|\||!|\(|\)|\w+|\S/g) ?? [];
  let at = 0;
  const atom = (): Truth => {
    const token = tokens[at];
    at += 1;
    if (token === "!") {
      return not(atom());
    }
    if (token === "(") {
      const value = disjunction();
      const closing = tokens[at];
      at += 1;
      return closing === ")" ? value : null;
    }
    if (token === "DEBUG" || token === "false") {
      return false;
    }
    return token === "true" ? true : null;
  };
  const conjunction = (): Truth => {
    let value = atom();
    while (tokens[at] === "&&") {
      at += 1;
      value = and(value, atom());
    }
    return value;
  };
  const disjunction = (): Truth => {
    let value = conjunction();
    while (tokens[at] === "||") {
      at += 1;
      value = or(value, conjunction());
    }
    return value;
  };
  const value = disjunction();
  return at === tokens.length ? value : null;
}

export function isPreviewDebugOnly(
  directives: { line: number; text: string }[],
  line: number
) {
  const stack: { parent: Truth; taken: Truth }[] = [];
  let active: Truth = true;
  for (const directive of directives) {
    if (directive.line >= line) {
      break;
    }
    const [keyword = "", ...rest] = directive.text.trim().split(WHITESPACE);
    const condition = withoutDebug(rest.join(" "));
    switch (keyword) {
      case "#if":
        stack.push({ parent: active, taken: condition });
        active = and(active, condition);
        break;
      case "#elseif":
      case "#else": {
        const frame = stack.at(-1);
        if (!frame) {
          return false;
        }
        const branch = keyword === "#else" ? true : condition;
        active = and(frame.parent, and(not(frame.taken), branch));
        frame.taken = or(frame.taken, branch);
        break;
      }
      case "#endif": {
        const frame = stack.pop();
        if (!frame) {
          return false;
        }
        active = frame.parent;
        break;
      }
      default:
        break;
    }
  }
  return active === false;
}

interface AstMatch {
  file: string;
  lines: string;
  message: string;
  range: { start: { line: number } };
  ruleId: string;
  text: string;
}

const AstMatchSchema = z.object({
  file: z.string(),
  lines: z.string(),
  message: z.string(),
  range: z.object({ start: z.object({ line: z.number() }) }),
  ruleId: z.string(),
  text: z.string(),
});

export function readSwiftAstFindings(): GateFinding[] {
  if (!swiftCommand(["ast-grep", "--version"]).includes("0.51.3")) {
    throw new Error("ast-grep 0.51.3 required");
  }
  const rows: AstMatch[] = AstMatchSchema.array().parse(
    JSON.parse(
      swiftCommand(
        ["ast-grep", "scan", "--json=compact", "apps/ios", "apps/mac"],
        [0, 1]
      )
    )
  );
  const directives = new Map<string, { line: number; text: string }[]>();
  for (const row of rows.filter(
    (item) => item.ruleId === "swift-conditional-directive"
  )) {
    const list = directives.get(row.file) ?? [];
    list.push({ line: row.range.start.line + 1, text: row.text });
    directives.set(row.file, list);
  }
  for (const list of directives.values()) {
    list.sort((a, b) => a.line - b.line);
  }
  return rows
    .filter(
      (row) =>
        row.ruleId !== "swift-conditional-directive" &&
        !(
          row.ruleId === "swift-preview-inside-debug" &&
          isPreviewDebugOnly(
            directives.get(row.file) ?? [],
            row.range.start.line + 1
          )
        )
    )
    .map((row) => ({
      key:
        row.ruleId === "swift-unchecked-sendable"
          ? `${row.ruleId}:${row.file}:${readFileSync(row.file, "utf8").split("\n")[row.range.start.line]?.trim()}`
          : row.ruleId,
      line: row.range.start.line + 1,
      message: row.message,
      path: row.file,
    }));
}
if (import.meta.main) {
  runFindingGate(() =>
    checkFindingBaseline(
      "scripts/gates/swift-ast-baseline.json",
      readSwiftAstFindings()
    )
  );
}
