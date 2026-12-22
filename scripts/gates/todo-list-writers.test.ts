// What `todo-list/backend.ts` exports that can write his to-do list, read from its code: an export that writes, that
// calls one that does, or that hands out a backend, whose `add`, `edit`, `done`… its caller could then call.
// `changeTodoItem` alone takes them: a new one is held to that at once, whatever its name. The code can't show every way
// out (a backend passed to a callback), so each export is also listed below, and a new one fails until someone lists it.
import { expect, test } from "bun:test";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import type { SyntaxNode } from "./gate-source.test";
import {
  isNode,
  nameOf,
  nodesAt,
  nodesIn,
  nodesOf,
  readCode,
  ROOT,
  takesFrom,
  TEST_FILE,
} from "./gate-source.test";

const BACKEND_TYPE = "TodoListBackend";
const WRITES = new Set(["add", "done", "edit", "remove", "restore", "undone"]);
/** What a caller may be handed of a backend: facts, never something to call. */
const FACTS = new Set(["can", "label", "prefix", "readLagMs", "watched"]);
/** Every value `backend.ts` exports. Before adding one to `READING_EXPORTS`, check no caller can write through it. */
const WRITING_EXPORTS = ["backend", "write"];
const READING_EXPORTS = [
  "backendPrefix",
  "canRestoreTodoItems",
  "changedFields",
  "checks",
  "dueReader",
  "hasTimedAlarms",
  "idOf",
  "intended",
  "lacks",
  "openItemsAndSectionsNow",
  "openOf",
  "pull",
  "readListAccess",
  "reminderChoices",
  "reminderGuidance",
  "reminderZone",
  "watchedTodoListFiles",
];
/** The backends' own modules. */
const IMPLEMENTATIONS = /\/(?:google|remctl)$/u;

const isMember = (node: SyntaxNode) =>
  node.type === "MemberExpression" || node.type === "OptionalMemberExpression";
const isCall = (node: SyntaxNode) =>
  node.type === "CallExpression" || node.type === "OptionalCallExpression";
const isFunction = (node: SyntaxNode) =>
  /^(?:ArrowFunctionExpression|FunctionDeclaration|FunctionExpression)$/u.test(
    node.type
  );
const childOf = (node: SyntaxNode, key: string) => {
  const child = node[key];
  return isNode(child) ? child : undefined;
};

/** The names a declaration's left side makes: one, or each of a pattern's (`{ done: tick, ...rest }`). */
const namesBoundBy = (to: SyntaxNode | undefined): string[] => {
  if (!to) return [];
  const name = nameOf(to);
  if (name !== undefined) return [name];
  return [
    ...["argument", "left", "value"].flatMap((key) =>
      namesBoundBy(childOf(to, key))
    ),
    ...["elements", "properties"].flatMap((key) =>
      nodesAt(to, key).flatMap((part) => namesBoundBy(part))
    ),
  ];
};

/**
 * Calls, reads or destructures one of a backend's writes; only asking whether it has one (`!b.restore`,
 * `Boolean(b.restore)`) is a fact. A write chosen at run time (`b[kind](id)`) counts on what `isBackend` knows is one.
 */
const isWriting = (
  root: SyntaxNode,
  isBackend: (node: SyntaxNode | undefined) => boolean
): boolean => {
  const nodes = nodesIn(root);
  const asked = new Set(
    nodes.flatMap((node) =>
      node.type === "UnaryExpression" && node.operator === "!"
        ? [node.argument]
        : isCall(node) && nameOf(node.callee) === "Boolean"
          ? nodesAt(node, "arguments")
          : []
    )
  );
  return nodes.some((node) => {
    if (node.type === "ObjectPattern") {
      return nodesAt(node, "properties").some(({ key }) =>
        WRITES.has(nameOf(key) ?? "")
      );
    }
    if (!isMember(node) || asked.has(node)) return false;
    const property = childOf(node, "property");
    return node.computed === true && property?.type !== "StringLiteral"
      ? isBackend(childOf(node, "object"))
      : WRITES.has(nameOf(property) ?? "");
  });
};

/** What a function gives back: its arrow body or its `return`s, those of the functions in it too. */
const givenBackBy = (root: SyntaxNode) =>
  nodesIn(root).flatMap((node) => {
    const given =
      node.type === "ReturnStatement"
        ? childOf(node, "argument")
        : isFunction(node)
          ? childOf(node, "body")
          : undefined;
    return given && given.type !== "BlockStatement" ? [given] : [];
  });

