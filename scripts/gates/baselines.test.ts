import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { gitOut, repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import { testWorkspace } from "../shared/test-workspace";
import type { ReadAt } from "./baselines";
import {
  baseInventoryOf,
  baselineRisesOf,
  checkBaselinesMerge,
  CODE_TABLES,
  datedProblemsOf,
  NOT_RATCHETS,
  RISE_NEEDS_OWNER,
  risesOf,
  tableOf,
} from "./baselines";
import { canRaiseBaselines } from "./check-scope";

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
  // A folder-keyed group moves when every file under it is new, never when one existed or the total rises.
  const isOldFile = (path: string) =>
    path === "apps/a/x.ts" || path === "apps/b";
  expect(
    risesOf(
      { "apps/a:take": { "apps/a/x.ts": 1 } },
      { "apps/b:take": { "apps/b/x.ts": 1 } },
      "W",
      isOldFile
    )
  ).toStrictEqual([]);
  expect(
    risesOf(
      { "apps/a:take": { "apps/a/x.ts": 1 } },
      { "apps/b:take": { "apps/a/x.ts": 1 } },
      "W",
      isOldFile
    )
  ).toStrictEqual(['W gained "apps/b:take"']);
  expect(
    risesOf(
      { "apps/a:take": { "apps/a/x.ts": 1 } },
      { "apps/b:take": { "apps/b/x.ts": 2 } },
      "W",
      isOldFile
    )
  ).toStrictEqual(['W gained "apps/b:take"']);
  // A rule-prefixed key (the Swift AST baseline) moves with its file too.
  expect(
    risesOf(
      { "rule:apps/old.ts:x": 1 },
      { "rule:apps/new.ts:x": 1 },
      "R",
      isOld
    )
  ).toStrictEqual([]);
  // A renamed folder keeps its allowance too (a folder has no extension but two slashes).
  expect(
    risesOf(
      { "apps/server/src/memory/corrections:shallow-directory": 1 },
      { "apps/server/src/memory/fixes:shallow-directory": 1 },
      "F",
      () => false
    )
  ).toStrictEqual([]);
});

const readerOf =
  (files: Record<string, { base?: string; head?: string }>): ReadAt =>
  (side, path) =>
    files[path]?.[side];

