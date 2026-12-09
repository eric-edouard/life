import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "@babel/parser";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

// Instructions to a model or an agent live in `prompts/`, read through `promptText` or `briefText`, never as prose in
// code (his yes of 6 Dec 2026). A long string that talks to its reader ("you", "your") is one. Strings are read from
// the parsed source (`@babel/parser`), never by pattern: a backtick in a comment or a template inside a template once
// hid prose from a regex. `apps/claude-plugin` is self-contained and cannot read `prompts/`, and `apps/voice` is its
// own app: prose found there stays pinned below until it has a prompt home of its own, so this guard never blocks a
// text with nowhere to go.

const YOU = /\b(you|your)\b/i;
const WORDS = / /g;
const LONG = 300;
const SCANNED = ["apps/server/src", "apps/voice", "apps/claude-plugin"];
const SOURCE = [".ts", ".tsx"];
/** A node's keys that hold no code: its place and its comments. */
const NOT_CODE = new Set([
  "comments",
  "end",
  "extra",
  "innerComments",
  "leadingComments",
  "loc",
  "start",
  "trailingComments",
]);

/**
 * The files that still hold such prose and exactly how many, so none grows back: a file that loses some lowers its
 * count here. Tool descriptions (the door's door-mcp and *-tools, the connector's mcp* and tools/, events,
 * card-request, needs) stay short (each tool's whole answer is its `ask/` page); the owner rule itself is the one rule
 * `promptText` puts first; the voice server's call is `apps/voice`'s own.
 */
const STILL_IN_CODE: Record<string, number> = {
  "apps/server/src/desk/door/main-session-tools.ts": 2,
  "apps/server/src/desk/door/outside-work-tools.ts": 2,
  "apps/server/src/desk/door/work-tools.ts": 1,
  "apps/server/src/desk/main-session/main-session-prompt.ts": 2,
  "apps/server/src/events/events.ts": 2,
  "apps/server/src/host/http/mcp.ts": 1,
  "apps/server/src/host/http/tools/decision-tools.ts": 2,
  "apps/server/src/host/http/tools/event-tools.ts": 2,
  "apps/server/src/host/http/tools/life-status-tools.ts": 1,
  "apps/server/src/host/http/tools/matter-tools.ts": 2,
  "apps/server/src/host/http/tools/memory-read-tools.ts": 1,
  "apps/server/src/host/http/tools/setting-tools.ts": 2,
  "apps/server/src/memory/decisions/decision-request.ts": 6,
  "apps/server/src/memory/needs.ts": 4,
  "apps/server/src/models/prompt-parts.ts": 1,
  "apps/voice/apps/server/src/voices-call.ts": 1,
};

interface Node {
  type: string;
  [key: string]: unknown;
}
const isNode = (x: unknown): x is Node =>
  typeof x === "object" && x !== null && typeof (x as Node).type === "string";

/** A string's text, or none when `n` is not a string: a literal, or a template's fixed parts joined. */
function textOf(n: Node) {
  if (n.type === "StringLiteral") {
    return n.value as string;
  }
  if (n.type === "TemplateLiteral") {
    return (n.quasis as { value: { cooked?: string; raw: string } }[])
      .map((q) => q.value.cooked ?? q.value.raw)
      .join("");
  }
}

/** The operands of a `+` chain, left to right. */
const operandsOf = (n: Node): Node[] =>
  n.type === "BinaryExpression" && n.operator === "+"
    ? [...operandsOf(n.left as Node), ...operandsOf(n.right as Node)]
    : [n];

/** The fixed text of a `+` chain's strings, joined; none when it holds no string. */
function chainTextOf(operands: Node[]) {
  const texts = operands.map(textOf).filter((t) => t !== undefined);
  return texts.length > 0 ? texts.join("") : undefined;
}

/** The parts of `operands` that are code, not text, read on their own: a template's expressions, a non-string. */
function codeIn(operands: Node[], out: string[]) {
  for (const n of operands) {
    if (n.type === "TemplateLiteral") {
      textsIn(n.expressions, out);
    } else if (textOf(n) === undefined) {
      textsIn(n, out);
    }
  }
}

