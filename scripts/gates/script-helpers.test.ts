import { describe, expect, test as it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { Glob, YAML } from "bun";
import { z } from "zod";

import { packageManager } from "../../package.json" with { type: "json" };
import { testWorkspace } from "../shared/test-workspace";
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
const DSYMS_CALL = /\barchive(?:Dsyms)?\(/u;
const stepRun = (run: string | undefined) => run ?? "";
const stepUses = (uses: string | undefined) => uses ?? "";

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
        readFileSync(join(LIFE_CODE_DIR, f), "utf-8"),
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
      const text = readFileSync(join(LIFE_CODE_DIR, rel), "utf-8");
      expect(text, `${rel} imports dsyms archive`).toMatch(DSYMS_IMPORT);
      expect(text, `${rel} calls archive(...)`).toMatch(DSYMS_CALL);
    }
    expect(
      readFileSync(
        join(LIFE_CODE_DIR, "scripts/release/install-phone-usb.ts"),
        "utf-8"
      )
    ).not.toContain(".claude/worktrees/install-build");
    const pkg = JSON.parse(
      readFileSync(join(LIFE_CODE_DIR, "package.json"), "utf-8")
    ) as { scripts: Record<string, string> };
    const releasing = readFileSync(
      join(LIFE_CODE_DIR, "docs/releasing.md"),
      "utf-8"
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
const AsyncFunction = Object.getPrototypeOf(async () => {
  await Promise.resolve();
}).constructor;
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
        items.map(async (item, i) => {
          let value: unknown = item;
          for (const stage of stages) {
            value = await stage(value, item, i);
          }
          return value;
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

const releaseWorkflow = readCode(".github/workflows/release.yml");
const mainRef = "refs/heads/production";

// Regression case: release-ref-boundary
const jobSchema = z.object({
  steps: z.array(
    z.object({
      id: z.string().optional(),
      env: z.record(z.string(), z.unknown()).optional(),
      if: z.string().optional(),
      run: z.string().optional(),
      uses: z.string().optional(),
      with: z.record(z.string(), z.unknown()).optional(),
    })
  ),
});
const workflow = z
  .object({
    jobs: z.object({
      prepare: jobSchema.extend({
        if: z.string(),
        environment: z.string(),
        outputs: z.object({ version: z.string() }),
        "timeout-minutes": z.number(),
      }),
      stage: jobSchema.extend({ if: z.string(), needs: z.array(z.string()) }),
      "t3-lookup": jobSchema.extend({ if: z.string(), needs: z.string() }),
      release: jobSchema.extend({
        "runs-on": z.string(),
        env: z.record(z.string(), z.string()),
        environment: z.string(),
        if: z.string(),
        needs: z.array(z.string()),
      }),
      windows: jobSchema.extend({
        if: z.string(),
        needs: z.array(z.string()),
        environment: z.string(),
        env: z.record(z.string(), z.string()),
      }),
      "speculative-seal": jobSchema.extend({
        if: z.string(),
        needs: z.array(z.string()),
      }),
      publish: jobSchema.extend({
        if: z.string(),
        needs: z.array(z.string()),
      }),
      "android-publish": jobSchema.extend({
        if: z.string(),
        needs: z.array(z.string()),
      }),
    }),
  })
  .parse(YAML.parse(releaseWorkflow));
const {
  prepare,
  release,
  stage,
  "t3-lookup": t3Lookup,
  windows,
  "speculative-seal": speculativeSeal,
  publish,
  "android-publish": androidPublish,
}: typeof workflow.jobs = workflow.jobs;
const version = z
  .object({ id: z.literal("version"), run: z.string() })
  .parse(prepare.steps[0]);
const setupGo = /^actions\/setup-go@[a-f0-9]{40}$/u;
describe("hosted Mac runner capacity", () => {
  it("keeps an active main check while replacing obsolete branch checks", () => {
    const portable = z
      .object({ concurrency: z.unknown() })
      .parse(YAML.parse(readCode(".github/workflows/portable.yml")));
    expect(portable.concurrency).toStrictEqual({
      group:
        "synthetic-$" +
        "{{ github.ref }}$" +
        "{{ inputs.group != '' && format('-{0}', inputs.group) || '' }}",
      "cancel-in-progress": "$" + "{{ github.ref != 'refs/heads/main' }}",
    });
  });
  it("switches the protected release job to the fallback image on rerun", () => {
    expect(release["runs-on"]).toBe(
      "$" + "{{ github.run_attempt == '1' && 'macos-26' || 'macos-15' }}"
    );
  });
});

describe("release prerequisites", () => {
  const preflightIndex = release.steps.findIndex((s) =>
    stepRun(s.run).includes("brew install librsvg")
  );
  const preflight = release.steps[preflightIndex];
  it("release-icon-prerequisite: installs and checks the renderer before signing", () => {
    const keychain = release.steps.findIndex((s) =>
      stepRun(s.run).includes("security create-keychain")
    );
    expect(preflightIndex).toBeGreaterThanOrEqual(0);
    expect(preflightIndex).toBeLessThan(keychain);
    expect(preflight?.env).toBeUndefined();
    expect(preflight?.if).toBeUndefined();
    expect(preflight?.run).not.toContain("secrets.");
    expect(preflight?.run).toContain(
      "HOMEBREW_NO_AUTO_UPDATE=1 brew install librsvg\nrsvg-convert --version"
    );
  });
  it("release-toolchain: selects pinned Go before checking the compiler", () => {
    const go = release.steps.findIndex((s) =>
      stepUses(s.uses).startsWith("actions/setup-go@")
    );
    expect(release.steps[go]?.uses).toMatch(setupGo);
    expect(release.steps[go]?.with).toMatchObject({
      "go-version": "1.27.4",
      cache: false,
    });
    expect(release.steps[go]?.if).toBeUndefined();
    expect(go).toBeLessThan(preflightIndex);
    expect(release.env.GOTOOLCHAIN).toBe("local");
    expect(preflight?.run).toContain('test "$(go env GOVERSION)" = go1.27.4');
  });
  it("release-toolchain: validates both release packages with the selected Xcode", () => {
    expect(release.env.DEVELOPER_DIR).toBe(
      "/Applications/Xcode_26.3.app/Contents/Developer"
    );
    expect(preflight?.run).toContain("apps/mac apps/ios/LifeWire");
    expect(preflight?.run).toContain(
      'swift package --package-path "$package" dump-package'
    );
  });
});
// Regression case: release-cache-boundary (21 Dec 2026, the owner's "bounded cache" choice; parallel warming 28 Dec
// 2026): the signed build may start from cached unsigned intermediates only of production's own code, built without
// secrets, keyed by its commit or packaging inputs.
describe("release-cache-boundary", () => {
  const warmer = readCode(".github/workflows/release-cache.yml");
  const parsed = z
    .object({
      permissions: z.record(z.string(), z.string()),
      jobs: z.object({
        "plan-mac": jobSchema.extend({
          outputs: z.record(z.string(), z.string()),
          permissions: z.record(z.string(), z.string()),
          "runs-on": z.string(),
        }),
        "warm-mac": jobSchema.extend({
          if: z.string(),
          needs: z.array(z.string()),
        }),
        "warm-windows-t3": jobSchema,
        "warm-windows-pkg": jobSchema,
        prune: jobSchema.extend({
          if: z.string(),
          needs: z.array(z.string()),
        }),
      }),
    })
    .parse(YAML.parse(warmer));
  it("builds only production's tip in three parallel warm jobs, without secrets or write access", () => {
    expect(warmer).not.toContain("secrets.");
    expect(parsed.permissions).toStrictEqual({ contents: "read" });
    const warmJobs = [
      parsed.jobs["warm-mac"],
      parsed.jobs["warm-windows-t3"],
      parsed.jobs["warm-windows-pkg"],
    ];
    for (const job of warmJobs) {
      const checkouts = job.steps.filter((s) =>
        stepUses(s.uses).startsWith("actions/checkout@")
      );
      expect(checkouts.map((s) => s.with)).toStrictEqual([
        { ref: "production", "persist-credentials": false },
      ]);
    }
    const macKeys = parsed.jobs["warm-mac"].steps.find(
      (s) => s.id === "keys"
    )?.run;
    const windowsT3Keys = parsed.jobs["warm-windows-t3"].steps.find(
      (s) => s.id === "keys"
    )?.run;
    const windowsPkgKeys = parsed.jobs["warm-windows-pkg"].steps.find(
      (s) => s.id === "keys"
    )?.run;
    const windowsT3Key =
      "release-windows-t3-$" +
      "{{ hashFiles('scripts/packaging/embedded-t3-pin.json', 'scripts/packaging/embedded-t3-pin.ts', 'scripts/packaging/embedded-t3-build.ts', 'scripts/packaging/embedded-t3-patches/**', 'scripts/packaging/windows-t3.ts', 'package.json') }}";
    const windowsPkgKey =
      "release-windows-pkg-$" +
      "{{ hashFiles('scripts/packaging/synapse-windows.patch', 'scripts/packaging/picture-pdf-tools.ts', 'scripts/packaging/poppler.patch', 'scripts/packaging/picture-pdf-build-tools.txt', 'scripts/packaging/windows-synapse.ts', 'apps/server/src/core/pinned.ts', 'apps/server/src/sources/shared/networks.ts', 'scripts/packaging/bundled-tools.ts', 'scripts/packaging/windows-bridges.ts', 'apps/windows-screen/Cargo.lock', 'apps/windows-screen/Cargo.toml', 'apps/windows-screen/src/**', 'scripts/packaging/windows.ts') }}";
    // Regression case: release-cache-any-mac (31 Dec 2026): keyed on the commit, every promotion rebuilt the same cache
    // for 30 minutes on a Mac the signing run was waiting for. The day refreshes it when a runner image changes.
    expect(macKeys).toMatch(
      /^echo "mac=release-mac-build-\$\{\{ hashFiles\([^)]+\) \}\}-\$\(date -u \+%F\)" >> "\$GITHUB_OUTPUT"$/mu
    );
    for (const input of [
      ".github/workflows/release-cache.yml",
      "apps/server/src/core/pinned.ts",
      "apps/server/src/sources/shared/networks.ts",
      "scripts/packaging/app.ts",
      "scripts/packaging/browser-cft.ts",
      "scripts/packaging/bundled-tools.ts",
      "scripts/packaging/catalyst.ts",
      "scripts/packaging/embedded-t3-build.ts",
      "scripts/packaging/embedded-t3-patches/**",
      "scripts/packaging/embedded-t3-pin.json",
      "scripts/packaging/embedded-t3-pin.ts",
    ]) {
      expect(macKeys).toContain(`'${input}'`);
    }
    // The Linux lookup asks for exactly what the Mac saves.
    const lookup = parsed.jobs["plan-mac"].steps;
    expect(lookup.find((s) => s.id === "keys")?.run).toBe(macKeys);
    const macSaved = parsed.jobs["warm-mac"].steps.find(
      (s) => s.id === "mac-saved"
    );
    expect(lookup.find((s) => s.id === "mac-saved")?.with).toStrictEqual(
      macSaved?.with
    );
    expect(macSaved?.with).toStrictEqual({
      key: "$" + "{{ steps.keys.outputs.mac }}",
      "lookup-only": true,
      path: "~/Library/Caches/app.life.build",
    });
    expect(windowsT3Keys).toContain(windowsT3Key);
    expect(releaseWorkflow).toContain(windowsT3Key);
    expect(windowsPkgKeys).toContain(windowsPkgKey);
    expect(releaseWorkflow).toContain(windowsPkgKey);
    const saved = warmJobs.flatMap((job) =>
      job.steps
        .filter((s) => stepUses(s.uses).startsWith("actions/cache/save@"))
        .map((s) => s.with?.key)
    );
    expect(saved).toStrictEqual([
      "$" + "{{ steps.keys.outputs.mac }}",
      "$" + "{{ steps.keys.outputs.windows }}",
      "$" + "{{ steps.keys.outputs.pkg }}",
    ]);
    expect(parsed.jobs.prune.needs).toStrictEqual([
      "warm-mac",
      "warm-windows-t3",
      "warm-windows-pkg",
    ]);
    expect(parsed.jobs.prune.if).toContain("always()");
    expect(
      parsed.jobs.prune.steps.some((s) =>
        stepUses(s.uses).startsWith("actions/checkout@")
      )
    ).toBe(false);
    const pruneRun = parsed.jobs.prune.steps
      .map((s) => stepRun(s.run))
      .join("\n");
    for (const prefix of [
      "release-mac-build-",
      "release-windows-t3-",
      "release-windows-pkg-",
    ]) {
      expect(pruneRun).toContain(prefix);
    }
  });
  it("the release only restores release-* caches before signing/packaging, and only the secret-free window job saves on production", () => {
    expect(releaseWorkflow).not.toMatch(/uses: actions\/cache@/u);
    const restore = release.steps.findIndex((s) => s.id === "build-cache");
    const keychain = release.steps.findIndex((s) =>
      stepRun(s.run).includes("security create-keychain")
    );
    expect(restore).toBeGreaterThan(0);
    expect(restore).toBeLessThan(keychain);
    expect(release.steps[restore]?.with?.key).toBe(
      "release-mac-build-$" + "{{ github.sha }}"
    );
    expect(
      z.string().parse(release.steps[restore]?.with?.["restore-keys"]).trim()
    ).toBe("release-mac-build-");
    const winRestore = windows.steps.findIndex(
      (s) => s.id === "windows-pkg-cache"
    );
    const winBuild = windows.steps.findIndex((s) =>
      stepRun(s.run).includes("bun scripts/packaging/windows.ts")
    );
    expect(winRestore).toBeGreaterThan(0);
    expect(winRestore).toBeLessThan(winBuild);
    expect(z.string().parse(windows.steps[winRestore]?.with?.key)).toStartWith(
      "release-windows-pkg-"
    );
    expect(
      z.string().parse(windows.steps[winRestore]?.with?.["restore-keys"])
    ).toContain("release-windows-pkg-");

    const t3LookupKeyOutput = "$" + "{{ steps.key.outputs.value }}";
    const t3WindowsKeyRef = "$" + "{{ needs.t3-lookup.outputs.key }}";
    const windowKeyOutput = "$" + "{{ steps.keys.outputs.key }}";
    const windowPrefixOutput = "$" + "{{ steps.keys.outputs.prefix }}-";
    const assertReleaseCacheStep = (
      jobName: string,
      step: {
        if?: string;
        uses?: string;
        with?: Record<string, unknown>;
      }
    ): void => {
      if (stepUses(step.uses).startsWith("actions/cache/save@")) {
        if (jobName !== "window") {
          throw new Error(
            `Unexpected cache save in signing/packaging job ${jobName}`
          );
        }
        if (
          step.with?.key !== windowKeyOutput ||
          !(step.if ?? "").includes("github.ref == 'refs/heads/production'")
        ) {
          throw new Error(
            "window cache save must use steps.keys.outputs.key on refs/heads/production only"
          );
        }
        return;
      }
      if (!stepUses(step.uses).startsWith("actions/cache/restore@")) {
        return;
      }
      const key = z.string().parse(step.with?.key);
      const isWiredKey =
        (jobName === "t3-lookup" && key === t3LookupKeyOutput) ||
        (jobName === "windows" && key === t3WindowsKeyRef) ||
        (jobName === "window" && key === windowKeyOutput);
      if (!key.startsWith("release-") && !isWiredKey) {
        throw new Error(`Non-release cache key in ${jobName}: ${key}`);
      }
      const restoreKeys = step.with?.["restore-keys"];
      if (restoreKeys === undefined) {
        return;
      }
      const prefixes = z
        .string()
        .parse(restoreKeys)
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      const isAllowedPrefix = (prefix: string): boolean =>
        prefix.startsWith("release-") ||
        (jobName === "window" && prefix === windowPrefixOutput);
      if (prefixes.length === 0 || prefixes.some((p) => !isAllowedPrefix(p))) {
        throw new Error(
          `Non-release restore-keys in ${jobName}: ${prefixes.join(", ")}`
        );
      }
    };
    const assertReleaseCacheIsolation = (raw: string): void => {
      const doc = z
        .object({
          jobs: z.record(
            z.string(),
            z.object({
              environment: z.unknown().optional(),
              outputs: z.record(z.string(), z.string()).optional(),
              steps: z
                .array(
                  z.object({
                    id: z.string().optional(),
                    if: z.string().optional(),
                    run: z.string().optional(),
                    uses: z.string().optional(),
                    with: z.record(z.string(), z.unknown()).optional(),
                  })
                )
                .optional(),
            })
          ),
        })
        .parse(YAML.parse(raw));
      const windowJob = doc.jobs.window;
      const windowKeyStep = windowJob?.steps?.find((s) => s.id === "keys");
      const windowKeysRun = stepRun(windowKeyStep?.run);
      if (
        windowJob?.environment !== undefined ||
        !windowKeysRun.includes('prefix="release-mac-window-') ||
        !windowKeysRun.includes("key=$" + "{prefix}-$" + "{{ github.sha }}")
      ) {
        throw new Error(
          "window job must have no environment and build a release-mac-window-* key"
        );
      }
      const lookupJob = doc.jobs["t3-lookup"];
      const lookupKeyStep = lookupJob?.steps?.find((s) => s.id === "key");
      const lookupRestore = lookupJob?.steps?.find((s) => s.id === "lookup");
      if (
        !stepRun(lookupKeyStep?.run).includes("value=release-windows-t3-") ||
        lookupJob?.outputs?.key !== t3LookupKeyOutput ||
        lookupRestore?.with?.key !== t3LookupKeyOutput ||
        lookupRestore.with["restore-keys"] !== undefined
      ) {
        throw new Error("t3-lookup must look up only release-windows-t3-*");
      }
      const winT3Restore = doc.jobs.windows?.steps?.find(
        (s) =>
          stepUses(s.uses).startsWith("actions/cache/restore@") &&
          s.with?.path === "embedded-t3-win"
      );
      if (
        winT3Restore?.with?.key !== t3WindowsKeyRef ||
        winT3Restore.with["restore-keys"] !== undefined ||
        winT3Restore.with["fail-on-cache-miss"] !== true
      ) {
        throw new Error(
          "windows T3 restore must restore only needs.t3-lookup.outputs.key with no fallback"
        );
      }
      for (const [jobName, job] of Object.entries(doc.jobs)) {
        for (const step of job.steps ?? []) {
          assertReleaseCacheStep(jobName, step);
        }
      }
    };

    assertReleaseCacheIsolation(releaseWorkflow);
    expect(() =>
      assertReleaseCacheIsolation(
        releaseWorkflow.replace(
          'prefix="release-mac-window-',
          'prefix="swift-build-window-'
        )
      )
    ).toThrow(/release-mac-window-/u);
    expect(() =>
      assertReleaseCacheIsolation(
        releaseWorkflow.replace(
          `key: ${t3WindowsKeyRef}`,
          "key: windows-t3-main-key"
        )
      )
    ).toThrow(/windows T3 restore|Non-release cache key/u);
    expect(() =>
      assertReleaseCacheIsolation(
        releaseWorkflow.replace(
          "restore-keys: |\n            release-mac-build-",
          "restore-keys: |\n            release-mac-build-\n            mac-app-build-cache-"
        )
      )
    ).toThrow(/Non-release restore-keys/u);
  });

  // Regression case: release-cache-mac-gate (29 Dec 2026): on v1.6.0, warm-mac ran on macos-26 concurrently with
  // release.yml on the same production SHA. plan-mac gates warm-mac on Linux without write permissions.
  it("plan-mac gates warm-mac on active/succeeded release tag runs and fails open on API errors", async () => {
    const planMac = parsed.jobs["plan-mac"];
    expect(planMac["runs-on"]).toBe("ubuntu-24.04");
    expect(planMac.permissions).toStrictEqual({
      actions: "read",
      contents: "read",
    });
    // It reads production alone, to hash it, and runs none of it.
    expect(
      planMac.steps
        .filter((s) => stepUses(s.uses).startsWith("actions/checkout@"))
        .map((s) => s.with)
    ).toStrictEqual([{ "persist-credentials": false, ref: "production" }]);
    expect(planMac.steps.map((s) => s.id)).toStrictEqual([
      undefined,
      "keys",
      "mac-saved",
      "decide",
    ]);
    // Only an exact hit skips the Mac: a miss or a failed lookup leaves it to `decide`.
    expect(planMac.outputs.run_mac).toBe(
      "$" +
        "{{ steps.mac-saved.outputs.cache-hit != 'true' && steps.decide.outputs.run_mac }}"
    );
    expect(warmer).toMatch(/id: mac-saved\n +continue-on-error: true/u);
    expect(parsed.jobs["warm-mac"].needs).toStrictEqual(["plan-mac"]);
    expect(parsed.jobs["warm-mac"].if).toContain(
      "needs.plan-mac.outputs.run_mac == 'true'"
    );

    const script = stepRun(planMac.steps.find((s) => s.id === "decide")?.run);
    expect(script).toContain("release.yml/runs");

    const runPlanMac = async (options: {
      eventName?: string;
      refCode?: number;
      refOut?: string;
      runsCode?: number;
      runsOut?: string;
    }) => {
      using dir = testWorkspace();
      const binDir = join(dir.path, "bin");
      await mkdir(binDir, { recursive: true });
      const ghOut = join(dir.path, "github-output");
      const refFile = join(dir.path, "ref-out");
      const runsFile = join(dir.path, "runs-out");
      await Bun.write(refFile, options.refOut ?? `${"a".repeat(40)}\n`);
      await Bun.write(runsFile, options.runsOut ?? '{"workflow_runs":[]}');
      const ghStub = join(binDir, "gh");
      await Bun.write(
        ghStub,
        `#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" == "api" && "$2" == *"/git/ref/heads/production" ]]; then
  cat "${refFile}"
  exit ${options.refCode ?? 0}
fi
if [[ "$1" == "api" && "$2" == *"/actions/workflows/release.yml/runs?"* ]]; then
  cat "${runsFile}"
  exit ${options.runsCode ?? 0}
fi
echo "unexpected gh args: $*" >&2
exit 99
`
      );
      await chmod(ghStub, 0o755);
      const proc = Bun.spawn(["bash", "-ec", script], {
        cwd: dir.path,
        env: {
          ...Bun.env,
          EVENT_NAME: options.eventName ?? "workflow_run",
          GITHUB_OUTPUT: ghOut,
          GITHUB_REPOSITORY: "eric-edouard/life",
          PATH: `${binDir}:${Bun.env.PATH ?? ""}`,
        },
        stderr: "pipe",
        stdout: "pipe",
      });
      const code = await proc.exited;
      const out = (await Bun.file(ghOut).exists())
        ? (await Bun.file(ghOut).text()).trim()
        : "";
      return { code, out };
    };

    const succeededPush = JSON.stringify({
      workflow_runs: [
        { conclusion: "success", event: "push", id: 101, status: "completed" },
      ],
    });
    expect(
      await runPlanMac({
        eventName: "workflow_dispatch",
        runsOut: succeededPush,
      })
    ).toStrictEqual({ code: 0, out: "run_mac=true" });
    expect(
      await runPlanMac({
        runsOut: JSON.stringify({
          workflow_runs: [
            {
              conclusion: null,
              event: "push",
              id: 102,
              status: "in_progress",
            },
          ],
        }),
      })
    ).toStrictEqual({ code: 0, out: "run_mac=false" });
    expect(await runPlanMac({ runsOut: succeededPush })).toStrictEqual({
      code: 0,
      out: "run_mac=false",
    });
    expect(
      await runPlanMac({
        runsOut: JSON.stringify({
          workflow_runs: [
            {
              conclusion: "failure",
              event: "push",
              id: 103,
              status: "completed",
            },
            {
              conclusion: "cancelled",
              event: "push",
              id: 104,
              status: "completed",
            },
          ],
        }),
      })
    ).toStrictEqual({ code: 0, out: "run_mac=true" });
    expect(
      await runPlanMac({
        runsOut: JSON.stringify({
          workflow_runs: [
            {
              conclusion: "success",
              event: "workflow_dispatch",
              id: 105,
              status: "completed",
            },
            {
              conclusion: null,
              event: "workflow_dispatch",
              id: 106,
              status: "in_progress",
            },
          ],
        }),
      })
    ).toStrictEqual({ code: 0, out: "run_mac=true" });
    expect(await runPlanMac({})).toStrictEqual({
      code: 0,
      out: "run_mac=true",
    });
    expect(
      await runPlanMac({ refCode: 1, refOut: "rate limit" })
    ).toStrictEqual({
      code: 0,
      out: "run_mac=true",
    });
    expect(await runPlanMac({ refOut: "not-a-sha\n" })).toStrictEqual({
      code: 0,
      out: "run_mac=true",
    });
    expect(
      await runPlanMac({ runsCode: 1, runsOut: "502 Bad Gateway" })
    ).toStrictEqual({ code: 0, out: "run_mac=true" });
    expect(
      await runPlanMac({ runsOut: '{"message":"Not Found"}' })
    ).toStrictEqual({ code: 0, out: "run_mac=true" });
    expect(await runPlanMac({ runsOut: "not json" })).toStrictEqual({
      code: 0,
      out: "run_mac=true",
    });
  });
});
describe("release-ref-boundary", () => {
  it("release-ref-boundary: validates once before credentials and shares the output with Windows", () => {
    expect(release.environment).toBe(
      "$" +
        "{{ github.event_name == 'push' && 'release-tags' || 'release-manual' }}"
    );
    expect(prepare.outputs.version).toBe(
      "$" + "{{ steps.version.outputs.version }}"
    );
    expect(prepare.environment).toBe(release.environment);
    expect(windows.environment).toBe(release.environment);
    expect(release.needs).toStrictEqual(["prepare", "window"]);
    expect(t3Lookup.needs).toBe("prepare");
    expect(stage.needs).toStrictEqual(["prepare", "t3-lookup"]);
    expect(windows.needs).toStrictEqual(["prepare", "t3-lookup", "stage"]);
    expect(windows.env.LIFE_VERSION).toBe(
      "$" + "{{ needs.prepare.outputs.version }}"
    );
    expect(releaseWorkflow.split("inputs.version")).toHaveLength(2);
    expect(prepare.if).toContain("!github.event.deleted");
  });
  it("uses the approved annotation before signing and at publication", () => {
    const check = prepare.steps.findIndex((s) =>
      stepRun(s.run).includes("release-notes.ts verify")
    );
    const sign = release.steps.findIndex((s) =>
      stepRun(s.run).includes("security create-keychain")
    );
    expect(check).toBeGreaterThan(0);
    expect(sign).toBeGreaterThan(0);
    expect(check).toBeLessThan(
      prepare.steps.findIndex((s) => s.id === "platforms")
    );
    expect(prepare["timeout-minutes"]).toBeGreaterThanOrEqual(25);
    expect(prepare.steps[check]?.run).toContain(
      'git merge-base --is-ancestor "$GITHUB_SHA" refs/remotes/origin/production'
    );
    expect(prepare.steps[check]?.run).toContain(
      "release-notes.ts verify-speculative"
    );
    expect(prepare.steps[check]?.if).toBe("github.event_name == 'push'");
    expect(
      prepare.steps.find((s) =>
        stepRun(s.run).includes("dist/approved-notes.md")
      )?.if
    ).toBe("github.event_name == 'push'");
    const dispatchNotes = prepare.steps.find((s) =>
      stepRun(s.run).includes("release-notes.ts generate")
    );
    expect(dispatchNotes?.if).toBe("github.event_name == 'workflow_dispatch'");
    expect(dispatchNotes?.run).toContain("dist/bundled-notes.md");
    expect(
      prepare.steps.find((s) => s.with?.name === "bundled-notes")?.if
    ).toBe("github.event_name == 'workflow_dispatch'");
    for (const job of [release, windows]) {
      expect(job.steps.find((s) => s.with?.name === "bundled-notes")?.if).toBe(
        "github.event_name == 'workflow_dispatch'"
      );
      const build = job.steps.find(
        (s) => s.env?.LIFE_RELEASE_NOTES_FILE !== undefined
      );
      expect(build?.env?.LIFE_RELEASE_NOTES_FILE).toBe(
        "$" +
          "{{ github.event_name == 'push' && 'dist/approved-notes.md' || 'dist/bundled-notes.md' }}"
      );
    }
    const create = publish.steps.find((s) =>
      stepRun(s.run).includes("gh release create")
    );
    expect(create?.run).toContain("--verify-tag");
    expect(create?.run).toContain("--notes-file dist/approved-notes.md");
    expect(t3Lookup.if).toBe("needs.prepare.outputs.windows_source == 'fresh'");
    expect(windows.if).toContain(t3Lookup.if);
    expect(stage.if).toBe(
      `${t3Lookup.if} && needs.t3-lookup.outputs.hit != 'true'`
    );
    expect(release.if).toBe("needs.prepare.outputs.mac_source == 'fresh'");
    // Without a status function in `if`, a window that failed or never ran skips `release`, so nothing is published.
    expect(release.needs).toStrictEqual(["prepare", "window"]);
    expect(speculativeSeal.if).toContain(
      "needs.prepare.outputs.is_speculative == 'true'"
    );
    expect(publish.if).toContain("!contains(github.ref_name, '-rc.')");
    expect(publish.if).toContain(
      "needs.prepare.outputs.is_speculative == 'false'"
    );
    expect(androidPublish.if).toContain("!contains(github.ref_name, '-rc.')");
    expect(androidPublish.if).toContain(
      "needs.prepare.outputs.is_speculative == 'false'"
    );
  });
  // Regression case: release-one-publish (a Windows failure after the Mac published left `latest` without a feed).
  it("publishes once, on a tag, after every platform built", () => {
    for (const job of [prepare, release, stage, windows]) {
      const checkout = job.steps.find((s) =>
        stepUses(s.uses).startsWith("actions/checkout@")
      );
      expect(checkout?.with?.["persist-credentials"]).toBe(false);
      expect(
        job.steps.filter(
          (s) =>
            stepUses(s.uses).startsWith("actions/attest-") ||
            /gh release (create|upload|edit|delete)/u.test(stepRun(s.run))
        )
      ).toStrictEqual([]);
    }
    expect(publish.needs).toStrictEqual([
      "prepare",
      "release",
      "t3-lookup",
      "stage",
      "windows",
    ]);
    expect(publish.if).toContain("github.event_name == 'push'");
    expect(publish.if).toContain("needs.release.result == 'success'");
    expect(publish.if).toContain("needs.prepare.result == 'success'");
    expect(publish.if).toContain(
      "needs.prepare.outputs.windows_source == 'fresh' && needs.windows.result == 'success' && (needs.stage.result == 'success' || (needs.stage.result == 'skipped' && needs.t3-lookup.outputs.hit == 'true'))"
    );
    expect(publish.if).toContain(
      "needs.prepare.outputs.windows_source == 'reused' && needs.prepare.outputs.reuse_run_id != '' && needs.prepare.outputs.reuse_run_attempt != '' && needs.prepare.outputs.reuse_manifest_sha256 != '' && needs.stage.result == 'skipped' && needs.windows.result == 'skipped'"
    );
    expect(publish.if).toContain(
      "needs.prepare.outputs.windows_source == 'skipped' && needs.stage.result == 'skipped' && needs.windows.result == 'skipped'"
    );
    expect(publish.if).toContain(
      "needs.prepare.outputs.mac_source == 'reused' && needs.prepare.outputs.reuse_run_id != '' && needs.prepare.outputs.reuse_run_attempt != '' && needs.prepare.outputs.reuse_manifest_sha256 != '' && needs.release.result == 'skipped'"
    );
    expect(publish.if).toContain(
      "needs.prepare.outputs.mac_source == 'skipped' && needs.release.result == 'skipped'"
    );
    const attest = publish.steps.findIndex((s) =>
      stepUses(s.uses).startsWith("actions/attest-")
    );
    const create = publish.steps.findIndex((s) =>
      stepRun(s.run).includes("gh release create")
    );
    const checkout = publish.steps.find((s) =>
      stepUses(s.uses).startsWith("actions/checkout@")
    );
    const embedIndex = publish.steps.findIndex((s) =>
      stepRun(s.run).includes("scripts/release/embed-release-notes.ts")
    );
    const embed = publish.steps[embedIndex];
    expect(checkout?.with?.["persist-credentials"]).toBe(false);
    expect(embedIndex).toBeGreaterThan(0);
    expect(embedIndex).toBeLessThan(attest);
    expect(embed?.run).toContain(
      '--version "$LIFE_VERSION" --notes dist/approved-notes.md'
    );
    expect(embed?.run).toContain('if [ "$WINDOWS_RESULT" = "success" ]; then');
    expect(embed?.run).toContain("--windows dist/windows/releases.win.json");
    expect(attest).toBeGreaterThanOrEqual(0);
    expect(embed?.run).toContain("--appcast dist/updates/appcast.xml");
    expect(embed?.run).toContain(
      "release-assets.ts name-windows --dir dist/windows"
    );
    const carry = publish.steps.findIndex((s) =>
      stepRun(s.run).includes("release-assets.ts carry")
    );
    expect(attest).toBeLessThan(carry);
    expect(carry).toBeLessThan(create);
    expect(publish.steps[carry]?.if).toBeUndefined();
    const publishFiles = publish.steps[create]?.run;
    expect(publishFiles).toContain("done < dist/release-assets.txt");
    expect(publishFiles).toContain("assets[@]");
    expect(publishFiles).not.toContain("dist/windows/*");
  });
});
describe("release version inputs", () => {
  it.each([
    ["workflow_dispatch", mainRef, "1.2.3", true, "1.2.3", "false"],
    ["push", "refs/tags/v1.2.3", "ignored", true, "1.2.3", "false"],
    ["push", "refs/tags/v1.2.0-rc.deadbeef", "ignored", true, "1.2.0", "true"],
    [
      "push",
      "refs/tags/v1.2.0-rc.deadbeef-2",
      "ignored",
      true,
      "1.2.0",
      "true",
    ],
    ["workflow_dispatch", "refs/tags/v1.2.3", "1.2.3", false, "", ""],
    ["workflow_dispatch", "refs/heads/other", "1.2.3", false, "", ""],
    ["workflow_dispatch", mainRef, '1.2.3"', false, "", ""],
    ["workflow_dispatch", mainRef, "1.2.3\nOTHER=1", false, "", ""],
    ["push", "refs/tags/v1.2.3-beta", "", false, "", ""],
    ["push", "refs/tags/v1.2.3-rc.deadbeef", "", false, "", ""],
    ["push", mainRef, "1.2.3", false, "", ""],
  ] as const)(
    "checks %s %s %j",
    async (event, ref, input, valid, expectedVersion, expectedSpeculative) => {
      using dir = testWorkspace();
      const child = Bun.spawn(
        [
          "env",
          "GITHUB_ENV=env",
          "GITHUB_OUTPUT=output",
          `GITHUB_EVENT_NAME=${event}`,
          `GITHUB_REF=${ref}`,
          `INPUT_VERSION=${input}`,
          "bash",
          "-ec",
          version.run,
        ],
        { cwd: dir.path }
      );
      expect(await child.exited).toBe(valid ? 0 : 1);
      const output = Bun.file(join(dir.path, "output"));
      const env = Bun.file(join(dir.path, "env"));
      expect(await output.exists()).toBe(valid);
      expect(await env.exists()).toBe(valid);
      expect(valid ? await output.text() : "").toBe(
        valid
          ? `version=${expectedVersion}\nis_speculative=${expectedSpeculative}\n`
          : ""
      );
      expect(valid ? await env.text() : "").toBe(
        valid ? `LIFE_VERSION=${expectedVersion}\n` : ""
      );
    }
  );
});
describe("script-helpers 3", () => {
  it("release jobs inherit the pinned Bun version from package.json", () => {
    expect(packageManager).toMatch(BUN_PIN);
    expect(JSON.stringify(YAML.parse(releaseWorkflow))).not.toMatch(
      BUN_OVERRIDE
    );
  });

  it("workflow-scripts-run: current workflows execute with fake hooks and active script references resolve", async () => {
    const workflows = [
      ...new Glob(".claude/workflows/*.js").scanSync(LIFE_CODE_DIR),
    ];
    await Promise.all(
      workflows.map((path) =>
        checkWorkflow(readFileSync(join(LIFE_CODE_DIR, path), "utf-8"))
      )
    );
    const docs = new Glob(
      "{docs/*.md,docs/{glossary,product,security}/*.md,.claude/skills/**/SKILL.md,package.json,.github/workflows/release.yml}"
    ).scanSync(LIFE_CODE_DIR);
    expect(
      [...docs].flatMap((path) =>
        missingScriptRefs(readFileSync(join(LIFE_CODE_DIR, path), "utf-8")).map(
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