test("baselines: in-code tables, retiring, line caps, fallow, lint and the unaudited count", () => {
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
      (args) => (args[0] === "listed" ? 2 : 0),
      () => new Map()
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
    rises({
      "scripts/gates/retiring.json": { base: entry(0), head: entry(1) },
    })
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
  // A lint suppression may only fall; a moved file keeps its count. Switching a rule off or listing it needs a key the
  // lint allowances table may not gain.
  const suppressions = (path: string, count: number) =>
    JSON.stringify({
      [path]: { "typescript/no-floating-promises": { count } },
    });
  const SUPPRESSIONS = "scripts/gates/lint-suppressions.json";
  expect(
    rises({
      [SUPPRESSIONS]: {
        base: suppressions("x/a.ts", 1),
        head: suppressions("x/a.ts", 2),
      },
    })
  ).toEqual([
    `${SUPPRESSIONS}["x/a.ts"]["typescript/no-floating-promises"]["count"] rose (1 -> 2)`,
  ]);
  // regression case: baselines-move-keeps-allowance
  expect(
    rises({
      [SUPPRESSIONS]: {
        base: suppressions("x/old.ts", 1),
        head: suppressions("x/new.ts", 1),
      },
    })
  ).toEqual([]);
  const allowances = (listed: Record<string, string>) =>
    JSON.stringify({ listed, off: {} });
  const ALLOWANCES = "scripts/gates/lint-allowances.json";
  expect(
    rises({
      [ALLOWANCES]: {
        base: allowances({}),
        head: allowances({ "typescript/no-floating-promises": "style" }),
      },
    })
  ).toEqual([
    `${ALLOWANCES}["listed"] gained "typescript/no-floating-promises"`,
  ]);
  // A rule id holds a slash but is no path: a fix elsewhere never pays for a new rule key (swaps keep the total).
  expect(
    rises({
      [ALLOWANCES]: {
        base: allowances({ "unicorn/x": "style" }),
        head: allowances({ "typescript/no-floating-promises": "style" }),
      },
    })
  ).toEqual([
    `${ALLOWANCES}["listed"] gained "typescript/no-floating-promises"`,
  ]);
  expect(
    rises({
      [SUPPRESSIONS]: {
        base: JSON.stringify({ "x/a.ts": { "unicorn/x": { count: 2 } } }),
        head: JSON.stringify({
          "x/a.ts": {
            "life/no-tools-in-model-calls": { count: 1 },
            "unicorn/x": { count: 1 },
          },
        }),
      },
    })
  ).toEqual([
    `${SUPPRESSIONS}["x/a.ts"] gained "life/no-tools-in-model-calls"`,
  ]);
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

  // Sharded lint-suppressions: rises fail, cross-shard moves preserve allowance, legacy->sharded works, duplicates fail.
  const shardA = "scripts/gates/lint-suppressions/apps-server-host.json";
  const shardB = "scripts/gates/lint-suppressions/apps-server-memory.json";
  expect(
    rises(
      {
        [shardA]: {
          base: suppressions("apps/server/src/host/a.ts", 1),
          head: suppressions("apps/server/src/host/a.ts", 2),
        },
      },
      [shardA]
    )
  ).toEqual([
    'scripts/gates/lint-suppressions["apps/server/src/host/a.ts"]["typescript/no-floating-promises"]["count"] rose (1 -> 2)',
  ]);
  expect(
    rises(
      {
        [shardA]: {
          base: suppressions("apps/server/src/host/old.ts", 1),
          head: "{}",
        },
        [shardB]: {
          base: "{}",
          head: suppressions("apps/server/src/memory/new.ts", 1),
        },
      },
      [shardA, shardB]
    )
  ).toEqual([]);
  expect(
    rises(
      {
        [SUPPRESSIONS]: {
          base: suppressions("apps/server/src/host/a.ts", 1),
        },
        [shardA]: {
          head: suppressions("apps/server/src/host/a.ts", 1),
        },
      },
      [shardA]
    )
  ).toEqual([]);
  expect(
    rises(
      {
        [shardA]: { head: suppressions("apps/server/src/host/a.ts", 1) },
        [shardB]: { head: suppressions("apps/server/src/host/a.ts", 1) },
      },
      [shardA, shardB]
    )
  ).toEqual([
    `scripts/gates/lint-suppressions: duplicate key "apps/server/src/host/a.ts" in ${shardA} and ${shardB}`,
  ]);

  // Sharded approved-drift: unaudited rises fail across shards and legacy->sharded transitions.
  const driftShardA = "scripts/gates/approved-drift/const.json";
  const driftShardB = "scripts/gates/approved-drift/tool.json";
  expect(
    rises(
      {
        "scripts/gates/approved-drift.json": { base: drift(2) },
        [driftShardA]: { head: drift(2) },
        [driftShardB]: { head: drift(1) },
      },
      [driftShardA, driftShardB]
    )
  ).toEqual([
    "scripts/gates/approved-drift round-1-unaudited lines rose (2 -> 3)",
  ]);
});

test("baselines: existing past-due and closed-issue rows are listed; new past-due rows block", () => {
  // regression case: retiring-entry-past-due-fails
  const retiring = (max: number, due = "2026-12-24") =>
    JSON.stringify([
      {
        args: ["old", "apps"],
        due,
        issue: 2872,
        max,
        until: "#2872 closes",
      },
    ]);
  const read = (max: number, base?: string) =>
    readerOf({
      "scripts/gates/retiring.json": {
        base: base ?? retiring(max),
        head: retiring(max),
      },
    });
  expect(datedProblemsOf(read(1), "2026-12-25")).toEqual({
    blocking: [],
    listed: [
      "scripts/gates/retiring.json: #2872 old is past due (2026-12-24) with 1 uses left",
    ],
  });
  expect(datedProblemsOf(read(0), "2026-12-25")).toEqual({
    blocking: [],
    listed: [],
  });
  expect(datedProblemsOf(read(1), "2026-12-24")).toEqual({
    blocking: [],
    listed: [],
  });
  // A new row that is already past due against the base still blocks.
  expect(datedProblemsOf(read(1, "[]"), "2026-12-25")).toEqual({
    blocking: [
      "scripts/gates/retiring.json: #2872 old is past due (2026-12-24) with 1 uses left",
    ],
    listed: [],
  });
  // An issue-less retiring row is accepted and still checked by due date.
  const noIssue = JSON.stringify([
    { args: ["old", "apps"], due: "2026-12-24", max: 1, until: "cleanup" },
  ]);
  expect(
    datedProblemsOf(
      readerOf({
        "scripts/gates/retiring.json": { base: "[]", head: noIssue },
      }),
      "2026-12-25"
    )
  ).toEqual({
    blocking: [
      "scripts/gates/retiring.json: old is past due (2026-12-24) with 1 uses left",
    ],
    listed: [],
  });
  const exemptionRow = JSON.stringify([
    {
      due: "2026-12-10",
      gate: "whole-reads",
      path: "apps/x/",
      reason: "r",
    },
  ]);
  expect(
    datedProblemsOf(
      readerOf({
        "scripts/gates/exemptions.json": { base: "[]", head: exemptionRow },
      }),
      "2026-12-17"
    )
  ).toEqual({
    blocking: [
      "scripts/gates/exemptions.json: whole-reads apps/x/ is past due (2026-12-10)",
    ],
    listed: [],
  });
  expect(
    datedProblemsOf(
      readerOf({
        "scripts/gates/exemptions.json": {
          base: exemptionRow,
          head: exemptionRow,
        },
      }),
      "2026-12-17"
    )
  ).toEqual({
    blocking: [],
    listed: [
      "scripts/gates/exemptions.json: whole-reads apps/x/ is past due (2026-12-10)",
    ],
  });
});

