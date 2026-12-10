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
import { join } from "node:path";

// The voice server's src root holds only wiring and shared plumbing; every stage lives in its folder.
const ROOT = ["app.ts", "index.ts", "services.ts", "worker-urls.ts"];

const strayRootFiles = (names: string[]) =>
  names.filter(
    (n) => n.endsWith(".ts") && !n.endsWith(".test.ts") && !ROOT.includes(n)
  );

test("the voice server's src root holds only its allowed files", () => {
  const names = readdirSync("apps/voice/apps/server/src");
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

const ROUTES = "apps/voice/apps/server/src/routes";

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
const STORE_QUERY =
  /\.(?:from|join|leftJoin|innerJoin|insert|update|delete)\(\s*(?:quietRanges|jobs|transcriptionJobs|searchPassages|speakerAssignments|assignments)\s*[,)]|(?:from|join|into|update)\s+(?:quiet_ranges|transcription_jobs|search_passages|speaker_assignments)\b|(?:from|join|into|update)\s+\$\{(?:quietRanges|jobs|transcriptionJobs|searchPassages|speakerAssignments|assignments)\}|\bloadAll\(\s*db\s*,\s*(?:jobs|transcriptionJobs)\s*[,)]/i;
test("voice-zones-routes-thin: routes cannot fetch or import production test support", () => {
  expect(routeSqlOf("const token = await fetch(url)")).toEqual(["fetch("]);
  const root = "apps/voice/apps/server/src/";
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
  // These table families are queried and mutated only by their store APIs.
  const queriesStore = (source: string) => STORE_QUERY.test(source);
  expect(
    files.filter(
      (f) =>
        !f.startsWith("store/") && queriesStore(readFileSync(root + f, "utf8"))
    )
  ).toEqual([]);
  for (const table of [
    "quietRanges",
    "transcriptionJobs",
    "searchPassages",
    "speakerAssignments",
    "jobs",
    "assignments",
  ]) {
    for (const method of ["from", "insert", "update", "delete"]) {
      expect(queriesStore(`db.${method}(${table})`)).toBe(true);
    }
    for (const method of ["leftJoin", "innerJoin"]) {
      expect(
        queriesStore(`db.${method}(${table}, eq(other.id, ${table}.id))`)
      ).toBe(true);
    }
  }
  expect(queriesStore("loadAll(db, jobs, ids)")).toBe(true);
  for (const table of [
    "quiet_ranges",
    "transcription_jobs",
    "search_passages",
    "speaker_assignments",
  ]) {
    expect(queriesStore(`select * from ${table}`)).toBe(true);
  }
  expect(queriesStore(["delete from ", "$", "{assignments}"].join(""))).toBe(
    true
  );
});

test("voice-zones-routes-thin: Fallow's real rules reject a reverse stage import", () => {
  const root = mkdtempSync(join(tmpdir(), "voice-boundary-"));
  try {
    const folder = "apps/voice/apps/server/src/";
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
    const config = JSON.parse(readFileSync(".fallowrc.json", "utf8"));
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