/** The top-level names of a module, each with its code, and the values it exports (`*` for a whole other module). */
const namesIn = (text: string) => {
  const program = nodesOf(text).find(({ type }) => type === "Program");
  const body = program ? nodesAt(program, "body") : [];
  const named = new Map<string, SyntaxNode>();
  const exported = new Map<string, string>();
  const backends = new Set<string>();
  for (const statement of body) {
    if (statement.exportKind === "type") continue;
    const isExport = statement.type.startsWith("Export");
    const from = nameOf(statement.source);
    const specifiers = nodesAt(statement, "specifiers");
    if (statement.type === "ExportAllDeclaration") exported.set("*", "*");
    if (from !== undefined && IMPLEMENTATIONS.test(from)) {
      for (const { local, exported: as } of specifiers) {
        const name = nameOf(local) ?? "";
        backends.add(name);
        if (isExport) exported.set(nameOf(as) ?? name, name);
      }
      if (statement.type === "ExportAllDeclaration") backends.add("*");
      continue;
    }
    if (isExport) {
      for (const { local, exported: as } of specifiers) {
        exported.set(nameOf(as) ?? "", nameOf(local) ?? "");
      }
    }
    const declared = childOf(statement, "declaration") ?? statement;
    const variables = nodesAt(declared, "declarations");
    const parts = variables.length > 0 ? variables : [declared];
    for (const part of parts) {
      const bound = namesBoundBy(childOf(part, "id"));
      if (bound.length === 0 && statement.type === "ExportDefaultDeclaration") {
        bound.push("default");
      }
      for (const name of bound) {
        if (isExport) exported.set(name, name);
        if (!part.type.startsWith("TS")) named.set(name, part);
      }
    }
  }
  return { backends, exported, named };
};

/** The exports that can write, sorted. */
export const todoListWritersOf = (text: string): string[] => {
  const { backends, exported, named } = namesIn(text);
  const writers = new Set<string>();
  // A name that holds or hands out a backend, and a local one that holds one inside an object (`built.b`).
  const isBackend = (
    node: SyntaxNode | undefined,
    held: Set<string>
  ): boolean => {
    if (!node) return false;
    const name = nameOf(node.type === "Identifier" ? node : undefined);
    if (name !== undefined) return held.has(name);
    if (isCall(node)) return isBackend(childOf(node, "callee"), held);
    if (isMember(node)) {
      return (
        !FACTS.has(nameOf(node.property) ?? "") &&
        !called.has(node) &&
        isBackend(childOf(node, "object"), held)
      );
    }
    if (isFunction(node)) return false;
    return nodesOfValue(node).some((child) => isBackend(child, held));
  };
  const called = new Set(
    [...named.values()].flatMap((node) =>
      nodesIn(node)
        .filter(isCall)
        .map((call) => call.callee)
    )
  );
  const heldIn = (root: SyntaxNode) => {
    const held = new Set(backends);
    for (const node of nodesIn(root)) {
      const [to, value] =
        node.type === "VariableDeclarator"
          ? [node.id, node.init]
          : node.type === "AssignmentPattern" ||
              node.type === "AssignmentExpression"
            ? [node.left, node.right]
            : [];
      const name = nameOf(to);
      if (name !== undefined && isNode(value) && isBackend(value, held)) {
        held.add(name);
        if (named.has(name)) backends.add(name);
      }
    }
    return held;
  };
  const isTyped = (root: SyntaxNode) =>
    nodesIn([root.returnType, childOf(root, "init")?.returnType]).some(
      (node) =>
        node.type === "TSTypeReference" &&
        nameOf(node.typeName) === BACKEND_TYPE
    );
  // Until nothing new is found: one name's answer decides another's.
  for (let size = -1; size !== backends.size + writers.size;) {
    size = backends.size + writers.size;
    for (const [name, root] of named) {
      const held = heldIn(root);
      const value = childOf(root, "init");
      if (
        isTyped(root) ||
        (value && !isFunction(value) && isBackend(value, held)) ||
        givenBackBy(root).some((given) => isBackend(given, held))
      ) {
        backends.add(name);
      }
      if (
        isWriting(root, (node) => isBackend(node, held)) ||
        nodesIn(root).some(
          (node) =>
            node !== root.id &&
            node.type === "Identifier" &&
            writers.has(nameOf(node) ?? "")
        )
      ) {
        writers.add(name);
      }
    }
  }
  return [...exported]
    .filter(([, local]) => backends.has(local) || writers.has(local))
    .map(([name]) => name)
    .toSorted();
};

/** The parts of an expression whose value may be the expression's own. */
const nodesOfValue = (node: SyntaxNode): SyntaxNode[] => [
  ...[
    "alternate",
    "argument",
    "consequent",
    "expression",
    "left",
    "right",
    "value",
  ].flatMap((key) => childOf(node, key) ?? []),
  ...["elements", "expressions", "properties"].flatMap((key) =>
    nodesAt(node, key)
  ),
];

const FILE = readCode("apps/server/src/todo-list/backend.ts");

