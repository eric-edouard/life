import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoFiles } from "@life/server/src/core/git";
import { sha256Hex } from "@life/server/src/core/hash";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { APIFY_RUN_MAX_USD } from "@life/server/src/memory/asks/needs";
import { briefText, readOwnerName } from "@life/server/src/models/prompt-parts";
import { STAGES } from "../evals/prompt-versions";
import type { SyntaxNode as Node } from "./gate-source.test";
import {
  codeChildrenOf,
  isNode,
  nameOf,
  nodesIn,
  parseCode,
  textOf,
} from "./gate-source.test";

// Instructions to a model or an agent live in `prompts/`, read through `promptText` or `briefText`, never as prose in
// code (his yes of 6 Dec 2026). A long string that talks to its reader ("you", "your") is one. Strings are read from
// the parsed source (`@babel/parser`), never by pattern: a backtick in a comment or a template inside a template once
// hid prose from a regex. `apps/claude-plugin` is self-contained and cannot read `prompts/`, and `apps/voice-server` is its
// own app: prose found there stays pinned below until it has a prompt home of its own, so this guard never blocks a
// text with nowhere to go.

const YOU = /\b(you|your)\b/i;
const WORDS = / /g;
const LONG = 300;
const SCANNED = [
  "apps/server/src",
  "apps/voice-server",
  "packages/voice-db",
  "scripts/voice",
  "apps/claude-plugin",
];
const SOURCE = [".ts", ".tsx"];

/**
 * Tool descriptions: the files that define a tool (the connector's `host/http/tools/`, the agent tool server's `agent-service/registered-agent-tools/`,
 * `mcp-tool.ts`) may hold long prose that talks to its reader, exactly this many each, so none grows back. They stay
 * short (each tool's whole answer is its `ask/` page).
 */
const TOOL_DESCRIPTIONS_IN_CODE: Record<string, number> = {
  "apps/server/src/agent-service/registered-agent-tools/main-session-tools.ts": 2,
  "apps/server/src/agent-service/registered-agent-tools/outside-work-tools.ts": 2,
  "apps/server/src/agent-service/registered-agent-tools/work-tools.ts": 1,
  "apps/server/src/host/http/tools/owner-request-tools.ts": 2,
  "apps/server/src/host/http/tools/event-tools.ts": 2,
  "apps/server/src/host/http/tools/life-status-tools.ts": 1,
  "apps/server/src/host/http/tools/matter-tools.ts": 2,
  "apps/server/src/host/http/tools/memory-read-tools.ts": 1,
  "apps/server/src/host/http/tools/setting-tools.ts": 2,
};
const IS_TOOL_FILE =
  /^apps\/server\/src\/(?:host\/http\/tools\/|agent-service\/registered-agent-tools\/|host\/http\/mcp-tool\.ts$)/;

/**
 * Instructions to a model, anywhere else: none may be added, and these remain, each a long string a tool's schema or a
 * helper holds outside a tool-definition file (the connector's `mcp.ts`, the events', the needs'); a file that loses
 * some lowers its count here. The voice server's call is `apps/voice-server`'s own, and `apps/claude-plugin` cannot read
 * `prompts/`.
 */
