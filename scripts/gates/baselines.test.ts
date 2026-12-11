import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import type { ReadAt } from "./baselines";
import {
  baselineRisesOf,
  biomeOffsOf,
  CODE_TABLES,
  datedProblemsOf,
  isZoneSplit,
  NOT_RATCHETS,
  risesOf,
  tableOf,
} from "./baselines";

const nowhere = () => false;

test("baselines: a cap up, a new key, a new set item fail; a drop passes", () => {
  // regression case: baselines-never-rise
  expect(risesOf({ a: 5 }, { a: 6 }, "T", nowhere)).toEqual([
    'T["a"] rose (5 -> 6)',
  ]);
  expect(risesOf({ a: 5 }, { a: 4 }, "T", nowhere)).toEqual([]);
  expect(risesOf({ a: 5 }, { a: 5, b: 1 }, "T", nowhere)).toEqual([
    'T gained "b"',
  ]);
  expect(risesOf(["x"], ["x", "y"], "S", nowhere)).toEqual(['S gained "y"']);
  expect(risesOf({ a: { n: 1 } }, { a: { n: 2 } }, "N", nowhere)).toEqual([
    'N["a"]["n"] rose (1 -> 2)',
  ]);
});

test("baselines: a moved path keeps its allowance only when the path is new and the total does not rise", () => {
  const isOld = (path: string) => path === "apps/old.ts";
  expect(
    risesOf({ "apps/old.ts": 3 }, { "apps/new.ts": 3 }, "T", isOld)
  ).toEqual([]);
  expect(
    risesOf({ "apps/old.ts": 3 }, { "apps/new.ts": 4 }, "T", isOld)
  ).toEqual(['T gained "apps/new.ts"']);
  // A path that existed at the base gains no allowance by being added.
  expect(
    risesOf(
      { "apps/a.ts": 3 },
      { "apps/a.ts": 1, "apps/old.ts": 1 },
      "T",
      isOld
    )
  ).toEqual(['T gained "apps/old.ts"']);
  expect(risesOf(["apps/old.ts:x"], ["apps/new.ts:x"], "S", isOld)).toEqual([]);
  // A rule-prefixed key (the Swift AST baseline) moves with its file too.
  expect(
    risesOf(
      { "rule:apps/old.ts:x": 1 },
      { "rule:apps/new.ts:x": 1 },
      "R",
      isOld
    )
  ).toStrictEqual([]);
});

const readerOf =
  (files: Record<string, { base?: string; head?: string }>): ReadAt =>
  (side, path) =>
    files[path]?.[side];

test("baselines: in-code tables, retiring, line caps, fallow, biome and the unaudited count", () => {
  const table = (body: string) =>
    `const CAPS: Record<string, number> = ${body};\n`;
  const [file] = CODE_TABLES.find(([, name]) => name === "CAPS") ?? [];
  const rises = (
    files: Record<string, { base?: string; head?: string }>,
    headFiles: string[] = []
  ) =>
    baselineRisesOf(
      readerOf(files),
      nowhere,
      () => headFiles,
      (args) => (args[0] === "listed" ? 2 : 0)
    );
  expect(
    rises({
      [String(file)]: {
        base: table('{ "a/b.ts": 2 }'),
        head: table('{ "a/b.ts": 3 }'),
      },
    })
  ).toEqual([`${file} CAPS["a/b.ts"] rose (2 -> 3)`]);
  // Bootstrap: a table the base lacks is not compared.
  expect(rises({ [String(file)]: { head: table('{ "a/b.ts": 3 }') } })).toEqual(
    []
  );
  const entry = (max: number) =>
    JSON.stringify([
      {
        args: ["old", "apps"],
        due: "2026-12-24",
        issue: 2872,
        max,
        until: "#2872 closes",
      },
    ]);
  expect(
    rises({ "scripts/gates/retiring.json": { base: entry(0), head: entry(1) } })
  ).toEqual(['scripts/gates/retiring.json["#2872 old"] rose (0 -> 1)']);
  // A new entry lists uses the base already had: its max may not exceed them.
  const list = (pattern: string, max: number) =>
    JSON.stringify([
      {
        args: [pattern, "apps"],
        due: "2026-12-24",
        issue: 2872,
        max,
        until: "#2872 closes",
      },
    ]);
  expect(
    rises({
      "scripts/gates/retiring.json": { base: "[]", head: list("listed", 2) },
    })
  ).toEqual([]);
  expect(
    rises({
      "scripts/gates/retiring.json": { base: "[]", head: list("fresh", 1) },
    })
  ).toEqual([
    "scripts/gates/retiring.json lists #2872 fresh with max 1, above its 0 uses at the base",
  ]);
  const caps = {
    "scripts/gates/line-caps.json": { base: '{"apps/x/": 10}', head: "{}" },
  };
  expect(rises(caps, ["apps/x/a.ts"])).toEqual([
    'scripts/gates/line-caps.json removed the cap on "apps/x/" while its files remain',
  ]);
  expect(rises(caps, [])).toEqual([]);
  const fallow = (deps: string[]) =>
    JSON.stringify({ ignoreDependencies: deps });
  expect(
    rises({
      ".fallowrc.json": { base: fallow(["a"]), head: fallow(["a", "b"]) },
    })
  ).toEqual([
    ".fallowrc.json gained b without its exemptions.json row (gate fallow)",
  ]);
  const row = JSON.stringify([
    {
      due: "2026-12-31",
      gate: "fallow",
      issue: 3005,
      match: "b",
      path: ".fallowrc.json",
      reason: "r",
    },
  ]);
  expect(
    rises({
      ".fallowrc.json": { base: fallow(["a"]), head: fallow(["a", "b"]) },
      "scripts/gates/exemptions.json": { base: row, head: row },
    })
  ).toEqual([]);
  const biome = (rules: object) =>
    JSON.stringify({ overrides: [{ includes: ["x/**"], linter: { rules } }] });
  expect(biomeOffsOf(biome({ style: { noA: "off", noB: "error" } }))).toEqual([
    "x/** style/noA",
  ]);
  expect(
    rises({
      "biome.json": { base: biome({}), head: biome({ style: { noA: "off" } }) },
    })
  ).toEqual([
    "biome.json switched off x/** style/noA without its exemptions.json row (gate biome)",
  ]);
  // regression case: baselines-move-keeps-allowance
  const biomeAt = (path: string) =>
    JSON.stringify({
      overrides: [
        { includes: [path], linter: { rules: { style: { noA: "off" } } } },
      ],
    });
  expect(
    rises({
      "biome.json": { base: biomeAt("x/old.ts"), head: biomeAt("x/new.ts") },
    })
  ).toEqual([]);
  expect(
    rises(
      {
        "biome.json": { base: biomeAt("x/old.ts"), head: biomeAt("x/new.ts") },
      },
      ["x/old.ts"]
    )
  ).toEqual([
    "biome.json switched off x/new.ts style/noA without its exemptions.json row (gate biome)",
  ]);
  expect(
    isZoneSplit(
      { a: [], host: ["a"] },
      { "a-1": [], host: ["a-1"] },
      "host",
      "a-1"
    )
  ).toBe(true);
  expect(
    isZoneSplit(
      { a: [], b: [], host: ["a"] },
      { a: [], b: [], host: ["a", "b"] },
      "host",
      "b"
    )
  ).toBe(false);
  const drift = (n: number) =>
    JSON.stringify(
      Array.from({ length: n }, () => ({ ruling: "round-1-unaudited: x" }))
    );
  expect(
    rises({
      "scripts/gates/approved-drift.json": { base: drift(2), head: drift(3) },
    })
  ).toEqual([
    "scripts/gates/approved-drift.json round-1-unaudited lines rose (2 -> 3)",
  ]);
});

