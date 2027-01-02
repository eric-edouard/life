import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";

import type { Node, SourceFile } from "typescript/unstable/ast";
import {
  isCallExpression,
  isExportDeclaration,
  isIdentifier,
  isImportDeclaration,
  isNamedExports,
  isNamedImports,
  isNewExpression,
  isParameterDeclaration,
  isPropertyAccessExpression,
  isStringLiteral,
  isTaggedTemplateExpression,
  isVariableDeclaration,
  SyntaxKind,
} from "typescript/unstable/ast";
// TS7's compiler API supplies parsed syntax; no regex over comments/strings or table allowlist.
import { API } from "typescript/unstable/async";
import { z } from "zod";

const VOICE_ROOT = /^apps\/voice-server\/src\//;
const ZONE_ENTRY = /^index(?:\.ts)?$/;
const SQL_METHOD =
  /^(?:transaction|select|selectDistinct|insert|update|delete|all|get|run|query|findFirst|findMany|prepare|exec|execute|pragma)$/;
const DB_TYPE = /\b(?:Db|Database|SQLiteDatabase)\b/;
const STORE_MODULE = /(?:^|\/)store(?:\/|$)/;

// The voice server's src root holds only wiring and shared plumbing; every stage lives in its folder.
const ROOT = ["app.ts", "index.ts", "services.ts", "worker-urls.ts"];

const strayRootFiles = (names: string[]) =>
  names.filter(
    (n) => n.endsWith(".ts") && !n.endsWith(".test.ts") && !ROOT.includes(n)
  );

test("the voice server's src root holds only its allowed files", () => {
  const names = readdirSync("apps/voice-server/src");
  expect(strayRootFiles(names)).toEqual([]);
  expect(names.filter((n) => ROOT.includes(n)).sort()).toEqual(ROOT);
});

test("a stage file left at the root is a stray", () => {
  expect(strayRootFiles([...ROOT, "cutter.ts", "cutter.test.ts"])).toEqual([
    "cutter.ts",
  ]);
});

// A route validates, calls one function of its stage module and maps the result: no SQL of its own.
const routeSqlOf = (source: string) =>
  source.match(
    /from "drizzle-orm[^"]*"|\bfetch\s*\(|\b(?:db|tx)\s*\.\s*(?:transaction|select|insert|update|delete|run|all|get|query)\b/g
  ) ?? [];

const ROUTES = "apps/voice-server/src/routes";

test("voice-zones-routes-thin: no route file holds SQL", () => {
  const offending = readdirSync(ROUTES)
    .filter((n) => n.endsWith(".ts") && !n.endsWith(".test.ts"))
    .flatMap((n) =>
      routeSqlOf(readFileSync(`${ROUTES}/${n}`, "utf8")).map(
        (m) => `${n}: ${m}`
      )
    );
  expect(offending).toEqual([]);
});

test("voice-zones-routes-thin: a route with a query or a transaction is caught", () => {
  expect(
    routeSqlOf(
      'import { eq } from "drizzle-orm";\nconst x = db.select().from(t);\ndb.transaction((tx) => tx.insert(t));'
    )
  ).toEqual(['from "drizzle-orm"', "db.select", "db.transaction", "tx.insert"]);
});