const INSTRUCTIONS_IN_CODE: Record<string, number> = {
  "apps/voice-server/src/intelligence/voices-call.ts": 1,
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

const SYSTEM_SLOT = /^(?:system|systemPrompt|SYSTEM_PROMPT)$/;
const INSTRUCTION_SLOT =
  /^(?:system|systemPrompt|SYSTEM_PROMPT|instructions?|INSTRUCTIONS?|brief|BRIEF)$/;
const hasLongProse = (text: string) =>
  text.length >= LONG &&
  YOU.test(text) &&
  (text.match(WORDS)?.length ?? 0) > 40;
/** Named instruction inputs catch short and third-person instructions as well as long prose. */
function proseIn(source: string, file = "a.ts") {
  const ast = parseCode(source, file);
  const long = textsIn(ast.program).filter(hasLongProse).length;
  const short = nodesIn(ast.program).flatMap((node) => {
    let key: string | undefined;
    if (node.type === "VariableDeclarator") {
      key = nameOf(node.id);
    }
    if (
      node.type === "ObjectProperty" &&
      SYSTEM_SLOT.test(nameOf(node.key) ?? "")
    ) {
      key = nameOf(node.key);
    }
    if (!(key && INSTRUCTION_SLOT.test(key))) {
      return [];
    }
    const value = node.type === "VariableDeclarator" ? node.init : node.value;
    if (!isNode(value)) {
      return [];
    }
    const text = chainTextOf(operandsOf(value));
    return text && !hasLongProse(text) && text.trim().includes(" ")
      ? [text]
      : [];
  });
  return long + short.length;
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

const proseFound = Object.entries(
  Object.fromEntries(
    repoFiles(LIFE_CODE_DIR, SCANNED, SOURCE).flatMap((file) => {
      if (
        file.endsWith(".test.ts") ||
        file.includes("/node_modules/") ||
        file.includes("/test-data/") ||
        file.includes("/test-support/")
      ) {
        return [];
      }
      const n = proseIn(readFileSync(join(LIFE_CODE_DIR, file), "utf8"), file);
      return n > 0 ? [[file, n]] : [];
    })
  )
);

test("tool descriptions are written only in the files that define a tool", () => {
  expect(
    Object.fromEntries(proseFound.filter(([file]) => IS_TOOL_FILE.test(file)))
  ).toEqual(TOOL_DESCRIPTIONS_IN_CODE);
});

test("no new instructions to a model or an agent are written in code: they live in prompts/", () => {
  expect(
    Object.fromEntries(proseFound.filter(([file]) => !IS_TOOL_FILE.test(file)))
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
const renderedOf = (name: string, maxUsd = String(APIFY_RUN_MAX_USD)) => {
  const old = STAGES[name.replace(VERSION_ONE, "")]?.previousText;
  if (old === undefined) {
    throw new Error(`no literal moved text: ${name}`);
  }
  return old.trimEnd().replaceAll("{{apifyRunMaxUsd}}", maxUsd);
};
const VERSION_ONE = /\.v1$/;
const OWNER_PRONOUN = /\b(he|him|his)\b/gi;
const REFLEXIVE = / himself\b/gi;
const approvedOwnerText = (text: string) =>
  text
    .replace(OWNER_PRONOUN, (match) =>
      match.toLowerCase() === "his" ? "{{owner}}'s" : "{{owner}}"
    )
    .replaceAll("the owner", "{{owner}}")
    .replace(REFLEXIVE, "");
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

test("Q4 changes only approved owner references, retaining the frozen moved-text baseline", () => {
  for (const [stage, fixture] of Object.entries(STAGES)) {
    if (fixture.previousText === undefined) {
      continue;
    }
    const old = fixture.previousText;
    expect(fixture.frozen[`${stage}.v1.md`]).toBe(sha256Hex(old));
    const v2 = approvedOwnerText(old);
    const frozen = fixture.frozen[`${stage}.v2.md`];
    const current =
      stage === "ask-pages" ? "ask-pages.v4" : `${stage}.v${frozen ? 3 : 2}`;
    const next = readFileSync(
      join(LIFE_CODE_DIR, "prompts", `${current}.md`),
      "utf8"
    );
    expect(sha256Hex(v2)).toBe(frozen ?? sha256Hex(next));
    const expected = frozen
      ? v2
          .replaceAll("read_chats", "read_chat_history")
          .replaceAll("set_wait", "set_assignment_wake_conditions")
          .replaceAll("read_new_events", "read_events_since_cursor")
          .replaceAll("request_decision", "submit_request_for_owner")
          .replace("A tool's whole answer:", "Full help:")
          .replace("What runs:", "Running:")
          .replace("Mark as done", "Mark step done")
      : v2;
    expect([stage, next]).toEqual([stage, expected]);
    const rendered = briefText(current, [], {
      answerIcons: "yes",
      apifyRunMaxUsd: String(APIFY_RUN_MAX_USD),
      changes: "changes",
      doneSeenBy: "tap",
      lifeActIcons: "send",
      needKinds: "needs",
      owner: "Avery",
      recipientRule: "recipient",
      selfCheck: "check",
    });
    expect(rendered).not.toContain("{{owner}}");
  }
  expect(approvedOwnerText("He sends his words to him himself.")).toBe(
    "{{owner}} sends {{owner}}'s words to {{owner}}."
  );
  expect(approvedOwnerText("He sends his words.")).not.toBe(
    "{{owner}} deletes words."
  );
  expect(readOwnerName()).toBeTruthy();
});

test("short and third-person inline instruction inputs are rejected without treating prompt names or UI titles as prompts", () => {
  expect(proseIn('const system = "Return only JSON.";')).toBe(1);
  expect(
    proseIn('const request = {system: "Life must cite every fact."};')
  ).toBe(1);
  expect(
    proseIn('const systemPrompt = "Never send " + name + " without consent.";')
  ).toBe(1);
  expect(
    proseIn(
      'const prompt = "memory-episodes.v11"; const title = "A normal title";'
    )
  ).toBe(0);
});
