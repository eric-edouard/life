import { expect, it } from "bun:test";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { gitOut } from "../../apps/server/src/core/git";
import { testWorkspace } from "../shared/test-workspace";
import { readRenames } from "./check-scope";
import { coverageOf, movedRulesOf, requireTracked } from "./moved-rules";
import { lintMatchersOf } from "./path-config";

const configOf = (
  zoneOfRule: string,
  strict: string[],
  windows: string,
  more: Record<string, string> = {}
) => {
  const texts: Record<string, string> = {
    ...more,
    ".fallowrc.json": JSON.stringify({
      boundaries: {
        rules: [],
        zones: [
          { name: "memory-tests", patterns: ["apps/memory/**/*.test.ts"] },
          { name: "memory-reads", patterns: ["apps/memory/reads/**"] },
          { name: "memory-lookups", patterns: ["apps/memory/lookups/**"] },
        ],
      },
    }),
    ".work-on-code.json": JSON.stringify({ strict }),
    "rules/fallow/life.json": JSON.stringify({
      rules: [
        {
          exclude: ["**/*.test.ts"],
          id: "read-effects",
          zones: ["memory-reads", zoneOfRule],
        },
        { files: ["apps/**"], id: "clock" },
      ],
    }),
    "scripts/gates/hosted-plan.ts": `const WINDOWS_PATHS = /^apps\\/memory\\/${windows}\\//u;`,
  };
  return coverageOf((path) => texts[path], Object.keys(texts).concat("apps/x"));
};
const was = "apps/memory/reads/words.ts";
const now = "apps/memory/lookups/words.ts";
const before = configOf("memory-reads", ["apps/memory/reads/**"], "reads");

it("moved-rules: a move that loses a zone rule, a strict glob and a check pattern names all three", (): void => {
  expect(
    movedRulesOf(
      new Map([[now, was]]),
      before,
      configOf("memory-reads", ["apps/memory/**", `!${now}`], "reads")
    )
  ).toStrictEqual([
    {
      from: was,
      gained: [],
      lost: [
        ".work-on-code.json strict",
        "rules/fallow/life.json read-effects",
        "scripts/gates/hosted-plan.ts WINDOWS_PATHS",
      ],
      to: now,
      zones: ["memory-reads", "memory-lookups"],
    },
  ]);
});

it("moved-rules: a move whose configuration followed it loses nothing", (): void => {
  const [moved] = movedRulesOf(
    new Map([[now, was]]),
    before,
    configOf("memory-lookups", ["apps/memory/lookups/**"], "lookups")
  );
  expect(moved).toMatchObject({ gained: [], lost: [] });
});

const lintOf = (sendDoor: string) => ({
  "oxlint.config.ts": `const TESTS = "**/*.test.ts";
export default {
  overrides: [
    { files: ["apps/**"], rules: { "no-crypto": ["error", {}] } },
    { files: ["apps/memory/lookups/**"], rules: { "no-crypto": "off", "preset/rule": "off" } },
    ...lifeRule("no-epoch-date", ["apps/**"], []),
    ...lifeRule("send-door", ["apps/memory/${sendDoor}/**"]),
  ],
};`,
});
const lostWith = (
  is: Record<string, string>,
  then: Record<string, string>,
  [to, from] = [now, was]
) =>
  movedRulesOf(
    new Map([[to, from]]),
    configOf("memory-lookups", ["apps/**"], "", is),
    configOf("memory-lookups", ["apps/**"], "", then)
  )[0]?.lost;

it("moved-rules: under a broad lint glob, a file that loses one narrow rule names that rule alone", (): void => {
  expect(lostWith(lintOf("reads"), lintOf("reads"))).toStrictEqual([
    "oxlint.config.ts life/send-door",
    "oxlint.config.ts no-crypto",
    "oxlint.config.ts preset/rule",
  ]);
  // The rule that followed the file is not lost; the ones the new folder is switched off for still are.
  expect(lostWith(lintOf("reads"), lintOf("lookups"))).toStrictEqual([
    "oxlint.config.ts no-crypto",
    "oxlint.config.ts preset/rule",
  ]);
  // A rule's exception takes the file out: tests are off by default.
  expect(
    lostWith(lintOf("reads"), lintOf("reads"), [
      "apps/memory/reads/words.test.ts",
      was,
    ])
  ).toContain("oxlint.config.ts life/send-door");
});

it("moved-rules: a lint override it cannot read throws instead of looking clean", (): void => {
  const overridesOf = (item: string) =>
    `export default { overrides: [${item}] };`;
  for (const item of [
    '...otherRule("x", ["apps/**"])',
    '{ files: SOME, rules: { a: "error" } }',
    '{ files: ["apps/**"], rules: SOME }',
    '{ files: ["apps/**"], rules: { ...SOME } }',
  ]) {
    expect(() => lintMatchersOf(overridesOf(item))).toThrow("cannot read");
  }
  expect(() => lintMatchersOf("export default {};")).toThrow("cannot read");
});

it("moved-rules: a gate's JSON row is judged alone, so a broad row cannot hide a narrow one lost", (): void => {
  const rowsOf = (...folders: string[]) => ({
    "scripts/gates/retiring.json": JSON.stringify([
      { args: ["old", "apps/"], until: "all" },
      { args: ["narrow", ...folders], until: "some" },
    ]),
  });
  expect(
    lostWith(rowsOf("apps/memory/reads"), rowsOf("apps/memory/reads"))
  ).toStrictEqual(["scripts/gates/retiring.json args narrow until some"]);
  // The row keeps its name when a path is added to it.
  expect(
    lostWith(
      rowsOf("apps/memory/reads"),
      rowsOf("apps/memory/reads", "apps/memory/lookups")
    )
  ).toStrictEqual([]);
});

it("moved-rules: a `**/` pattern counts, and a file that leaves every zone lost its own", (): void => {
  const support = {
    "scripts/gates/g.ts": 'const SUPPORT = ["**/test-support/**"];',
  };
  expect(
    lostWith(support, support, ["apps/x/a.ts", "apps/x/test-support/a.ts"])
  ).toStrictEqual(["scripts/gates/g.ts SUPPORT"]);
  expect(lostWith({}, {}, ["apps/odd/words.ts", was])).toStrictEqual([
    ".fallowrc.json zone memory-reads",
    "rules/fallow/life.json read-effects",
  ]);
});

it("moved-rules: git's renames are read new to old; an added or edited file is none", (): void => {
  using ws = testWorkspace();
  const write = (path: string, text: string) => {
    writeFileSync(join(ws.path, path), text);
  };
  const git = (...args: string[]) =>
    gitOut(ws.path, [
      "-c",
      "user.name=made-up",
      "-c",
      "user.email=made-up@example.test",
      ...args,
    ]);
  const body = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
  git("init", "-q");
  write("moved.ts", body);
  write("edited.ts", "one");
  git("add", ".");
  git("commit", "-qm", "base");
  mkdirSync(join(ws.path, "to"));
  renameSync(join(ws.path, "moved.ts"), join(ws.path, "to/moved.ts"));
  write("to/moved.ts", `import "./x";\n${body}`);
  write("edited.ts", "two");
  write("added.ts", "new");
  // A plain `mv` is no move to git yet: it is refused, never read as nothing moved.
  expect(() => {
    requireTracked(ws.path);
  }).toThrow("added.ts, to/moved.ts");
  git("add", ".");
  requireTracked(ws.path);
  expect([...readRenames(ws.path, "HEAD")]).toStrictEqual([
    ["to/moved.ts", "moved.ts"],
  ]);
});