const TEST_SUPPORT_IMPORT = /from ["'][^"']*test-support\//;
test("voice-zones-routes-thin: routes cannot fetch or import production test support", () => {
  expect(routeSqlOf("const token = await fetch(url)")).toEqual(["fetch("]);
  const root = "apps/voice-server/src/";
  const files = [...new Bun.Glob("**/*.ts").scanSync(root)].filter(
    (f) => !(f.endsWith(".test.ts") || f.startsWith("test-support/"))
  );
  expect(
    files.filter((f) =>
      TEST_SUPPORT_IMPORT.test(readFileSync(root + f, "utf8"))
    )
  ).toEqual([]);
  expect(
    TEST_SUPPORT_IMPORT.test('import { testDb } from "../test-support/testing"')
  ).toBe(true);
});

test("voice-zones-routes-thin: Fallow's real rules reject a reverse stage import", () => {
  const root = mkdtempSync(join(tmpdir(), "voice-boundary-"));
  try {
    const folder = "apps/voice-server/src/";
    for (const stage of ["shared", "cut"]) {
      mkdirSync(join(root, folder, stage), { recursive: true });
    }
    writeFileSync(
      join(root, folder, "shared/fixture.ts"),
      'import { value } from "../cut/fixture"; console.log(value);'
    );
    writeFileSync(
      join(root, folder, "cut/fixture.ts"),
      "export const value = 1;"
    );
    writeFileSync(join(root, "package.json"), "{}");
    const config = z
      .object({ rulePacks: z.array(z.string()).optional() })
      .loose()
      .parse(JSON.parse(readFileSync(".fallowrc.json", "utf8")));
    for (const pack of config.rulePacks ?? []) {
      const target = join(root, pack);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, readFileSync(pack));
    }
    writeFileSync(
      join(root, ".fallowrc.json"),
      JSON.stringify({ ...config, entry: [`${folder}shared/fixture.ts`] })
    );
    const result = Bun.spawnSync([
      process.execPath,
      join(import.meta.dir, "../../node_modules/fallow/bin/fallow"),
      "--root",
      root,
      "--no-cache",
      "--format",
      "json",
      "--fail-on-issues",
      "dead-code",
    ]);
    const output = result.stdout.toString();
    expect(result.exitCode, result.stderr.toString()).not.toBe(0);
    expect(output).toContain("voice-shared");
    expect(output).toContain("voice-cut");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

class SqlScope {
  private readonly handles = new Set(["db", "tx"]);
  private readonly constructors = new Set<string>();
  private readonly openers = new Set<string>();
  private readonly sqlTags = new Set(["sql"]);
  private readonly helpers = new Set(["loadAll", "countRows"]);
  private readonly storedHelpers = new Set<string>();
  private readonly sites: string[] = [];
  private readonly nodes: Node[] = [];

  private readonly source: SourceFile;

  constructor(source: SourceFile) {
    this.source = source;
    const visit = (node: Node) => {
      this.nodes.push(node);
      node.forEachChild(visit);
    };
    visit(source);
    for (const node of this.nodes) {
      this.readImport(node);
    }
  }
  private readImport(node: Node) {
    if (!(isImportDeclaration(node) && isStringLiteral(node.moduleSpecifier))) {
      return;
    }
    const clause = node.importClause;
    if (!clause || clause.phaseModifier === SyntaxKind.TypeKeyword) {
      return;
    }
    const bindings = clause.namedBindings;
    if (!(bindings && isNamedImports(bindings))) {
      return;
    }
    for (const binding of bindings.elements) {
      if (!binding.isTypeOnly) {
        this.importBinding(
          node.moduleSpecifier.text,
          binding.propertyName?.text ?? binding.name.text,
          binding.name.text
        );
      }
    }
  }
  private importBinding(module: string, name: string, local: string) {
    if (module.startsWith("drizzle-orm")) {
      this.sites.push(`Drizzle import: ${local}`);
    }
    if (name === "sql") {
      this.sqlTags.add(local);
    }
    if (module === "bun:sqlite" && name === "Database") {
      this.constructors.add(local);
    }
    if (["connect", "openReadOnly"].includes(name)) {
      this.openers.add(local);
    }
    if (STORE_MODULE.test(module)) {
      this.storedHelpers.add(local);
    } else if (["loadAll", "countRows"].includes(name)) {
      this.helpers.add(local);
    }
  }
  private isHandle(node: Node): boolean {
    if (isIdentifier(node)) {
      return this.handles.has(node.text);
    }
    if (isPropertyAccessExpression(node)) {
      return (
        ["db", "$client"].includes(node.name.text) ||
        this.isHandle(node.expression)
      );
    }
    return (
      isCallExpression(node) &&
      isPropertyAccessExpression(node.expression) &&
      this.isHandle(node.expression.expression)
    );
  }
  private opened(node: Node) {
    if (isNewExpression(node) && isIdentifier(node.expression)) {
      return this.constructors.has(node.expression.text);
    }
    return (
      isCallExpression(node) &&
      isIdentifier(node.expression) &&
      this.openers.has(node.expression.text)
    );
  }
  private addHandle(node: Node) {
    if (
      !(
        (isParameterDeclaration(node) || isVariableDeclaration(node)) &&
        isIdentifier(node.name)
      )
    ) {
      return false;
    }
    if (this.handles.has(node.name.text)) {
      return false;
    }
    const init = isVariableDeclaration(node) ? node.initializer : undefined;
    const typed =
      node.type !== undefined && DB_TYPE.test(node.type.getText(this.source));
    const alias =
      init !== undefined &&
      (isIdentifier(init) || isPropertyAccessExpression(init)) &&
      this.isHandle(init);
    if (!(typed || alias || (init && this.opened(init)))) {
      return false;
    }
    this.handles.add(node.name.text);
    return true;
  }
  private readAccess(node: Node) {
    if (
      isPropertyAccessExpression(node) &&
      node.name.text === "$client" &&
      this.isHandle(node.expression)
    ) {
      this.sites.push("raw client");
    }
    if (
      isTaggedTemplateExpression(node) &&
      isIdentifier(node.tag) &&
      this.sqlTags.has(node.tag.text)
    ) {
      this.sites.push("SQL template");
    }
    if (!isCallExpression(node)) {
      return;
    }
    const call = node.expression;
    if (
      isIdentifier(call) &&
      this.helpers.has(call.text) &&
      !this.storedHelpers.has(call.text)
    ) {
      this.sites.push(`SQL helper: ${call.text}`);
    }
    if (
      isPropertyAccessExpression(call) &&
      this.isHandle(call.expression) &&
      SQL_METHOD.test(call.name.text)
    ) {
      this.sites.push(`SQL call: ${call.name.text}`);
    }
  }
  sqlSites() {
    let changed = true;
    while (changed) {
      changed = false;
      for (const node of this.nodes) {
        if (this.addHandle(node)) {
          changed = true;
        }
      }
    }
    for (const node of this.nodes) {
      this.readAccess(node);
    }
    return this.sites;
  }
}
const storeSqlSites = (source: SourceFile) => new SqlScope(source).sqlSites();

async function syntaxProblems(
  root: string,
  files: string[],
  inspect: (source: SourceFile, file: string) => string[] = storeSqlSites
) {
  const api = new API({ cwd: root });
  try {
    const paths = files.map((file) => resolve(root, file));
    const snapshot = await api.updateSnapshot({ openFiles: paths });
    const problems: Record<string, string[]> = {};
    for (const [i, path] of paths.entries()) {
      const project = await snapshot.getDefaultProjectForFile(path);
      const source = await project?.program.getSourceFile(path);
      if (!source) {
        throw new Error(`compiler did not parse ${path}`);
      }
      const file = files[i];
      if (file === undefined) {
        continue;
      }
      const sites = inspect(source, file);
      if (sites.length) {
        problems[file] = sites;
      }
    }
    return problems;
  } finally {
    await api.close();
  }
}

test("voice-a-polish-store-boundaries: every table family and raw client belongs to a store", async () => {
  const root = "apps/voice-server/src/";
  const files = [...new Bun.Glob("**/*.ts").scanSync(root)].filter(
    (file) =>
      !(
        file.endsWith(".test.ts") ||
        file.startsWith("test-support/") ||
        file.startsWith("store/")
      )
  );
  expect(
    await syntaxProblems(
      process.cwd(),
      files.map((file) => root + file)
    )
  ).toEqual({});
});

test("voice-a-polish-store-boundaries: compiler syntax rejects aliases, raw SQL and helper escapes", async () => {
  const root = mkdtempSync(join(tmpdir(), "voice-sql-"));
  try {
    writeFileSync(
      join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { noLib: true }, include: ["*.ts"] })
    );
    const fixtures = [
      "const db = {}; db.select().from(anyTable);",
      "const db = {}; db.$client.run('delete from any_table');",
      "const db = {}; const renamed = db; renamed.select().from(anyTable).leftJoin(other, condition);",
      "function read(connection: Db) { connection.query.anyTable.findMany(); }",
      "loadAll(db, anyTable, ids);",
      'import { loadAll as rows } from "@voice/db"; rows(db, table, ids);',
      "const query = sql`select * from any_table`; helper(query);",
      'import { sql as query } from "drizzle-orm"; helper(query`delete from other_table`);',
      'import { Database as SQLite } from "bun:sqlite"; const archive = new SQLite("fixture"); archive.run("pragma synchronous=normal");',
      "const db = {}; db.transaction(writer => writer.insert(anyTable));",
      'import { openReadOnly as open } from "core/sqlite"; const connection = open("fixture"); connection.query("select 1");',
    ];
    const names = fixtures.map((source, i) => {
      const name = `reject-${i}.ts`;
      writeFileSync(join(root, name), source);
      return name;
    });
    writeFileSync(
      join(root, "allowed.ts"),
      'import type { SQL } from "drizzle-orm"; import { loadAll } from "./store/rows"; const text = "db.select()"; // db.run()\nloadAll(db, table, ids);'
    );
    const problems = await syntaxProblems(root, [...names, "allowed.ts"]);
    expect(Object.keys(problems).sort()).toEqual(names.sort());
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

function zoneImportProblem(file: string, module: string) {
  if (!module.startsWith(".")) {
    return false;
  }
  const target = posix.normalize(posix.join(posix.dirname(file), module));
  if (target.startsWith("voices/")) {
    return false;
  }
  const from = file.includes("/") ? file.split("/")[0] : null;
  const parts = target.split("/");
  if (parts.length < 2 || parts[0] === ".." || parts[0] === from) {
    return false;
  }
  const entry = ZONE_ENTRY.test(parts.at(-1) ?? "");
  return file.endsWith("-worker.ts") ? entry : !entry;
}
function zoneEntrySites(source: SourceFile, path: string) {
  const file = path.replace(VOICE_ROOT, "");
  return source.statements.flatMap((node) => {
    if (
      file.endsWith("/index.ts") &&
      isExportDeclaration(node) &&
      !(node.exportClause && isNamedExports(node.exportClause))
    ) {
      return ["entry must name each export"];
    }
    if (
      !(
        (isImportDeclaration(node) || isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        isStringLiteral(node.moduleSpecifier)
      )
    ) {
      return [];
    }
    return zoneImportProblem(file, node.moduleSpecifier.text)
      ? [node.moduleSpecifier.text]
      : [];
  });
}
test("voice-a-polish-store-boundaries: other zones use one named entry and workers keep narrow leaves", async () => {
  const root = "apps/voice-server/src/";
  const files = [...new Bun.Glob("**/*.ts").scanSync(root)].filter(
    (file) => !(file.endsWith(".test.ts") || file.startsWith("test-support/"))
  );
  expect(
    await syntaxProblems(
      process.cwd(),
      files.map((file) => root + file),
      zoneEntrySites
    )
  ).toEqual({});
  expect(zoneImportProblem("cut/cutter.ts", "../store/jobs")).toBe(true);
  expect(zoneImportProblem("cut/cutter.ts", "../store/index")).toBe(false);
  expect(zoneImportProblem("cut/cutter.ts", "./audio")).toBe(false);
  expect(
    zoneImportProblem("backup/archive-copy-worker.ts", "../store/index")
  ).toBe(true);
  expect(
    zoneImportProblem("backup/archive-copy-worker.ts", "../store/archive")
  ).toBe(false);
  const fixture = mkdtempSync(join(tmpdir(), "voice-entry-"));
  try {
    mkdirSync(join(fixture, "stage"));
    writeFileSync(
      join(fixture, "tsconfig.json"),
      JSON.stringify({ include: ["**/*.ts"] })
    );
    writeFileSync(join(fixture, "stage/index.ts"), 'export * from "./leaf";');
    expect(
      await syntaxProblems(fixture, ["stage/index.ts"], zoneEntrySites)
    ).toEqual({ "stage/index.ts": ["entry must name each export"] });
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});
