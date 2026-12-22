import { expect, it } from "bun:test";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { gitOut } from "../../apps/server/src/core/git";
import { testWorkspace } from "../shared/test-workspace";
import { readRenames } from "./check-scope";
import { coverageOf, movedRulesOf } from "./moved-rules";

const configOf = (zoneOfRule: string, strict: string[], windows: string) => {
  const texts: Record<string, string> = {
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
  git("add", ".");
  expect([...readRenames(ws.path, "HEAD")]).toStrictEqual([
    ["to/moved.ts", "moved.ts"],
  ]);
});