test("baselines: tableOf reads Sets, Maps, RegExps, templates and nested tables", () => {
  const text = `const A = \`\${APP}/x\`;\nconst KNOWN = new Set(["b", \`\${A}/y\`]);\nconst N: Record<string, number> = { "k": 1 };\nconst RE = [/foo/, { p: /bar/u }];`;
  expect(tableOf(text, "KNOWN")).toEqual(["A/y", "b"]);
  expect(tableOf(text, "N")).toEqual({ k: 1 });
  expect(tableOf(text, "RE")).toEqual(["foo", { p: "bar" }]);
  expect(tableOf(text, "MISSING")).toBeUndefined();
});

test("baselines: tableOf skips comments, whose `;` or quote ends nothing", () => {
  const text =
    'const N = {\n  // the owner\'s yes; kept at 10\n  "a": 1, /* b; c */\n  "d": 2,\n};\nconst M = 3;';
  expect(tableOf(text, "N")).toEqual({ a: 1, d: 2 });
  expect(tableOf(text, "M")).toBe(3);
});

test("baselines: every registered table reads, and every ratchet-named table is registered", () => {
  for (const [file, name] of CODE_TABLES) {
    expect(
      tableOf(readFileSync(join(LIFE_CODE_DIR, file), "utf-8"), name),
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
      ...readFileSync(join(LIFE_CODE_DIR, file), "utf-8").matchAll(
        /^(?:export )?const ([A-Z_]*(?:CAPS|BASELINE|EXEMPT\w*|EXCEPTIONS|KNOWN\w*|TARGET_LIMITS))\b/gm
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
      () => 0,
      () => new Map()
    );
  expect(changes([{ ...row, file: "after.swift" }])).toEqual([]);
  expect(changes([{ ...row, count: 2 }])).toHaveLength(1);
  expect(changes([{ ...row, detail: "other" }])).toHaveLength(1);
  expect(changes([])).toEqual([]);
  // A renamed view keeps its allowance; a renamed view that also gains a symbol does not.
  expect(changes([{ ...row, file: "after.swift", view: "Box" }])).toEqual([]);
  expect(
    changes([
      { ...row, view: "Box" },
      { ...row, detail: "other", view: "Box" },
    ])
  ).toHaveLength(2);
  expect(changes([row, { ...row, view: "Box" }])).toHaveLength(1);
});

test("renaming the agent service SQL policy preserves the per-method ceiling", () => {
  const path = "scripts/gates/fallow-policy-baseline.json";
  const old = '{"x.ts:policy_violations:desk-sql:db.query":1}';
  const key = "x.ts:policy_violations:agent-service-sql:db.query";
  const base = baseInventoryOf(path, old);
  expect(risesOf(base, { [key]: 1 }, "policy", () => true)).toStrictEqual([]);
  expect(risesOf(base, { [key]: 2 }, "policy", () => true)).toHaveLength(1);
  expect(
    risesOf(base, { [key.replace("query", "run")]: 1 }, "policy", () => true)
  ).toHaveLength(1);
  expect(baseInventoryOf("other.json", old)).toStrictEqual(JSON.parse(old));
});

describe("the door understands a folder split", () => {
  // `reads` reaches `asks` and itself; `asks` and `sends` are beside it. Files move between folders, never in content.
  const zone = (name: string) => ({ name, patterns: [`apps/m/${name}/**`] });
  const baseFiles = [
    "apps/m/asks/a.ts",
    "apps/m/asks/b.ts",
    "apps/m/loose.ts",
    "apps/m/reads/r.ts",
    "apps/m/sends/s.ts",
  ];
  const zonesAtBase = [zone("asks"), zone("reads"), zone("sends")];
  const allowsAtBase = { asks: [], reads: ["asks"], sends: [] };
  type Zones = (ReturnType<typeof zone> & Record<string, unknown>)[];
  const config = (zones: Zones, allows: Record<string, string[]>) =>
    JSON.stringify({
      boundaries: {
        rules: Object.entries(allows).map(([from, allow]) => ({ allow, from })),
        zones,
      },
    });
  /** What the door says when `moves` (new path to old) and `added` files land with a `found` zone `reads` may import. */
  const risesFor = ({
    added = [],
    allows = {},
    moves = {},
    rows = [],
    zones = [zone("found"), ...zonesAtBase],
  }: {
    added?: string[];
    allows?: Record<string, string[]>;
    moves?: Record<string, string>;
    rows?: unknown[];
    zones?: Zones;
  }) => {
    const gone = new Set(Object.values(moves));
    return baselineRisesOf(
      readerOf({
        ".fallowrc.json": {
          base: config(zonesAtBase, allowsAtBase),
          head: config(zones, {
            ...allowsAtBase,
            found: [],
            reads: ["asks", "found"],
            ...allows,
          }),
        },
        "scripts/gates/exemptions.json": { head: JSON.stringify(rows) },
      }),
      (path) => baseFiles.includes(path),
      () => [
        ...baseFiles.filter((file) => !gone.has(file)),
        ...Object.keys(moves),
        ...added,
      ],
      () => 0,
      () => new Map(Object.entries(moves))
    );
  };
  const refused = (item: string) => [
    `.fallowrc.json gained ${item} without its exemptions.json row (gate fallow)`,
  ];
  const split = { "apps/m/found/a.ts": "apps/m/asks/a.ts" };

  // regression case: zone-split-opens-nothing
  test("zone-split: files from the importing zone and from zones it reached pass, their README aside", () => {
    expect(risesFor({ moves: split })).toStrictEqual([]);
    expect(
      risesFor({
        added: ["apps/m/found/README.md"],
        moves: { ...split, "apps/m/found/r.ts": "apps/m/reads/r.ts" },
      })
    ).toStrictEqual([]);
  });

  test("zone-split: a zone drawn around files that stay where they are passes by the same rule", () => {
    const drawn = (file: string) => [
      { name: "found", patterns: [file] },
      ...zonesAtBase,
    ];
    expect(risesFor({ zones: drawn("apps/m/asks/a.ts") })).toStrictEqual([]);
    expect(risesFor({ zones: drawn("apps/m/sends/s.ts") })).toStrictEqual(
      refused("reads->found")
    );
  });

  test("zone-split: a renamed zone passes for whoever reached the old one, and for no one else", () => {
    const renamed = {
      moves: {
        "apps/m/found/a.ts": "apps/m/asks/a.ts",
        "apps/m/found/b.ts": "apps/m/asks/b.ts",
      },
      zones: [zone("found"), zone("reads"), zone("sends")],
    };
    expect(risesFor(renamed)).toStrictEqual([]);
    expect(
      risesFor({ ...renamed, allows: { sends: ["found"] } })
    ).toStrictEqual(refused("sends->found"));
  });

  test.each([
    ["an empty new zone", {}],
    ["a new zone holding only a README", { added: ["apps/m/found/README.md"] }],
    [
      "one file from an unreachable zone among reachable ones",
      { moves: { ...split, "apps/m/found/s.ts": "apps/m/sends/s.ts" } },
    ],
    [
      "one new file among moved ones",
      { added: ["apps/m/found/new.ts"], moves: split },
    ],
    [
      "one new data file, since code can import it",
      { added: ["apps/m/found/new.json"], moves: split },
    ],
    [
      "a file no zone held at the base",
      { moves: { ...split, "apps/m/found/loose.ts": "apps/m/loose.ts" } },
    ],
    [
      "a zone whose files an earlier zone already takes",
      {
        moves: split,
        zones: [zone("asks"), { ...zone("asks"), name: "found" }],
      },
    ],
    [
      "a new zone with a pattern that matches nothing",
      {
        moves: split,
        zones: [
          {
            name: "found",
            patterns: ["apps/m/found/**", "./apps/m/sends/**"],
          },
          ...zonesAtBase,
        ],
      },
    ],
    [
      "a second entry of the same new zone, holding an unreachable file",
      {
        moves: split,
        zones: [
          { name: "found", patterns: ["apps/m/sends/**"] },
          zone("found"),
          ...zonesAtBase,
        ],
      },
    ],
    [
      "a new zone whose pattern says every file but one, which fallow reads as a name",
      {
        moves: split,
        zones: [
          zone("found"),
          { name: "odd", patterns: ["!apps/m/found/a.ts"] },
          ...zonesAtBase,
        ],
      },
    ],
    [
      "a new zone fallow reads from another root",
      {
        moves: split,
        zones: [{ ...zone("found"), root: "apps" }, ...zonesAtBase],
      },
    ],
    [
      "an earlier zone fallow fills by itself",
      {
        moves: split,
        zones: [zone("found"), { ...zone("asks"), autoDiscover: ["apps"] }],
      },
    ],
    ["a rule for a zone that is not defined", { zones: zonesAtBase }],
  ])("zone-split: refused, %s", (_, change) => {
    expect(risesFor(change)).toStrictEqual(refused("reads->found"));
  });

  test("zone-split: an existing zone gaining an allowance is refused, even beside a true split", () => {
    expect(
      risesFor({ allows: { asks: ["sends"] }, moves: split })
    ).toStrictEqual(refused("asks->sends"));
    // Emptied and refilled by moves, an existing zone is still not a new one.
    expect(
      risesFor({
        allows: { asks: ["sends"], reads: ["asks"] },
        moves: {
          "apps/m/reads/s.ts": "apps/m/sends/s.ts",
          "apps/m/sends/a.ts": "apps/m/asks/a.ts",
        },
        zones: zonesAtBase,
      })
    ).toStrictEqual(refused("asks->sends"));
  });

  test("zone-split: a refused zone still lands with its exemptions row", () => {
    const row = {
      due: "2026-12-31",
      gate: "fallow",
      issue: 1,
      match: "reads->found",
      path: ".fallowrc.json",
      reason: "made up",
    };
    expect(risesFor({ rows: [row] })).toStrictEqual([]);
  });

  test("zone-split: the door checks a PR that changes only fallow's zones, and skips one that cannot raise anything", () => {
    for (const file of [
      ".fallowrc.json",
      "scripts/gates/retiring.json",
      "apps/x/baseline.json",
    ]) {
      expect(canRaiseBaselines(["docs/a.md", file])).toBe(true);
    }
    expect(
      canRaiseBaselines(["docs/a.md", "scripts/gen/fallowrc.ts", "apps/x.ts"])
    ).toBe(false);
  });

  test("zone-split: the door reads the moves from git, on the merged tree", () => {
    using ws = testWorkspace();
    const put = (path: string, text: string) => {
      mkdirSync(dirname(join(ws.path, path)), { recursive: true });
      writeFileSync(join(ws.path, path), text);
    };
    const run = (...args: string[]) =>
      gitOut(ws.path, [
        "-c",
        "user.name=made-up",
        "-c",
        "user.email=made-up@example.test",
        ...args,
      ]);
    const commit = () => {
      run("add", "-A");
      run("commit", "-qm", "made up");
      return run("rev-parse", "HEAD");
    };
    const body = (name: string) =>
      Array.from(
        { length: 20 },
        (_, i) => `export const ${name}${i} = ${i};`
      ).join("\n");
    run("init", "-q");
    for (const file of baseFiles) {
      put(file, body(file.at(-4) ?? ""));
    }
    put(".fallowrc.json", config(zonesAtBase, allowsAtBase));
    const base = commit();
    const move = (from: string, to: string) => {
      rmSync(join(ws.path, from));
      put(to, `import "../x";\n${body(from.at(-4) ?? "")}`);
    };
    move("apps/m/asks/a.ts", "apps/m/found/a.ts");
    put(
      ".fallowrc.json",
      config([zone("found"), ...zonesAtBase], {
        ...allowsAtBase,
        found: [],
        reads: ["asks", "found"],
      })
    );
    expect(checkBaselinesMerge(base, commit(), ws.path)).toStrictEqual([]);
    move("apps/m/sends/s.ts", "apps/m/found/s.ts");
    expect(checkBaselinesMerge(base, commit(), ws.path)).toStrictEqual([
      ...refused("reads->found"),
      RISE_NEEDS_OWNER,
    ]);
    // A name git quotes is a file like any other: this one no zone reached.
    move("apps/m/found/s.ts", "apps/m/sends/s.ts");
    put("apps/m/found/hé.ts", "export const made = 1;");
    expect(checkBaselinesMerge(base, commit(), ws.path)).toStrictEqual([
      ...refused("reads->found"),
      RISE_NEEDS_OWNER,
    ]);
    // Git commits four times: slow on a loaded Mac.
  }, 30_000);
});
