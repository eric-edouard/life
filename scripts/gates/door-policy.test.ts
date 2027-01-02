import { describe, expect, it, test } from "bun:test";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import type { SyntaxNode as Node } from "./gate-source.test";
import {
  isNode,
  nodeAt,
  nodesOf,
  readCode,
  strAt,
  TEST_FILE,
  textOf,
} from "./gate-source.test";

// The connector's and the agent tool server's policy is declared, never read back from names or words: a tool's turn rules live
// on its definition (`TurnRules`), a caller's powers on its `WriteCaller`, a refusal's kind on its `Refused`
// (`core/refused.ts`). Read from the parsed source (`@babel/parser`), so a comment never trips it.

const POLICY = [
  "apps/server/src/agent-service/registered-agent-tools",
  "apps/server/src/host/http/tools",
];
const BOUNDARY = [
  "apps/server/src/agent-service/registered-agent-tools",
  "apps/server/src/host/http",
];

/** The agent tool server's role policy (`capabilitiesOfRole`): the one file of the agent tool server and the connector that reads a role. */
const ROLE_TABLE =
  "apps/server/src/agent-service/registered-agent-tools/registered-agent-tool.ts";

const TOOL_NAME = /^[a-z]+(?:_[a-z]+)+$/;
const REFUSAL = /^Not (?:done|asked): /;

/** The property a member read names, or the identifier itself. */
const nameRead = (n: Node | undefined): string | undefined => {
  if (n?.type === "Identifier") {
    return strAt(n, "name");
  }
  if (n?.type === "MemberExpression" && n.computed !== true) {
    const property = nodeAt(n, "property");
    return property ? strAt(property, "name") : undefined;
  }
  return undefined;
};

/** A tool's name compared by hand (`name === "finish_assignment"`): its policy is declared, never read off its name. */
function nameComparedOf(n: Node) {
  const operator = strAt(n, "operator");
  if (
    n.type !== "BinaryExpression" ||
    operator === undefined ||
    !["===", "!=="].includes(operator)
  ) {
    return [];
  }
  const left = nodeAt(n, "left");
  const right = nodeAt(n, "right");
  if (!(left && right)) {
    return [];
  }
  const literal = [left, right].find((x) => {
    const value = strAt(x, "value");
    return (
      x.type === "StringLiteral" && value !== undefined && TOOL_NAME.test(value)
    );
  });
  const other = literal === left ? right : left;
  return literal && nameRead(other) === "name"
    ? [`tool name compared: ${String(literal.value)}`]
    : [];
}

/**
 * A caller's surface, a server's mode, an agent's role or a caller's word read in a run: a caller declares what it may
 * do instead (`Caller.can`), and only the agent tool server's role table (`registered-agent-tool.ts`) reads a role.
 */
function surfaceReadOf(n: Node, isRoleTable = false) {
  if (
    (n.type !== "MemberExpression" && n.type !== "OptionalMemberExpression") ||
    n.computed === true
  ) {
    return [];
  }
  const prop = nodeAt(n, "property")?.name;
  const owner = isNode(n.object) ? nameRead(n.object) : undefined;
  const checks: [boolean, string][] = [
    [prop === "surface", "a caller's surface read"],
    [prop === "role" && !isRoleTable, "an agent's role read"],
    [
      prop === "word" && owner !== "can",
      "a caller's word read outside its capabilities",
    ],
    [prop === "mode" && owner === "server", "a server's mode read"],
  ];
  return checks.filter(([hit]) => hit).map(([, breach]) => breach);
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
const isErasingCast = (n: Node) => {
  const inner = nodeAt(n, "expression");
  return (
    n.type === "TSAsExpression" &&
    inner?.type === "TSAsExpression" &&
    nodeAt(inner, "typeAnnotation")?.type === "TSUnknownKeyword"
  );
};

/** What `code` breaks of the agent tool server's and connector's policy (`policy`: a tool family's file) or of its boundary. */
export function breachesOf(code: string, policy: boolean, isRoleTable = false) {
  return nodesOf(code).flatMap((n) => {
    const text = textOf(n);
    return [
      ...(policy
        ? [
            ...nameComparedOf(n),
            ...surfaceReadOf(n, isRoleTable),
            ...untypedRefusalOf(n),
          ]
        : []),
      ...(isErasingCast(n) ? ["as unknown as"] : []),
      ...(text !== undefined && REFUSAL.test(text)
        ? ["refusal words by hand"]
        : []),
    ];
  });
}

test("the agent tool server and the connector declare their policy: no tool name compared, no surface read, no erasing cast, no refusal by hand or untyped", () => {
  const found: Record<string, string[]> = {};
  const files = repoFiles(LIFE_CODE_DIR, BOUNDARY, [".ts"]);
  expect(files).toContain(ROLE_TABLE);
  for (const file of files) {
    if (TEST_FILE.test(file)) {
      continue;
    }
    const breaches = breachesOf(
      readCode(file),
      POLICY.some((d) => file.startsWith(`${d}/`)),
      file === ROLE_TABLE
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
    // Rejecting fixture: the typed-only refusal thrown by both surfaces, as before `requestSubmitterOf`.
    const thrown = 'throw new Refused("not_asked", TYPED_ONLY_REFUSAL);';
    expect(
      refusalsThrownTwiceOf({
        "agent-service/registered-agent-tools/agent-tool-caller.ts": thrown,
        "host/http/tools/submit-request-for-owner.ts": thrown,
      })
    ).toStrictEqual(["TYPED_ONLY_REFUSAL"]);
  });
});

test("the policy gate rejects each breach", () => {
  const fixture = [
    'if (def.name === "read_agent_turn_context") {}',
    'if (name !== "set_assignment_wake_conditions") {}',
    'if (caller.surface === "door") {}',
    'if (caller.server.mode !== "reads") {}',
    "const w = def as unknown as Thing;",
    'throw new Error("Not done: no.");',
    "throw new Error(`Not asked: here.`);",
    'if (s.name === source || kind === "not_done") {}',
    'function f() { throw new Error("no"); }',
    'function g() { return { error: "no" }; }',
    'if (a?.role === "main") {}',
    'if (caller.word === "his") {}',
    'if (caller.can.word === "his") {}',
  ].join("\n");
  expect(breachesOf(fixture, true)).toEqual([
    "tool name compared: read_agent_turn_context",
    "tool name compared: set_assignment_wake_conditions",
    "a caller's surface read",
    "a server's mode read",
    "as unknown as",
    "throw new Error",
    "refusal words by hand",
    "throw new Error",
    "refusal words by hand",
    "throw new Error",
    "{ error } returned",
    "an agent's role read",
    "a caller's word read outside its capabilities",
  ]);
  // The role table alone reads a role.
  expect(breachesOf("const r = a?.role;", true, true)).toStrictEqual([]);
});
