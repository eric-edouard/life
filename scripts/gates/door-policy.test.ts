import { describe, expect, it, test } from "bun:test";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import type { SyntaxNode as Node } from "./gate-source.test";
import {
  isNode,
  nodesOf,
  readCode,
  TEST_FILE,
  textOf,
} from "./gate-source.test";

// The connector's and the door's policy is declared, never read back from names or words: a tool's turn rules live
// on its definition (`TurnRules`), a caller's powers on its `WriteCaller`, a refusal's kind on its `Refused`
// (`core/refused.ts`). Read from the parsed source (`@babel/parser`), so a comment never trips it.

const POLICY = ["apps/server/src/desk/door", "apps/server/src/host/http/tools"];
const BOUNDARY = ["apps/server/src/desk/door", "apps/server/src/host/http"];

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

/** A refusal with no kind: `throw new Error(…)` or a returned `{ error }`; a tool throws a `Refused` instead. */
const untypedRefusalOf = (n: Node): string[] => {
  const arg = isNode(n.argument) ? n.argument : undefined;
  if (
    n.type === "ThrowStatement" &&
    arg?.type === "NewExpression" &&
    isNode(arg.callee) &&
    nameRead(arg.callee) === "Error"
  ) {
    return ["throw new Error"];
  }
  const props = Array.isArray(arg?.properties) ? arg.properties : [];
  return n.type === "ReturnStatement" &&
    arg?.type === "ObjectExpression" &&
    props.some((p) => isNode(p) && isNode(p.key) && nameRead(p.key) === "error")
    ? ["{ error } returned"]
    : [];
};

const CONSTANT = /^[A-Z][A-Z0-9_]+$/u;

/** The constants `code` throws as a refusal's words (`throw new Refused(kind, TYPED_ONLY_REFUSAL)`). */
const refusalConstantsOf = (code: string): string[] =>
  nodesOf(code).flatMap((n) => {
    const arg = isNode(n.argument) ? n.argument : undefined;
    const args = Array.isArray(arg?.arguments) ? arg.arguments : [];
    return n.type === "ThrowStatement" && arg?.type === "NewExpression"
      ? args.flatMap((a) =>
          isNode(a) && a.type === "Identifier" && CONSTANT.test(String(a.name))
            ? [String(a.name)]
            : []
        )
      : [];
  });

/** Each refusal constant thrown from two files or more (`file → code`): one flow throws it, once. */
const refusalsThrownTwiceOf = (codes: Record<string, string>): string[] => {
  const files = new Map<string, Set<string>>();
  for (const [file, code] of Object.entries(codes)) {
    for (const name of refusalConstantsOf(code)) {
      files.set(name, (files.get(name) ?? new Set()).add(file));
    }
  }
  return [...files].filter(([, f]) => f.size > 1).map(([name]) => name);
};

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
      ...(policy
        ? [...nameComparedOf(n), ...surfaceReadOf(n), ...untypedRefusalOf(n)]
        : []),
      ...(isErasingCast(n) ? ["as unknown as"] : []),
      ...(text !== undefined && REFUSAL.test(text)
        ? ["refusal words by hand"]
        : []),
    ];
  });
}

test("the door and the connector declare their policy: no tool name compared, no surface read, no erasing cast, no refusal by hand or untyped", () => {
  const found: Record<string, string[]> = {};
  for (const file of repoFiles(LIFE_CODE_DIR, BOUNDARY, [".ts"])) {
    if (TEST_FILE.test(file)) {
      continue;
    }
    const breaches = breachesOf(
      readCode(file),
      POLICY.some((d) => file.startsWith(`${d}/`))
    );
    if (breaches.length > 0) {
      found[file] = breaches;
    }
  }
  expect(found).toEqual({});
});

describe("refusal constants", () => {
  it("one-refusal-flow: a refusal constant is thrown from one file", () => {
    const codes = Object.fromEntries(
      repoFiles(LIFE_CODE_DIR, POLICY, [".ts"])
        .filter((f) => !TEST_FILE.test(f))
        .map((f) => [f, readCode(f)])
    );
    expect(refusalsThrownTwiceOf(codes)).toStrictEqual([]);
    // Rejecting fixture: the typed-only refusal thrown by both surfaces, as before `askCardOf`.
    const thrown = 'throw new Refused("not_asked", TYPED_ONLY_REFUSAL);';
    expect(
      refusalsThrownTwiceOf({
        "desk/door/door-caller.ts": thrown,
        "host/http/tools/request-decision.ts": thrown,
      })
    ).toStrictEqual(["TYPED_ONLY_REFUSAL"]);
  });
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
    'function f() { throw new Error("no"); }',
    'function g() { return { error: "no" }; }',
  ].join("\n");
  expect(breachesOf(fixture, true)).toEqual([
    "tool name compared: read_packet",
    "tool name compared: set_wait",
    "a caller's surface read",
    "a server's mode read",
    "as unknown as",
    "throw new Error",
    "refusal words by hand",
    "throw new Error",
    "refusal words by hand",
    "throw new Error",
    "{ error } returned",
  ]);
});
