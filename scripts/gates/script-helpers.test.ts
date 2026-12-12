import { describe, expect, test as it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { Glob, YAML } from "bun";
import { packageManager } from "../../package.json" with { type: "json" };
import { readCode } from "./gate-source.test";

const BUN_OVERRIDE = /"bun-(?:version(?:-file)?|download-url)":/u;
const BUN_PIN = /^bun@\d+\.\d+\.\d+$/u;

const ARGV_EXEMPT = new Set([
  "scripts/gates/heavy-lane.ts",
  "scripts/shared/script-cli.ts",
]);
const SPAWN_SYNC_EXEMPT = new Set([
  "scripts/gates/run-step.ts",
  "scripts/shared/script-cli.ts",
]);
const BUN_SHELL =
  /\bBun\.\$|import\s*\{[^}]*[\s{,]\$(?=[\s,}])[^}]*\}\s*from\s*["']bun["']/u;
const SPAWN_SYNC = /\bBun\.spawnSync\b/u;
const SIMCTL = /\bsimctl\b/u;
const PROCESS_ARGV = /\bprocess\.argv\b/u;
const HAND_ARGV =
  /\bprocess\.argv(?:\s*\[\s*\d|\s*\.\s*(?:includes|indexOf|find|filter|map|at)\b)/u;
const USES_PARSE_ARGS = /\bparseScriptArgs\b/u;
const DSYMS_IMPORT =
  /import\s*\{[^}]*\barchive\b[^}]*\}\s*from\s*["'][^"']*dsyms["']/u;
