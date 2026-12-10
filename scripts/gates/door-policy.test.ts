import { expect, test } from "bun:test";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import type { SyntaxNode as Node } from "./gate-source.test";
import { nodesOf, readCode, TEST_FILE, textOf } from "./gate-source.test";

// The connector's and the door's policy is declared, never read back from names or words: a tool's turn rules live
// on its definition (`TurnRules`), a caller's powers on its `WriteCaller`, a refusal's kind on its `Refused`
// (`core/refused.ts`). Read from the parsed source (`@babel/parser`), so a comment never trips it.

const POLICY = ["apps/server/src/desk/door", "apps/server/src/host/http/tools"];
const BOUNDARY = ["apps/server/src/desk/door", "apps/server/src/host/http"];

/**
 * Refusal words still written by hand, and exactly how many, so none grows back: `open-matter.ts` is the matters
 * thread's (its rebuild converts them).
 */
const UNTYPED_REFUSALS: Record<string, number> = {
  "apps/server/src/desk/door/open-matter.ts": 4,
};

const TOOL_NAME = /^[a-z]+(?:_[a-z]+)+$/;
const REFUSAL = /^Not (?:done|asked): /;

/** The property a member read names, or the identifier itself. */
const nameRead = (n: Node | undefined) => {
  if (n?.type === "Identifier") {
    return n.name as string;
  }
  if (n?.type === "MemberExpression" && !n.computed) {
    return (n.property as Node).name as string;
  }
};

/** A tool's name compared by hand (`name === "finish"`): its policy is declared, never read off its name. */
function nameComparedOf(n: Node) {
  if (
    n.type !== "BinaryExpression" ||
    !["===", "!=="].includes(n.operator as string)
  ) {
    return [];
  }
  const [a, b] = [n.left as Node, n.right as Node];
  const literal = [a, b].find(
    (x) => x.type === "StringLiteral" && TOOL_NAME.test(x.value as string)
  );
  const other = literal === a ? b : a;
  return literal && nameRead(other) === "name"
    ? [`tool name compared: ${literal.value}`]
    : [];
}

/** A caller's surface or a server's mode read in a run: a caller declares capabilities instead. */
function surfaceReadOf(n: Node) {
  if (n.type !== "MemberExpression" || n.computed) {
    return [];
  }
  const prop = (n.property as Node).name;
  if (prop === "surface") {
    return ["a caller's surface read"];
  }
  return prop === "mode" && nameRead(n.object as Node) === "server"
    ? ["a server's mode read"]
    : [];
}

/** `x as unknown as T`: a cast that erases a generic. */
const isErasingCast = (n: Node) =>
  n.type === "TSAsExpression" &&
  (n.expression as Node).type === "TSAsExpression" &&
  ((n.expression as Node).typeAnnotation as Node).type === "TSUnknownKeyword";

/** What `code` breaks of the door's and connector's policy (`policy`: a tool family's file) or of its boundary. */
export function breachesOf(code: string, policy: boolean) {
  return nodesOf(code).flatMap((n) => {
    const text = textOf(n);
    return [
      ...(policy ? [...nameComparedOf(n), ...surfaceReadOf(n)] : []),
      ...(isErasingCast(n) ? ["as unknown as"] : []),
      ...(text !== undefined && REFUSAL.test(text)
        ? ["refusal words by hand"]
        : []),
    ];
  });
}

test("the door and the connector declare their policy: no tool name compared, no surface read, no erasing cast, no refusal by hand", () => {
  const found: Record<string, string[]> = {};
  for (const file of repoFiles(LIFE_CODE_DIR, BOUNDARY, [".ts"])) {
    if (TEST_FILE.test(file)) {
      continue;
    }
    const breaches = breachesOf(
      readCode(file),
      POLICY.some((d) => file.startsWith(`${d}/`))
    );
    const allowed = UNTYPED_REFUSALS[file] ?? 0;
    const kept = breaches.filter((b) => b !== "refusal words by hand");
    const refusals = breaches.length - kept.length;
    if (refusals !== allowed) {
      kept.push(`refusal words by hand: ${refusals}, allowed ${allowed}`);
    }
    if (kept.length > 0) {
      found[file] = kept;
    }
  }
  expect(found).toEqual({});
});

test("the policy gate rejects each breach", () => {
  const fixture = [
    'if (def.name === "read_packet") {}',
    'if (name !== "set_wait") {}',
    'if (caller.surface === "door") {}',
    'if (caller.server.mode !== "reads") {}',
    "const w = def as unknown as Thing;",
    'throw new Error("Not done: no.");',
    "throw new Error(`Not asked: here.`);",
    'if (s.name === source || kind === "not_done") {}',
  ].join("\n");
  expect(breachesOf(fixture, true)).toEqual([
    "tool name compared: read_packet",
    "tool name compared: set_wait",
    "a caller's surface read",
    "a server's mode read",
    "as unknown as",
    "refusal words by hand",
    "refusal words by hand",
  ]);
});
