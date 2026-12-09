import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "@babel/parser";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

interface Node {
  arguments?: Node[];
  callee?: Node;
  id?: Node;
  init?: Node;
  loc?: { start: { line: number } };
  name?: string;
  object?: Node;
  property?: Node;
  type: string;
}

// SQLite get() returns null for a missing row: toBeDefined() would pass on that absence.
function definedSqliteGetsOf(text: string, file = "case.test.ts"): number[] {
  if (!text.includes("toBeDefined")) {
    return [];
  }
  const nodes: Node[] = [];
  const walk = (value: unknown) => {
    if (value === null || typeof value !== "object") {
      return;
    }
    if ("type" in value) {
      nodes.push(value as Node);
    }
    for (const child of Object.values(value)) {
      walk(child);
    }
  };
  walk(
    parse(text, {
      plugins: file.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"],
      sourceType: "module",
    })
  );
  const isStatement = (n?: Node) =>
    n?.type === "CallExpression" &&
    (n.callee?.property?.name === "query" ||
      n.callee?.property?.name === "prepare");
  const statements = new Set(
    nodes
      .filter((n) => n.type === "VariableDeclarator" && isStatement(n.init))
      .map((n) => n.id?.name)
  );
  return nodes
    .filter((n) => {
      if (
        n.type !== "CallExpression" ||
        n.callee?.property?.name !== "toBeDefined"
      ) {
        return false;
      }
      const assertion = n.callee.object;
      if (
        assertion?.type !== "CallExpression" ||
        assertion.callee?.name !== "expect"
      ) {
        return false;
      }
      const get = assertion.arguments?.[0];
      return (
        get?.type === "CallExpression" &&
        get.callee?.property?.name === "get" &&
        (isStatement(get.callee.object) ||
          (get.callee.object?.type === "Identifier" &&
            statements.has(get.callee.object.name)))
      );
    })
    .map((n) => n.loc?.start.line ?? 0);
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