test("baselines: a past-due entry with uses left, a past-due exemption and a closed issue fail", () => {
  // regression case: retiring-entry-past-due-fails
  const retiring = (max: number) =>
    JSON.stringify([
      {
        args: ["old", "apps"],
        due: "2026-12-24",
        issue: 2872,
        max,
        until: "#2872 closes",
      },
    ]);
  const read = (max: number) =>
    readerOf({ "scripts/gates/retiring.json": { head: retiring(max) } });
  const open = () => "open" as const;
  expect(datedProblemsOf(read(1), "2026-12-25", open)).toEqual([
    "scripts/gates/retiring.json: #2872 old is past due (2026-12-24) with 1 uses left",
  ]);
  expect(datedProblemsOf(read(0), "2026-12-25", open)).toEqual([]);
  expect(datedProblemsOf(read(1), "2026-12-24", open)).toEqual([]);
  expect(datedProblemsOf(read(1), "2026-12-20", () => "closed")).toEqual([
    "#2872 is closed but rows in scripts/gates/exemptions.json or scripts/gates/retiring.json still name it",
  ]);
  expect(datedProblemsOf(read(1), "2026-12-20", () => "unread")).toEqual([]);
});

test("baselines: tableOf reads Sets, Maps, templates and nested tables", () => {
  const text =
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a gate test's source text, templates included.
    'const A = `${APP}/x`;\nconst KNOWN = new Set(["b", `${A}/y`]);\nconst N: Record<string, number> = { "k": 1 };';
  expect(tableOf(text, "KNOWN")).toEqual(["A/y", "b"]);
  expect(tableOf(text, "N")).toEqual({ k: 1 });
  expect(tableOf(text, "MISSING")).toBeUndefined();
});

test("baselines: every registered table reads, and every ratchet-named table is registered", () => {
  for (const [file, name] of CODE_TABLES) {
    expect(
      tableOf(readFileSync(join(LIFE_CODE_DIR, file), "utf8"), name),
      `${file} ${name}`
    ).toBeDefined();
  }
  const registered = new Set(
    CODE_TABLES.map(([file, name]) => `${file} ${name}`)
  );
  const unregistered = repoFiles(
    LIFE_CODE_DIR,
    ["scripts"],
    [".test.ts"]
  ).flatMap((file) =>
    [
      ...readFileSync(join(LIFE_CODE_DIR, file), "utf8").matchAll(
        /^(?:export )?const ([A-Z_]*(?:CAPS|BASELINE|EXEMPT\w*|EXCEPTIONS|KNOWN\w*))\b/gm
      ),
    ]
      .map((m) => `${file} ${m[1]}`)
      .filter((key) => !(registered.has(key) || key in NOT_RATCHETS))
  );
  expect(unregistered).toEqual([]);
});

test("baselines: moved control symbols retain their allowance, new or increased symbols fail", () => {
  const path = "docs/design/control-exceptions.json";
  const row = {
    count: 1,
    detail: "icon",
    file: "before.swift",
    rule: "system symbol",
    view: "Field",
  };
  const changes = (head: (typeof row)[]) =>
    baselineRisesOf(
      readerOf({
        [path]: { base: JSON.stringify([row]), head: JSON.stringify(head) },
      }),
      nowhere,
      () => [],
      () => 0
    );
  expect(changes([{ ...row, file: "after.swift" }])).toEqual([]);
  expect(changes([{ ...row, count: 2 }])).toHaveLength(1);
  expect(changes([{ ...row, detail: "other" }])).toHaveLength(1);
  expect(changes([])).toEqual([]);
});