/** The elements of `[...].join(sep)` as `+` chains and its separator, or none when `n` is no such call. */
function joinedOf(n: Node) {
  const callee = n.callee as Node | undefined;
  if (
    n.type !== "CallExpression" ||
    callee?.type !== "MemberExpression" ||
    callee.computed ||
    (callee.property as Node).name !== "join" ||
    (callee.object as Node).type !== "ArrayExpression"
  ) {
    return;
  }
  const [arg] = n.arguments as Node[];
  return {
    elements: ((callee.object as Node).elements as (Node | null)[]).flatMap(
      (e) => (e ? [operandsOf(e)] : [])
    ),
    separator: arg ? (textOf(arg) ?? " ") : ",",
  };
}

/**
 * Every string in `node`, a `+` chain of strings as one and a `[...].join(sep)` of strings as one, a template's own
 * expressions read on their own.
 */
function textsIn(node: unknown, out: string[] = []) {
  if (Array.isArray(node)) {
    for (const n of node) {
      textsIn(n, out);
    }
    return out;
  }
  if (!isNode(node)) {
    return out;
  }
  const joined = joinedOf(node);
  const joinedTexts = joined?.elements.map(chainTextOf);
  if (joined && joinedTexts?.some((t) => t !== undefined)) {
    out.push(joinedTexts.filter((t) => t !== undefined).join(joined.separator));
    for (const operands of joined.elements) {
      codeIn(operands, out);
    }
    textsIn((node.callee as Node).property, out);
    textsIn(node.arguments, out);
    return out;
  }
  const operands = operandsOf(node);
  const text = chainTextOf(operands);
  if (text !== undefined) {
    out.push(text);
    codeIn(operands, out);
    return out;
  }
  for (const [key, value] of Object.entries(node)) {
    if (!NOT_CODE.has(key)) {
      textsIn(value, out);
    }
  }
  return out;
}

/** How many long strings talking to their reader `source` holds (`file` names its syntax: `.tsx` reads JSX). */
function proseIn(source: string, file = "a.ts") {
  if (!YOU.test(source)) {
    return 0;
  }
  const ast = parse(source, {
    errorRecovery: true,
    plugins: file.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"],
    sourceType: "module",
  });
  return textsIn(ast.program).filter(
    (t) => t.length >= LONG && YOU.test(t) && (t.match(WORDS)?.length ?? 0) > 40
  ).length;
}

const LINE = `You read this line and you follow it to the letter, as you would any line written for you alone. ${"word ".repeat(50)}`;

test("prompts-guard-mispair: a backtick in a comment, a template inside a template, a + chain: each string read whole", () => {
  expect(proseIn(`// a stray \` backtick\nconst a = "${LINE}";`)).toBe(1);
  expect(proseIn(`const b = \`\${\`inner\`} ${LINE}\`;`)).toBe(1);
  expect(
    proseIn(`const c = "${LINE.slice(0, 150)}" + name + "${LINE.slice(150)}";`)
  ).toBe(1);
  expect(
    proseIn(
      `const g = ["${LINE.slice(0, 150)}", name, "${LINE.slice(150)}"].join("\\n");`
    )
  ).toBe(1);
  expect(proseIn(`/* "${LINE}" */ const d = 1;`)).toBe(0);
  expect(proseIn(`const e = <p title="${LINE}">x</p>;`, "e.tsx")).toBe(1);
  expect(proseIn(`const f = "${"short ".repeat(80)}";`)).toBe(0);
});

test("no new instructions to a model or an agent are written in code: they live in prompts/", () => {
  const found = Object.fromEntries(
    repoFiles(LIFE_CODE_DIR, SCANNED, SOURCE).flatMap((file) => {
      if (file.endsWith(".test.ts") || file.includes("/node_modules/")) {
        return [];
      }
      const n = proseIn(readFileSync(join(LIFE_CODE_DIR, file), "utf8"), file);
      return n > 0 ? [[file, n]] : [];
    })
  );
  expect(found).toEqual(STILL_IN_CODE);
});
