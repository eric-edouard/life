import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "android") {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTs(full));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

const SCRIPT_FILES = () => [
  ...walkTs(join(ROOT, "scripts")),
  ...walkTs(join(ROOT, "apps/voice/scripts")),
  ...walkTs(join(ROOT, "apps/voice/apps/server/scripts")),
  ...walkTs(join(ROOT, "apps/voice/apps/stt-bench/src")),
];

const ARGV_EXEMPT = new Set([
  "scripts/eval-matters.ts",
  "scripts/heavy-lane.ts",
  "scripts/script-cli.ts",
]);

const SPAWN_SYNC_EXEMPT = new Set([
  "scripts/run-step.ts",
  "scripts/script-cli.ts",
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
const DSYMS_ARCHIVE_IMPORT =
  /import\s*\{[^}]*\barchive\b[^}]*\}\s*from\s*["'][^"']*dsyms["']/;
const ARCHIVE_CALL = /\barchive\s*\(/;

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
    if (rel !== "scripts/simulator.ts" && SIMCTL.test(text)) {
      simctl.push(rel);
    }
  }
  return { bunShell, handArgv, simctl, spawnSync };
}

test("script-helpers-gates: scripts use parseArgs/parseScriptArgs, execOk/exec/git, and scripts/simulator.ts alone calls simctl", () => {
  const files: [string, string][] = SCRIPT_FILES().map((f) => [
    f.slice(ROOT.length + 1),
    readFileSync(f, "utf8"),
  ]);
  expect(scriptHelperViolationsOf(files)).toEqual({
    bunShell: [],
    handArgv: [],
    simctl: [],
    spawnSync: [],
  });

  // Rejecting cases for every rule.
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
  const releaseScripts = [
    "apps/voice/scripts/install-phone.ts",
    "scripts/install-phone-ota.ts",
    "scripts/testflight.ts",
  ];
  for (const rel of releaseScripts) {
    const text = readFileSync(join(ROOT, rel), "utf8");
    expect(text, `${rel} imports dsyms archive`).toMatch(DSYMS_ARCHIVE_IMPORT);
    expect(text, `${rel} calls archive(...)`).toMatch(ARCHIVE_CALL);
  }
  expect(
    readFileSync(join(ROOT, "apps/voice/scripts/install-phone.ts"), "utf8")
  ).not.toContain(".claude/worktrees/install-build");

  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };
  const releasing = readFileSync(join(ROOT, "docs/releasing.md"), "utf8");
  const phoneScripts = Object.keys(pkg.scripts).filter((k) =>
    k.startsWith("install:phone")
  );
  expect(phoneScripts.length).toBeGreaterThanOrEqual(4);
  for (const name of phoneScripts) {
    expect(releasing, `docs/releasing.md documents ${name}`).toContain(name);
  }
});