/** What `backend.ts` would export, with a line more, that nobody has listed. */
const unlistedWith = (line = "") =>
  [...namesIn(`${FILE}\n${line}`).exported.keys()].filter(
    (name) => ![...WRITING_EXPORTS, ...READING_EXPORTS].includes(name)
  );

test("every export of backend.ts is listed as writing or reading", () => {
  expect(unlistedWith(), "list it above").toEqual([]);
  const { exported } = namesIn(FILE);
  expect(
    [...WRITING_EXPORTS, ...READING_EXPORTS].filter(
      (name) => !exported.has(name)
    ),
    "no longer exported: take it off the list"
  ).toEqual([]);
});

test("a new export is unlisted, in every form", () => {
  for (const [names, line] of [
    // What the detector can't see: the backend leaves through someone else's function.
    [
      ["lend"],
      "export const lend = (f: (b: TodoListBackend) => void) => f(backend());",
    ],
    [["tick", "rest"], "export const { done: tick, ...rest } = reminders;"],
    [["first"], "export const [first = 1] = [2];"],
    [["label"], "export function label() { return 'x'; }"],
    [["Kind"], "export enum Kind { A }"],
    [["put"], "export { write as put };"],
    [["contract"], 'export * as contract from "./contract";'],
    [["*"], 'export * from "./inbound";'],
    [["default"], "export default 1;"],
  ] as const) {
    expect(unlistedWith(line), line).toEqual([...names]);
  }
  expect(unlistedWith("export type Made = { id: string };")).toEqual([]);
});

test("only changeTodoItem takes an export of backend.ts that can write", () => {
  const writers = todoListWritersOf(FILE);
  expect(writers).toEqual(WRITING_EXPORTS);
  const takers = repoFiles(LIFE_CODE_DIR, [ROOT], [".ts", ".tsx"]).filter(
    (f) =>
      !TEST_FILE.test(f) &&
      takesFrom(f, readCode(f), "todo-list/backend", writers)
  );
  expect(takers).toEqual(["apps/server/src/host/acts/change-todo-item.ts"]);
});

test("a file takes an export in every form it can be imported in", () => {
  const file = "apps/server/src/host/made-up.ts";
  const isTaken = (text: string) =>
    takesFrom(file, text, "todo-list/backend", ["write"]);
  for (const text of [
    'import { write } from "../todo-list/backend";',
    'import { idOf, write as put } from "../todo-list/backend.ts";',
    'import * as list from "../todo-list/backend";',
    'const list = await import("../todo-list/backend");',
    "const list = await import(`../todo-list/backend`);",
    'const list = require("../todo-list/backend");',
    'import list = require("../todo-list/backend");',
    'export { write } from "../todo-list/backend";',
    'export * from "../todo-list/backend";',
  ]) {
    expect(isTaken(text), text).toBe(true);
  }
  for (const text of [
    'import { checks } from "../todo-list/backend";',
    'import type { Done } from "../todo-list/backend";',
    'import { write } from "../payments/backend";',
  ]) {
    expect(isTaken(text), text).toBe(false);
  }
});

test("a new export that can write is one of them, whatever its name and shape", () => {
  for (const [name, line] of [
    ["backendOf", "export { backendOf };"],
    ["listFor", "export const listFor = (a: TodoListSetting) => backendOf(a);"],
    ["listFor", "export function listFor() { const b = backend(); return b; }"],
    ["listFor", "export const listFor = () => ({ label: 'x', b: backend() });"],
    ["listFor", "export const listFor = () => built?.b;"],
    [
      "listFor",
      "export const listFor = async () => on ? backend() : undefined;",
    ],
    ["listFor", "export const listFor = reminders;"],
    ["apple", 'export { reminders as apple } from "./remctl";'],
    ["*", 'export * from "./google";'],
    ["tick", "export const tick = (id: string) => backend().done(id);"],
    ["tick", "export const tick = (id: string) => backend()['done'](id);"],
    [
      "tick",
      "export const tick = (k: 'done', id: string) => backend()[k](id);",
    ],
    [
      "tick",
      "export const tick = (id: string) => { const { done } = backend(); return done(id); };",
    ],
    ["done", "export const { done } = reminders;"],
    ["tick", "export const { done: tick } = reminders;"],
    ["ticker", "export const ticker = () => backend().done;"],
    ["again", "export const again = (c: Change) => write(c);"],
  ] as const) {
    expect(todoListWritersOf(`${FILE}\n${line}`), line).toContain(name);
  }
});

test("a new export that only reads is not one", () => {
  for (const line of [
    "export const label = () => backend().label;",
    "export const lists = async () => await backend().lists();",
    'export const canRing = (a: TodoListSetting) => backendOf(a).can.has("alarms");',
    "export const canRestore = () => Boolean(backend().restore);",
  ]) {
    expect(todoListWritersOf(`${FILE}\n${line}`), line).toEqual(
      WRITING_EXPORTS
    );
  }
});
