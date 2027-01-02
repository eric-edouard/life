import { describe, expect, it, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { z } from "zod";

import { execSyncResult } from "../shared/script-cli";
import { fallowAllowancesOf } from "./baselines";
import type { Exemption } from "./exemptions";
import {
  isExempt,
  laterDuesOf,
  overdueOf,
  parseExemptions,
  readExemptions,
} from "./exemptions";

// Honest fixtures (`tooling.gating.honest-fixtures`): every skip is one dated row (with an optional issue), and a
// performance or shape gate runs on the production schema. Past-due rows fail in the `baselines` step (real date);
// here: the rows' shape, that each row is still used, and the test-only-schema scan.

const row = (extra: Partial<Exemption> = {}) => ({
  due: "2026-12-17",
  gate: "script-folders",
  issue: 3005,
  path: "scripts/x.ts",
  reason: "why",
  ...extra,
});
const parsed = (rows: unknown[]) => () =>
  parseExemptions(JSON.stringify(rows), "fixture");

test("exemptions: a row lacking a field, a bad due, a duplicate or a due past the rebuild without a ruling is refused", () => {
  expect(parsed([row()])).not.toThrow();
  expect(parsed([{ ...row(), issue: undefined }])).not.toThrow();
  expect(parsed([{ ...row(), issue: 0 }])).toThrow(
    "issue must be a positive integer"
  );
  expect(parsed([{ ...row(), reason: "" }])).toThrow("reason is required");
  expect(parsed([row({ due: "17 Dec" })])).toThrow("YYYY-MM-DD");
  expect(parsed([row(), row()])).toThrow("listed twice");
  // regression case: exemption-past-due-or-closed-fails
  expect(parsed([row({ due: "2027-01-15" })])).toThrow("owner ruling");
  expect(
    parsed([row({ approved: "owner, 9 Dec", due: "2027-01-15" })])
  ).not.toThrow();
});

test("exemptions: a folder row covers what it holds, a file row only itself, and only for its gate", () => {
  const list = [
    row({ gate: "whole-reads", path: "apps/a/" }),
    row({ path: "scripts/x.ts" }),
  ];
  expect(isExempt("whole-reads", "apps/a/b.ts", list)).toBe(true);
  expect(isExempt("bounded-caches", "apps/a/b.ts", list)).toBe(false);
  expect(isExempt("script-folders", "scripts/x.ts", list)).toBe(true);
  expect(isExempt("script-folders", "scripts/x.test.ts", list)).toBe(false);
});

test("exemptions: past due and a due moved later are found", () => {
  expect(overdueOf([row({ due: "2026-12-17" })], "2026-12-18")).toHaveLength(1);
  expect(overdueOf([row({ due: "2026-12-17" })], "2026-12-17")).toHaveLength(0);
  const keyOf = (r: Exemption) => `${r.gate} ${r.path}`;
  expect(
    laterDuesOf([row()], [row({ due: "2026-12-20" })], keyOf)
  ).toHaveLength(1);
  expect(
    laterDuesOf([row()], [row({ due: "2026-12-10" })], keyOf)
  ).toStrictEqual([]);
});

const normSql = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/\s+/g, " ")
    .replaceAll("if not exists ", "")
    .replaceAll("create unique ", "create ")
    .replaceAll(/ ?\( ?/g, " (")
    .replaceAll(/ ?, ?/g, ", ");

const DDL =
  /create\s+(?:unique\s+)?(index|table)\s+(?:if\s+not\s+exists\s+)?(?!if\s+not\s)(\w+)(\s+on\s+\w+\s*\([^)]*\))?/gi;

/** Each `create index|table` in `text` that the production code (`prodText`, normalized) does not define. Pure. */
const testOnlySchemaOf = (text: string, prodText: string) =>
  [...text.matchAll(DDL)]
    .map((m) => normSql(`${m[2]}${m[3] ?? ""}`))
    .filter(
      (sig) =>
        !prodText.includes(
          sig.includes(" on ") ? `create index ${sig}` : `create table ${sig} (`
        )
    )
    .filter((sig, i, all) => all.indexOf(sig) === i);