const RAW_PARSER = /import[\s\S]*?\bparseArgs\b[\s\S]*?from ["']node:util["']/u;
const EXPORT_META = /^export const meta/mu;
const SCRIPT_REFS =
  /(?:scripts|\.claude\/workflows)\/[\w./-]+\.(?:ts|js|sh)\b/gu;
const DSYMS_CALL = /\barchive\s*\(/u;

const scriptHelperViolationsOf = (files: [string, string][]) => {
  const handArgv: string[] = [];
  const bunShell: string[] = [];
  const rawParser: string[] = [];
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
    if (rel !== "scripts/shared/script-cli.ts" && RAW_PARSER.test(text)) {
      rawParser.push(rel);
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
  return { bunShell, handArgv, rawParser, simctl, spawnSync };
};

describe("script-helpers 1", () => {
  it("script-helpers-gates: scripts use parseArgs/parseScriptArgs, execOk/exec/git, and scripts/e2e/simulator.ts alone calls simctl", () => {
    const dirs = ["scripts", "scripts/voice", "apps/voice-server/scripts"];
    const files = repoFiles(LIFE_CODE_DIR, dirs, [".ts"])
      .filter((f) => !f.endsWith(".test.ts"))
      .map((f): [string, string] => [
        f,
        readFileSync(join(LIFE_CODE_DIR, f), "utf8"),
      ]);
    expect(scriptHelperViolationsOf(files)).toStrictEqual({
      bunShell: [],
      handArgv: [],
      rawParser: [],
      simctl: [],
      spawnSync: [],
    });
    expect(
      scriptHelperViolationsOf([
        [
          "scripts/fake-parser.ts",
          'import { parseArgs as raw } from "node:util"; raw({});',
        ],
        ["scripts/fake-argv.ts", "const x = process.argv[2];"],
        ["scripts/fake-shell.ts", 'import { $ } from "bun"; await $`echo hi`;'],
        ["scripts/fake-sync.ts", 'Bun.spawnSync(["echo", "hi"]);'],
        ["scripts/fake-sim.ts", 'execOk(["xcrun", "simctl", "boot", id]);'],
      ])
    ).toStrictEqual({
      bunShell: ["scripts/fake-shell.ts"],
      handArgv: ["scripts/fake-argv.ts"],
      rawParser: ["scripts/fake-parser.ts"],
      simctl: ["scripts/fake-sim.ts"],
      spawnSync: ["scripts/fake-sync.ts"],
    });
  });
});

describe("script-helpers 2", () => {
  it("phone-release-one-way: every phone release script archives dSYMs and every install:phone* script is documented in docs/releasing.md", () => {
    for (const rel of [
      "scripts/release/install-phone-usb.ts",
      "scripts/release/install-phone-ota.ts",
      "scripts/release/testflight.ts",
    ]) {
      const text = readFileSync(join(LIFE_CODE_DIR, rel), "utf8");
      expect(text, `${rel} imports dsyms archive`).toMatch(DSYMS_IMPORT);
      expect(text, `${rel} calls archive(...)`).toMatch(DSYMS_CALL);
    }
    expect(
      readFileSync(
        join(LIFE_CODE_DIR, "scripts/release/install-phone-usb.ts"),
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
    expect(phoneScripts).toStrictEqual(["install:phone"]);
    expect(releasing).toContain("install:phone");
  });
});

interface Schema {
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
}
const missingSchemaKeys = (schema: Schema): string[] => [
  ...(schema.required ?? []).filter((key) => !schema.properties?.[key]),
  ...Object.values(schema.properties ?? {}).flatMap(missingSchemaKeys),
  ...(schema.items ? missingSchemaKeys(schema.items) : []),
];
const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor;
type WorkflowRun = new (
  ...args: string[]
) => (...args: unknown[]) => Promise<unknown>;
const checkWorkflow = async (body: string): Promise<void> => {
  const schemas: Schema[] = [];
  const Constructor: WorkflowRun = AsyncFunction;
  const run = new Constructor(
    "args",
    "agent",
    "pipeline",
    "parallel",
    "phase",
    "log",
    body.replace(EXPORT_META, "const meta")
  );
  await run(
    { root: "/repo" },
    (_: string, opts?: { schema?: Schema }) => {
      if (opts?.schema) {
        schemas.push(opts.schema);
      }
      return Promise.resolve(undefined);
    },
    (
      items: unknown[],
      ...stages: ((value: unknown, item: unknown, i: number) => unknown)[]
    ) =>
      Promise.all(
        items.map((item, i) => {
          const next = (n: number, value: unknown): Promise<unknown> => {
            const stage = stages[n];
            return stage
              ? Promise.resolve(stage(value, item, i)).then((result) =>
                  next(n + 1, result)
                )
              : Promise.resolve(value);
          };
          return next(0, item);
        })
      ),
    (thunks: (() => unknown)[]) => Promise.all(thunks.map((fn) => fn())),
    () => undefined,
    () => undefined
  );
  if (schemas.length === 0 || schemas.flatMap(missingSchemaKeys).length > 0) {
    throw new Error("workflow schema is incomplete");
  }
};
const missingScriptRefs = (text: string): string[] =>
  [...text.matchAll(SCRIPT_REFS)]
    .map(([path]) => path)
    .filter((path) => !existsSync(join(LIFE_CODE_DIR, path)));

describe("script-helpers 3", () => {
  it("release jobs inherit the pinned Bun version from package.json", () => {
    expect(packageManager).toMatch(BUN_PIN);
    const workflow = YAML.parse(readCode(".github/workflows/release.yml"));
    expect(JSON.stringify(workflow)).not.toMatch(BUN_OVERRIDE);
  });

  it("workflow-scripts-run: current workflows execute with fake hooks and active script references resolve", async () => {
    const workflows = [
      ...new Glob(".claude/workflows/*.js").scanSync(LIFE_CODE_DIR),
    ];
    await Promise.all(
      workflows.map((path) =>
        checkWorkflow(readFileSync(join(LIFE_CODE_DIR, path), "utf8"))
      )
    );
    const docs = new Glob(
      "{docs/*.md,.claude/skills/**/SKILL.md,package.json,.github/workflows/release.yml}"
    ).scanSync(LIFE_CODE_DIR);
    expect(
      [...docs].flatMap((path) =>
        missingScriptRefs(readFileSync(join(LIFE_CODE_DIR, path), "utf8")).map(
          (ref) => `${path}: ${ref}`
        )
      )
    ).toStrictEqual([]);
    const schema = { properties: { value: {} }, required: ["value"] };
    await checkWorkflow(`
    await pipeline([1], () => agent("x", {schema: ${JSON.stringify(schema)}}));
    await parallel([() => phase("ok")]);
    log(args.root);
  `);
    await expect(
      checkWorkflow(
        `await agent("x", ${JSON.stringify({ schema: { required: ["missing"] } })})`
      )
    ).rejects.toThrow("schema");
    expect(
      missingScriptRefs("bun scripts/nonexistent-helper.ts")
    ).toStrictEqual(["scripts/nonexistent-helper.ts"]);
  });
});
