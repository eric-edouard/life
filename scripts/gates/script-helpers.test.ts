import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

const ARGV_EXEMPT = new Set([
  "scripts/gates/heavy-lane.ts",
  "scripts/shared/script-cli.ts",
]);
const SPAWN_SYNC_EXEMPT = new Set([
  "scripts/gates/run-step.ts",
  "scripts/shared/script-cli.ts",
]);
const BUN_SHELL =
  /\bBun\.\$|import\s*\{[^}]*[\s{,]\$(?=[\s,}])[^}]*\}\s*from\s*["']bun["']/;
const SPAWN_SYNC = /\bBun\.spawnSync\b/;
const SIMCTL = /\bsimctl\b/;
const PROCESS_ARGV = /\bprocess\.argv\b/;
const HAND_ARGV =
  /\bprocess\.argv(?:\s*\[\s*\d|\s*\.\s*(?:includes|indexOf|find|filter|map|at)\b)/;
const USES_PARSE_ARGS =
  /\bparseScriptArgs\b|\bparseArgsOrThrow\b|import\s*\{[^}]*\bparseArgs\b[^}]*\}\s*from\s*["']node:util["']/;
const DSYMS_IMPORT =
  /import\s*\{[^}]*\barchive\b[^}]*\}\s*from\s*["'][^"']*dsyms["']/;
const DSYMS_CALL = /\barchive\s*\(/;

function scriptHelperViolationsOf(files: [string, string][]) {
  const handArgv: string[] = [];
  const bunShell: string[] = [];
  const spawnSync: string[] = [];
  const simctl: string[] = [];
  for (const [rel, text] of files) {
    if (
      !ARGV_EXEMPT.has(rel) &&
      PROCESS_ARGV.test(text) &&
      (!USES_PARSE_ARGS.test(text) || HAND_ARGV.test(text))
    ) {
      handArgv.push(rel);
    }
    if (BUN_SHELL.test(text)) {
      bunShell.push(rel);
    }
    if (!SPAWN_SYNC_EXEMPT.has(rel) && SPAWN_SYNC.test(text)) {
      spawnSync.push(rel);
    }
    if (rel !== "scripts/e2e/simulator.ts" && SIMCTL.test(text)) {
      simctl.push(rel);
    }
  }
  return { bunShell, handArgv, simctl, spawnSync };
}

test("script-helpers-gates: scripts use parseArgs/parseScriptArgs, execOk/exec/git, and scripts/e2e/simulator.ts alone calls simctl", () => {
  const dirs = [
    "scripts",
    "apps/voice/scripts",
    "apps/voice/apps/server/scripts",
    "apps/voice/apps/stt-bench/src",
  ];
  const files = repoFiles(LIFE_CODE_DIR, dirs, [".ts"])
    .filter((f) => !f.endsWith(".test.ts"))
    .map((f): [string, string] => [
      f,
      readFileSync(join(LIFE_CODE_DIR, f), "utf8"),
    ]);
  expect(scriptHelperViolationsOf(files)).toEqual({
    bunShell: [],
    handArgv: [],
    simctl: [],
    spawnSync: [],
  });
  expect(
    scriptHelperViolationsOf([
      ["scripts/fake-argv.ts", "const x = process.argv[2];"],
      ["scripts/fake-shell.ts", 'import { $ } from "bun"; await $`echo hi`;'],
      ["scripts/fake-sync.ts", 'Bun.spawnSync(["echo", "hi"]);'],
      ["scripts/fake-sim.ts", 'execOk(["xcrun", "simctl", "boot", id]);'],
    ])
  ).toEqual({
    bunShell: ["scripts/fake-shell.ts"],
    handArgv: ["scripts/fake-argv.ts"],
    simctl: ["scripts/fake-sim.ts"],
    spawnSync: ["scripts/fake-sync.ts"],
  });
});

test("phone-release-one-way: every phone release script archives dSYMs and every install:phone* script is documented in docs/releasing.md", () => {
  for (const rel of [
    "apps/voice/scripts/install-phone.ts",
    "scripts/release/install-phone-ota.ts",
    "scripts/release/testflight.ts",
  ]) {
    const text = readFileSync(join(LIFE_CODE_DIR, rel), "utf8");
    expect(text, `${rel} imports dsyms archive`).toMatch(DSYMS_IMPORT);
    expect(text, `${rel} calls archive(...)`).toMatch(DSYMS_CALL);
  }
  expect(
    readFileSync(
      join(LIFE_CODE_DIR, "apps/voice/scripts/install-phone.ts"),
      "utf8"
    )
  ).not.toContain(".claude/worktrees/install-build");
  const pkg = JSON.parse(
    readFileSync(join(LIFE_CODE_DIR, "package.json"), "utf8")
  ) as { scripts: Record<string, string> };
  const releasing = readFileSync(
    join(LIFE_CODE_DIR, "docs/releasing.md"),
    "utf8"
  );
  const phoneScripts = Object.keys(pkg.scripts).filter((k) =>
    k.startsWith("install:phone")
  );
  expect(phoneScripts.length).toBeGreaterThanOrEqual(4);
  for (const name of phoneScripts) {
    expect(releasing, `docs/releasing.md documents ${name}`).toContain(name);
  }
});