/**
 * Foreign apps' schemas and the scanner's own fixture: Life does not own these stores, so no production DDL defines
 * them. Permanent: a test reading another app's database must build that database's shape.
 */
const FOREIGN_SCHEMA: Record<string, string> = {
  big: "scripts/gates/query-plans.test.ts: the plan scanner's own fixture table, not a store",
  small:
    "scripts/gates/query-plans.test.ts: the plan scanner's own fixture table, not a store",
  zwacdcallevent:
    "WhatsApp's CallHistory.sqlite (Core Data), read by sources/whatsapp/whatsapp.ts",
};

// The performance and shape gates: the query-plan tests and every gate test.
const SHAPE_GATES = () =>
  repoFiles(LIFE_CODE_DIR, ["apps", "scripts"], [".test.ts"]).filter(
    (f) =>
      (f.includes("query-plans") || f.startsWith("scripts/gates/")) &&
      f !== "scripts/gates/exemptions.test.ts" // its own fixtures
  );

test("exemptions: a test-only index or table in a shape gate is listed or fails", () => {
  // regression case: test-only-index-unlisted-fails
  const prod = normSql(
    "db.run(`create table t (a text)`); create index t_by_a on t (a)"
  );
  expect(
    testOnlySchemaOf('db.run("create index x on t(a)")', prod)
  ).toStrictEqual(["x on t (a)"]);
  expect(
    testOnlySchemaOf(
      'db.run("create index if not exists t_by_a on t (a)")',
      prod
    )
  ).toStrictEqual([]);
  expect(
    testOnlySchemaOf('db.run("create table t (a text)")', prod)
  ).toStrictEqual([]);
  // A pattern that reads DDL (`create table if not exists (\w+)`) defines no table named `if`.
  expect(
    testOnlySchemaOf(String.raw`/create table if not exists (\w+)/gi`, prod)
  ).toStrictEqual([]);

  const prodText = normSql(
    repoFiles(LIFE_CODE_DIR, ["apps"], [".ts", ".swift", ".sql"])
      .filter((f) => !NOT_PRODUCTION.test(f))
      .map((f) => readFileSync(join(LIFE_CODE_DIR, f), "utf8"))
      .join("\n")
  );
  const list = readExemptions();
  const unlisted = SHAPE_GATES().flatMap((file) =>
    testOnlySchemaOf(readFileSync(join(LIFE_CODE_DIR, file), "utf8"), prodText)
      .filter((sig) => !(sig.split(" ", 1).join("") in FOREIGN_SCHEMA))
      .filter(
        (sig) =>
          !list.some(
            (r) =>
              r.gate === "test-only-schema" &&
              r.path === file &&
              normSql(r.match ?? "") === sig
          )
      )
      .map((sig) => `${file}: ${sig}`)
  );
  expect(unlisted).toStrictEqual([]);
});

const NOT_PRODUCTION = /\.test\.tsx?$|test-data\/|test-support\/|testing\.ts$/;
const HARD_SKIP = /if \(\w+\.startsWith\("(apps\/[^"]+)"\)\) \{\s*continue;/g;

test("exemptions: a gate test skips a production folder only through isExempt", () => {
  expect([
    ...'if (file.startsWith("apps/x/")) {\n continue;'.matchAll(HARD_SKIP),
  ]).toHaveLength(1);
  const hard = SHAPE_GATES().flatMap((file) =>
    [
      ...readFileSync(join(LIFE_CODE_DIR, file), "utf8").matchAll(HARD_SKIP),
    ].map((m) => `${file}: ${m[1]}`)
  );
  expect(hard).toStrictEqual([]);
});

/** Whether a gate's file (`scripts/gates/<gate>.test.ts` or `.ts`) skips through `isExempt("<gate>"`. */
const isReadByGate = (gate: string) =>
  [`${gate}.test.ts`, `${gate}.ts`]
    .map((name) => join(LIFE_CODE_DIR, "scripts/gates", name))
    .some(
      (f) =>
        existsSync(f) && readFileSync(f, "utf8").includes(`isExempt("${gate}"`)
    );

