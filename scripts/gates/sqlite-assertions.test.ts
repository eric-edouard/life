import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { isObject } from "@life/server/src/core/settings";

import type { SyntaxNode } from "./gate-source.test";
import { nodeAt, nodesAt, nodesOf, strAt } from "./gate-source.test";

const lineOf = (n: SyntaxNode): number =>
  isObject(n.loc) &&
  isObject(n.loc.start) &&
  typeof n.loc.start.line === "number"
    ? n.loc.start.line
    : 0;

// SQLite get() returns null for a missing row: toBeDefined() would pass on that absence.
function definedSqliteGetsOf(text: string, file = "case.test.ts"): number[] {
  if (!text.includes("toBeDefined")) {
    return [];
  }
  const nodes = nodesOf(text, file);
  const propNameOf = (n: SyntaxNode | undefined) => {
    const callee = n ? nodeAt(n, "callee") : undefined;
    const prop = callee ? nodeAt(callee, "property") : undefined;
    return prop ? strAt(prop, "name") : undefined;
  };
  const isStatement = (n?: SyntaxNode) =>
    n?.type === "CallExpression" &&
    (propNameOf(n) === "query" || propNameOf(n) === "prepare");
  const statements = new Set(
    nodes
      .filter(
        (n) => n.type === "VariableDeclarator" && isStatement(nodeAt(n, "init"))
      )
      .map((n) => {
        const id = nodeAt(n, "id");
        return id ? strAt(id, "name") : undefined;
      })
  );
  return nodes
    .filter((n) => {
      if (n.type !== "CallExpression" || propNameOf(n) !== "toBeDefined") {
        return false;
      }
      const callee = nodeAt(n, "callee");
      const assertion = callee ? nodeAt(callee, "object") : undefined;
      const assertionCallee = assertion
        ? nodeAt(assertion, "callee")
        : undefined;
      if (
        assertion?.type !== "CallExpression" ||
        (assertionCallee ? strAt(assertionCallee, "name") : undefined) !==
          "expect"
      ) {
        return false;
      }
      const get = nodesAt(assertion, "arguments")[0];
      const getCallee = get ? nodeAt(get, "callee") : undefined;
      const getObj = getCallee ? nodeAt(getCallee, "object") : undefined;
      return (
        get?.type === "CallExpression" &&
        propNameOf(get) === "get" &&
        (isStatement(getObj) ||
          (getObj?.type === "Identifier" &&
            statements.has(strAt(getObj, "name"))))
      );
    })
    .map(lineOf);
}

const SQLITE_IMPORT = 'import { Database } from "bun:sqlite";\n';
test("sqlite-get-asserts-null: the guard detects multiline query and prepared-statement assertions, preserving Map assertions", () => {
  expect(
    definedSqliteGetsOf(
      `${SQLITE_IMPORT}expect(db.query("select 1").get(\n id\n)).toBeDefined();`
    )
  ).toEqual([2]);
  expect(
    definedSqliteGetsOf(
      `${SQLITE_IMPORT}const row = db.prepare("select 1"); expect(row.get(id)).toBeDefined();`
    )
  ).toEqual([2]);
  expect(
    definedSqliteGetsOf(
      `${SQLITE_IMPORT}expect(db.query("select 1").get()).not.toBeNull();`
    )
  ).toEqual([]);
  expect(
    definedSqliteGetsOf(
      `${SQLITE_IMPORT}expect(new Map().get(id)).toBeDefined();`
    )
  ).toEqual([]);
  expect(
    definedSqliteGetsOf(
      'expect(openWritable(path).query("select 1").get()).toBeDefined();'
    )
  ).toEqual([1]);
});

test("sqlite-get-asserts-null: no SQLite row presence check accepts null", () => {
  const found = repoFiles(
    LIFE_CODE_DIR,
    ["apps", "scripts"],
    [".test.ts", ".test.tsx"]
  ).flatMap((file) =>
    definedSqliteGetsOf(
      readFileSync(join(LIFE_CODE_DIR, file), "utf8"),
      file
    ).map((line) => `${file}:${line}`)
  );
  expect(found).toEqual([]);
});
