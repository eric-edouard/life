import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoFiles } from "@life/server/src/core/git";
import { sha256Hex } from "@life/server/src/core/hash";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { APIFY_RUN_MAX_USD } from "@life/server/src/memory/asks/needs";
import { briefText } from "@life/server/src/models/prompt-parts";
import {
  codeChildrenOf,
  isNode,
  type SyntaxNode as Node,
  parseCode,
  textOf,
} from "./gate-source.test";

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

/**
 * Tool descriptions: the files that define a tool (the connector's `host/http/tools/`, the door's `desk/door/`,
 * `mcp-tool.ts`) may hold long prose that talks to its reader, exactly this many each, so none grows back. They stay
 * short (each tool's whole answer is its `ask/` page).
 */
const TOOL_DESCRIPTIONS_IN_CODE: Record<string, number> = {
  "apps/server/src/desk/door/main-session-tools.ts": 2,
  "apps/server/src/desk/door/outside-work-tools.ts": 2,
  "apps/server/src/desk/door/work-tools.ts": 1,
  "apps/server/src/host/http/tools/decision-tools.ts": 2,
  "apps/server/src/host/http/tools/event-tools.ts": 2,
  "apps/server/src/host/http/tools/life-status-tools.ts": 1,
  "apps/server/src/host/http/tools/matter-tools.ts": 2,
  "apps/server/src/host/http/tools/memory-read-tools.ts": 1,
  "apps/server/src/host/http/tools/setting-tools.ts": 2,
};
const IS_TOOL_FILE =
  /^apps\/server\/src\/(?:host\/http\/tools\/|desk\/door\/|host\/http\/mcp-tool\.ts$)/;

/**
 * Instructions to a model, anywhere else: none may be added, and these remain, each a long string a tool's schema or a
 * helper holds outside a tool-definition file (the connector's `mcp.ts`, the events', the needs'); a file that loses
 * some lowers its count here. The voice server's call is `apps/voice`'s own, and `apps/claude-plugin` cannot read
 * `prompts/`.
 */
const INSTRUCTIONS_IN_CODE: Record<string, number> = {
  "apps/voice/apps/server/src/intelligence/voices-call.ts": 1,
};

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
  for (const value of codeChildrenOf(node)) {
    textsIn(value, out);
  }
  return out;
}

/** How many long strings talking to their reader `source` holds (`file` names its syntax: `.tsx` reads JSX). */
function proseIn(source: string, file = "a.ts") {
  if (!YOU.test(source)) {
    return 0;
  }
  const ast = parseCode(source, file);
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
  expect(
    proseIn(`const id = <T>(value: T) => value; const prose = "${LINE}";`)
  ).toBe(1);
});

const proseFound = () =>
  Object.entries(
    Object.fromEntries(
      repoFiles(LIFE_CODE_DIR, SCANNED, SOURCE).flatMap((file) => {
        if (file.endsWith(".test.ts") || file.includes("/node_modules/")) {
          return [];
        }
        const n = proseIn(
          readFileSync(join(LIFE_CODE_DIR, file), "utf8"),
          file
        );
        return n > 0 ? [[file, n]] : [];
      })
    )
  );

test("tool descriptions are written only in the files that define a tool", () => {
  expect(
    Object.fromEntries(proseFound().filter(([file]) => IS_TOOL_FILE.test(file)))
  ).toEqual(TOOL_DESCRIPTIONS_IN_CODE);
});

test("no new instructions to a model or an agent are written in code: they live in prompts/", () => {
  expect(
    Object.fromEntries(
      proseFound().filter(([file]) => !IS_TOOL_FILE.test(file))
    )
  ).toEqual(INSTRUCTIONS_IN_CODE);
});

// Seven instructions moved out of code on 10 Dec 2026 (W1-MOVE), each its rendered text's digest at 0d69a96ff: the move
// kept every byte, the apify page's cap filled from the same constant.
const MOVED_FROM_CODE: Record<string, string> = {
  "ask-access-page.v1": "39d4fcd449905a6c",
  "ask-account-page.v1": "eb84797558dea9c5",
  "ask-apify-page.v1": "59911f3a2b669a23",
  "ask-qr-page.v1": "56914c3d987219d2",
  "connector-instructions.v1": "0cb901c80af6fe08",
  "event-message.v1": "0e7d61a6d2d6aae9",
  "event-revision-asked.v1": "77e824307d0d4138",
};
const renderedOf = (name: string, maxUsd = String(APIFY_RUN_MAX_USD)) =>
  briefText(name, [], { apifyRunMaxUsd: maxUsd });
const digestOf = (text: string) => sha256Hex(text).slice(0, 16);

test("prompts moved out of code render byte for byte as the code said them", () => {
  // regression case: prompts-moved-byte-identical
  for (const [name, digest] of Object.entries(MOVED_FROM_CODE)) {
    expect([name, digestOf(renderedOf(name))]).toEqual([name, digest]);
  }
  expect(digestOf(`${renderedOf("ask-qr-page.v1")} `)).not.toBe(
    MOVED_FROM_CODE["ask-qr-page.v1"]
  );
  expect(digestOf(renderedOf("ask-apify-page.v1", "21"))).not.toBe(
    MOVED_FROM_CODE["ask-apify-page.v1"]
  );
});