test("exemptions: every row is still used (its path exists, its gate reads it, its match is still there)", () => {
  const unused = readExemptions().filter((r) => {
    const at = join(LIFE_CODE_DIR, r.path);
    if (!existsSync(at)) {
      return true;
    }
    if (r.path.endsWith("/")) {
      return !isReadByGate(r.gate);
    }
    const text = readFileSync(at, "utf8");
    if (r.gate === "fallow") {
      const config = fallowAllowancesOf(text);
      const held = [
        ...config.ignoreBinaries,
        ...config.ignoreDependencies,
        ...config.ignorePatterns,
        ...config.ignoreUnresolvedImports,
        ...Object.entries(config.boundaries).flatMap(([from, allow]) =>
          allow.map((to) => `${from}->${to}`)
        ),
      ];
      return !held.includes(r.match ?? "");
    }
    if (r.match !== undefined && r.match !== "") {
      return !normSql(text).includes(normSql(r.match));
    }
    return !isReadByGate(r.gate);
  });
  expect(unused.map((r) => `${r.gate} ${r.path}`)).toStrictEqual([]);
});

describe("hygiene regressions", () => {
  it("lint-permanent-allowances: the lint config switches off and lists exactly the lint allowances' rules", async () => {
    // regression case: lint-permanent-allowances
    const table = z.record(z.string(), z.record(z.string(), z.string()));
    const readTable = async (path: string) =>
      table.parse(JSON.parse(await Bun.file(join(LIFE_CODE_DIR, path)).text()));
    const lint = await readTable("scripts/gates/lint-allowances.json");
    const permanent: Record<
      "fallow" | "lint listed" | "lint off",
      Record<string, string>
    > = {
      fallow:
        (await readTable("scripts/gates/permanent-allowances.json")).fallow ??
        {},
      "lint listed": lint.listed ?? {},
      "lint off": lint.off ?? {},
    };
    const temporary = readExemptions();
    // The effective config, as bun lint resolves it for an ordinary server file.
    const printed = execSyncResult(
      ["bun", "lint", "--print-config", "apps/server/src/x.ts"],
      {
        cwd: LIFE_CODE_DIR,
      }
    ).stdout;
    const { rules } = z
      .object({ rules: z.record(z.string(), z.unknown()) })
      .parse(JSON.parse(printed.slice(printed.indexOf("{"))));
    const levelOf = (rule: string): unknown => {
      const value = rules[rule];
      return Array.isArray(value) ? value[0] : value;
    };
    for (const rule of Object.keys(permanent["lint off"])) {
      expect([rule, levelOf(rule)]).toStrictEqual([rule, "allow"]);
    }
    for (const rule of Object.keys(permanent["lint listed"]).filter(
      (r) => !r.startsWith("life/")
    )) {
      expect([rule, levelOf(rule)]).toStrictEqual([rule, "warn"]);
    }
    const listedElsewhere = Object.keys(rules).filter(
      (rule) => levelOf(rule) === "warn" && !(rule in permanent["lint listed"])
    );
    expect(listedElsewhere).toStrictEqual([]);
    const binaries = fallowAllowancesOf(
      await Bun.file(join(LIFE_CODE_DIR, ".fallowrc.json")).text()
    ).ignoreBinaries;
    expect(binaries.toSorted((a, b) => a.localeCompare(b))).toStrictEqual(
      [
        ...Object.keys(permanent.fallow),
        ...temporary
          .filter(
            (r) => r.gate === "fallow" && binaries.includes(r.match ?? "")
          )
          .map((r) => r.match ?? ""),
      ].toSorted((a, b) => a.localeCompare(b))
    );
    for (const [gate, reasons] of Object.entries(permanent)) {
      expect(
        Object.values(reasons).every((reason) => reason.trim().length > 0)
      ).toBe(true);
      expect(
        temporary.filter(
          (r) => r.gate === gate && r.match !== undefined && r.match in reasons
        )
      ).toStrictEqual([]);
    }
  });
});
