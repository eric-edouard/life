import { describe, expect, test as it } from "bun:test";
import { chmod, mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { git } from "@life/server/src/core/git";
import { YAML } from "bun";
import { z } from "zod";

import { testWorkspace } from "../shared/test-workspace";
import { checkCommands } from "./check-commands";
import type { HostedStep } from "./hosted-check";
import {
  hostedGroups,
  hostedSteps,
  partitionAppleSteps,
  runApplePhases,
  scopedHostedSteps,
  scopeSignatureOf,
  selectSteps,
} from "./hosted-check";
import {
  ALL_HOSTED_MATRIX,
  MAC_PROMOTE_SLOT_GROUP,
  macConcurrencyGroupOf,
} from "./hosted-plan";
import { phoneBuildCommand, swiftGateStepsOf } from "./swift-check-steps";

const EXECUTABLE_MODE = 0o755;
const expr = (body: string): string => `$\u007b{ ${body} }}`;

const unsafeConfig =
  /secrets\.|environment:|self-hosted|pull_request_target|persist-credentials: true/u;
const compare = (a: string, b: string): number => a.localeCompare(b);
const statusJob = z.object({
  env: z.record(z.string(), z.string()),
  if: z.string(),
  permissions: z.unknown(),
  steps: z
    .array(
      z.object({
        "continue-on-error": z.string().includes("env.STATE == 'pending'"),
        env: z.record(z.string(), z.string()),
        run: z.string(),
        uses: z.never().optional(),
      })
    )
    .length(1),
});
const stepSchema = z.object({
  env: z.record(z.string(), z.string()).optional(),
  id: z.string().optional(),
  if: z.string().optional(),
  name: z.string().optional(),
  run: z.string().optional(),
  uses: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
});
const workflowSchema = z.object({
  jobs: z.object({
    pending: statusJob,
    prune: z.object({
      if: z.string(),
      needs: z.string(),
      permissions: z.strictObject({ actions: z.literal("write") }),
      "runs-on": z.literal("ubuntu-24.04"),
      steps: z
        .array(
          z.object({
            env: z.record(z.string(), z.string()),
            run: z.string(),
            uses: z.never().optional(),
          })
        )
        .length(1),
    }),
    result: statusJob.extend({ needs: z.array(z.string()) }),
    check: z.object({
      permissions: z.never().optional(),
      if: z.string(),
      needs: z.string(),
      outputs: z.record(z.string(), z.string()),
      steps: z.array(stepSchema),
      strategy: z.object({
        matrix: z.object({
          include: z.string(),
        }),
      }),
    }),
    plan: z.object({
      permissions: z.never().optional(),
      if: z.string(),
      outputs: z.record(z.string(), z.string()),
      "runs-on": z.string(),
      steps: z.array(stepSchema),
    }),
  }),
  on: z.unknown(),
  permissions: z.unknown(),
});

describe("hosted check commands", () => {
  it("each synthetic command runs once, with no private gate or proof writer", () => {
    const { steps, macSteps } = checkCommands(false);
    const all = {
      ...steps,
      ...macSteps,
      ...swiftGateStepsOf([], true, "darwin"),
    };
    const local = new Set(["baselines", "cases", "scrub", "voice eval"]);
    const selected = Object.keys(hostedGroups).flatMap((group) =>
      hostedSteps(group, "darwin")
    );
    expect(selected.map((step) => step.name).sort(compare)).toStrictEqual(
      Object.keys(all)
        .filter((name) => !local.has(name))
        .sort(compare)
    );
    expect(
      hostedSteps("apple", "darwin").find((step) => step.name === "periphery")
        ?.command
    ).toContain("--reuse-indexes");
    expect(() => hostedSteps("scrub")).toThrow();
    expect(() => hostedSteps("apple", "linux")).toThrow();
  });

  it("partitions Apple steps into parallel linters, build/test targets, and post-build periphery", () => {
    const phases = partitionAppleSteps(hostedSteps("apple", "darwin"));
    expect(phases.linters.map((step) => step.name)).toStrictEqual([
      "swift format",
      "swiftlint",
      "swift ast",
      "swift ast fixtures",
    ]);
    expect(phases.builds.map((step) => step.name)).toStrictEqual([
      "swift test",
      "swift test mac",
      "swift test life",
      "xcodebuild",
    ]);
    expect(phases.indexScans.map((step) => step.name)).toStrictEqual([
      "periphery",
    ]);
  });

  it("phoneBuildCommand caches xcodegen output and separates cloned SourcePackages", () => {
    const cmd = phoneBuildCommand().join(" ");
    expect(cmd).toContain("--use-cache");
    expect(cmd).toContain(".build/SourcePackages");
    expect(cmd).toContain("-skipPackageUpdates");
    expect(cmd).toMatch(/-onlyUsePackageVersionsFromResolvedFile\b/u);
    expect(cmd).toContain("TOOLCHAINS=com.apple.dt.toolchain.XcodeDefault");
  });
});

describe("base comparison", () => {
  it("runs only failed groups at the base without saving proof or granting write access", async () => {
    const source = await Bun.file(".github/workflows/portable.yml").text();
    const { jobs } = z
      .object({
        jobs: z.object({
          failed: z.object({
            if: z.string(),
            steps: z.array(z.object({ run: z.string() })),
          }),
          baseline: z.object({
            needs: z.array(z.string()),
            "continue-on-error": z.boolean(),
            strategy: z.unknown(),
            steps: z.array(
              z.object({
                name: z.string().optional(),
                if: z.string().optional(),
                with: z.record(z.string(), z.unknown()).optional(),
              })
            ),
          }),
          compare: z.object({ permissions: z.unknown() }),
        }),
      })
      .parse(YAML.parse(source));
    expect(jobs.failed.if).toContain("needs.check.result == 'failure'");
    expect(jobs.failed.steps[0]?.run).toContain(
      'select(.conclusion == "failure")'
    );
    expect(jobs.baseline.needs).toStrictEqual(["plan", "failed"]);
    expect(jobs.baseline["continue-on-error"]).toBe(true);
    expect(JSON.stringify(jobs.baseline.strategy)).toContain(
      "fromJSON(needs.failed.outputs.matrix)"
    );
    expect(jobs.baseline.steps[0]?.with?.ref).toContain(
      "github.job == 'baseline' && needs.plan.outputs.base"
    );
    for (const name of [
      "Prepare Swift build cache",
      "Save Swift build cache",
      "Write group proof marker",
      "Save group proof cache",
    ]) {
      expect(
        jobs.baseline.steps.find((step) => step.name === name)?.if
      ).toContain("github.job == 'check'");
    }
    expect(source).toContain(
      'gh api --allow-escape-sequences "$api/jobs/$job/logs" > "$job.log"'
    );
    expect(source).toContain('test -s "$job.log" ||');
    expect(jobs.compare.permissions).toStrictEqual({
      contents: "read",
      actions: "read",
    });
  });
});

const runPhaseCase = async (
  steps: readonly HostedStep[],
  failing: ReadonlySet<string>
): Promise<{
  failed: string[];
  isBuildsOk: boolean;
  output: string;
  ran: string[];
}> => {
  using dir = testWorkspace();
  const out = join(dir.path, "github-output");
  const failed: string[] = [];
  const ran: string[] = [];
  const { isBuildsOk } = await runApplePhases(steps, failed, {
    githubOutput: out,
    runStep: (step: HostedStep): Promise<number> => {
      ran.push(step.name);
      return Promise.resolve(failing.has(step.name) ? 1 : 0);
    },
  });
  return { failed, isBuildsOk, output: await Bun.file(out).text(), ran };
};

describe("apple build-cache output", () => {
  it("emits builds_ok=true when builds pass despite red lints or periphery", async () => {
    const apple = hostedSteps("apple", "darwin");
    const redLint = await runPhaseCase(
      apple,
      new Set(["swiftlint", "swift ast"])
    );
    expect(redLint.isBuildsOk).toBe(true);
    expect(redLint.output).toBe("builds_ok=true\n");
    expect(redLint.failed.sort(compare)).toStrictEqual([
      "swift ast",
      "swiftlint",
    ]);
    expect(redLint.ran).toContain("periphery");

    const redPeriphery = await runPhaseCase(apple, new Set(["periphery"]));
    expect(redPeriphery.isBuildsOk).toBe(true);
    expect(redPeriphery.output).toBe("builds_ok=true\n");
    expect(redPeriphery.failed).toStrictEqual(["periphery"]);
  });

  it("emits builds_ok=false when a build fails or no build runs", async () => {
    const apple = hostedSteps("apple", "darwin");
    const redBuild = await runPhaseCase(apple, new Set(["xcodebuild"]));
    expect(redBuild.isBuildsOk).toBe(false);
    expect(redBuild.output).toBe("builds_ok=false\n");
    expect(redBuild.failed).toStrictEqual(["xcodebuild"]);
    expect(redBuild.ran).not.toContain("periphery");

    const lintOnly = apple.filter((step) => step.name === "swiftlint");
    const noBuilds = await runPhaseCase(lintOnly, new Set());
    expect(noBuilds.isBuildsOk).toBe(false);
    expect(noBuilds.output).toBe("builds_ok=false\n");
  });
});
describe("branch dispatch reporting", () => {
  it("isolates status writes from branch code and reports the checked head even on failure", async () => {
    const source = await Bun.file(".github/workflows/portable.yml").text();
    const { pending, result } = workflowSchema.parse(YAML.parse(source)).jobs;
    for (const job of [pending, result]) {
      expect(job.permissions).toStrictEqual({ statuses: "write" });
      expect(job.if).toContain("github.event_name == 'workflow_dispatch'");
      expect(job.if).toContain("github.ref_type == 'branch'");
      const [step] = job.steps;
      expect(step?.run).toContain("/statuses/$GITHUB_SHA");
      expect(step?.run).toContain("$runs/$GITHUB_RUN_ID");
      expect(step?.run).toContain("cancelled, superseded");
      expect(step?.env.CONTEXT).toContain("Life CI / ");
      expect(step?.env.CONTEXT).toContain("inputs.group");
      expect(step?.env.CONTEXT).toContain("(filtered)");
    }
    expect(pending.env.STATE).toBe("pending");
    expect(result.needs).toStrictEqual([
      "pending",
      "plan",
      "check",
      "compare",
      "windows",
      "mac-packaged",
    ]);
    expect(result.if).toContain("always()");
    expect(result.env.STATE).toContain(
      "(needs.check.result == 'failure' || needs.windows.result == 'failure' || needs.mac-packaged.result == 'failure') && 'failure' || contains(needs.*.result, 'cancelled') && 'error'"
    );
    expect(result.env.STATE).toContain(
      "needs.plan.result == 'success' && (needs.check.result == 'success' || (needs.check.result == 'skipped' && needs.plan.outputs.has_jobs == 'false')) && (needs.windows.result == 'success' || (needs.windows.result == 'skipped' && needs.plan.outputs.windows != 'true')) && (needs.mac-packaged.result == 'success' || (needs.mac-packaged.result == 'skipped' && needs.plan.outputs.mac_packaged != 'true')) && 'success' || 'failure'"
    );
  });
});

const runPruneStep = async (
  pruneRun: string,
  options: {
    caches: unknown[];
    deleteExit?: Record<string, { code: number; stderr?: string }>;
    savedKey: string;
  }
): Promise<{ code: number; deleted: string[] }> => {
  using dir = testWorkspace();
  const binDir = join(dir.path, "bin");
  const logPath = join(dir.path, "deleted.log");
  const cachesPath = join(dir.path, "caches.json");
  const deleteConfigPath = join(dir.path, "delete-config.json");
  await Bun.write(cachesPath, JSON.stringify(options.caches));
  await Bun.write(deleteConfigPath, JSON.stringify(options.deleteExit ?? {}));
  const ghStub = join(binDir, "gh");
  await Bun.write(
    ghStub,
    `#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" == "cache" && "$2" == "list" ]]; then
  cat "${cachesPath}"
  exit 0
fi
if [[ "$1" == "cache" && "$2" == "delete" ]]; then
  id="$3"
  echo "$id" >> "${logPath}"
  code=$(jq -r --arg id "$id" '.[$id].code // 0' "${deleteConfigPath}")
  err=$(jq -r --arg id "$id" '.[$id].stderr // ""' "${deleteConfigPath}")
  if [[ -n "$err" ]]; then echo "$err" >&2; fi
  exit "$code"
fi
echo "unexpected gh args: $*" >&2
exit 99
`
  );
  await chmod(ghStub, EXECUTABLE_MODE);
  const env: Record<string, string | undefined> = {
    ...Bun.env,
    ...Object.fromEntries([
      ["GITHUB_REPOSITORY", "eric-edouard/life"],
      ["PATH", `${binDir}:${Bun.env.PATH ?? ""}`],
      ["SAVED_KEY", options.savedKey],
    ]),
  };
  const proc = Bun.spawn(["bash", "-ec", pruneRun], {
    cwd: dir.path,
    env,
    stderr: "pipe",
    stdout: "pipe",
  });
  const code = await proc.exited;
  const logFile = Bun.file(logPath);
  const deleted = (await logFile.exists())
    ? (await logFile.text()).trim().split("\n").filter(Boolean)
    : [];
  return { code, deleted };
};

const NEWEST_KEY = "swift-build-v2-xcode-27.2-hash-aaaa";
const NEWEST_ID = 30;
const SECOND_NEWEST_ID = 25;
const SAMPLE_CACHES = [
  {
    createdAt: "2026-12-17T08:00:00Z",
    id: 10,
    key: "swift-build-v2-xcode-27.2-hash-0001",
    ref: "refs/heads/main",
  },
  {
    createdAt: "2026-12-17T10:00:00Z",
    id: 20,
    key: "swift-build-v2-xcode-27.2-hash-0003",
    ref: "refs/heads/main",
  },
  {
    createdAt: "2026-12-17T10:00:00Z",
    id: 21,
    key: "swift-build-v2-xcode-27.2-hash-0004",
    ref: "refs/heads/main",
  },
  {
    createdAt: "2026-12-17T12:00:00Z",
    id: NEWEST_ID,
    key: NEWEST_KEY,
    ref: "refs/heads/main",
  },
  {
    createdAt: "2026-12-17T09:00:00Z",
    id: 15,
    key: "swift-build-v2-xcode-27.2-hash-0002",
    ref: "refs/heads/main",
  },
  {
    createdAt: "2026-12-17T07:00:00Z",
    id: 5,
    key: "swift-build-v2-xcode-27.2-hash-0000",
    ref: "refs/heads/main",
  },
  {
    createdAt: "2026-12-17T11:00:00Z",
    id: SECOND_NEWEST_ID,
    key: "swift-build-v2-xcode-27.2-hash-0005",
    ref: "refs/heads/main",
  },
  {
    createdAt: "2026-12-17T06:00:00Z",
    id: 99,
    key: "swift-deps-xcode-27.2-hash",
    ref: "refs/heads/main",
  },
  {
    createdAt: "2026-12-17T06:00:00Z",
    id: 98,
    key: "swift-build-v2-xcode-27.2-hash-branch",
    ref: "refs/heads/t3/other",
  },
];

describe("hosted workflow caching and pruning", () => {
  it("looks up proof caches on non-promotion branch dispatches and saves builds on builds_ok", async () => {
    const source = await Bun.file(".github/workflows/portable.yml").text();
    const workflow = workflowSchema.parse(YAML.parse(source));

    for (const id of ["proof-voice", "proof-application", "proof-apple"]) {
      const step = workflow.jobs.plan.steps.find((s) => s.id === id);
      expect(step?.if).toContain("github.event_name == 'workflow_dispatch'");
      expect(step?.if).toContain("github.ref_type == 'branch'");
      expect(step?.if).toContain("inputs.title == ''");
      expect(step?.if).toContain("inputs.filter == ''");
      expect(step?.if).toContain(
        "!startsWith(github.ref, 'refs/heads/promote/')"
      );
    }

    const prepare = workflow.jobs.check.steps.find(
      (s) => s.id === "prepare-swift-cache"
    );
    const saveBuild = workflow.jobs.check.steps.find(
      (s) => s.id === "save-swift-cache"
    );
    expect(prepare?.if).toContain("!cancelled()");
    expect(prepare?.if).not.toContain("success()");
    expect(prepare?.if).toContain(
      "steps.run-checks.outputs.builds_ok == 'true'"
    );
    expect(saveBuild?.if).toContain("!cancelled()");
    expect(saveBuild?.if).not.toContain("success()");
    expect(saveBuild?.if).toContain(
      "steps.prepare-swift-cache.outcome == 'success'"
    );
    expect(saveBuild?.with?.key).toBe(
      expr("steps.prepare-swift-cache.outputs.cache_key")
    );
    // Non-Apple matrix legs emit empty string so the runner skips overwriting Apple's saved key.
    const outputExpr = workflow.jobs.check.outputs.saved_swift_build_key;
    expect(outputExpr).toBe(
      expr(
        "steps.save-swift-cache.outcome == 'success' && steps.prepare-swift-cache.outputs.cache_key || ''"
      )
    );
    const evalLegOutput = (outcome: string, cacheKey: string): string =>
      outcome === "success" && cacheKey !== "" ? cacheKey : "";
    const mergeMatrixOutput = (
      legs: readonly { cacheKey: string; outcome: string }[]
    ): string => {
      let merged = "";
      for (const leg of legs) {
        const value = evalLegOutput(leg.outcome, leg.cacheKey);
        if (value !== "") {
          merged = value;
        }
      }
      return merged;
    };
    const appleLeg = { cacheKey: NEWEST_KEY, outcome: "success" };
    const linuxLeg = { cacheKey: "", outcome: "skipped" };
    expect(mergeMatrixOutput([appleLeg, linuxLeg])).toBe(NEWEST_KEY);
    expect(mergeMatrixOutput([linuxLeg, appleLeg])).toBe(NEWEST_KEY);
    expect(
      mergeMatrixOutput([
        { cacheKey: NEWEST_KEY, outcome: "failure" },
        linuxLeg,
      ])
    ).toBe("");
    expect(workflow.jobs.prune.needs).toBe("check");
    expect(workflow.jobs.prune.if).toContain("!cancelled()");
    expect(workflow.jobs.prune.if).toContain("github.ref == 'refs/heads/main'");
    expect(workflow.jobs.prune.steps[0]?.env.GH_TOKEN).toBe(
      expr("github.token")
    );
    expect(workflow.jobs.prune.steps[0]?.env.SAVED_KEY).toBe(
      expr("needs.check.outputs.saved_swift_build_key")
    );
    const save = source.slice(source.indexOf("- name: Save group proof cache"));
    expect(save).toContain("if: success() && inputs.filter == ''");
    expect(save).toContain("{{ matrix.proofKey }}");
    expect(source).not.toContain("brew install xcodegen");
    expect(source).toContain("bun scripts/gates/swift-cache-mtimes.ts restore");
    expect(source).toContain("bun scripts/gates/swift-cache-mtimes.ts save");
  });

  it("prune step keeps the newest 2 main swift-build-v2 caches, skips if saved key is absent, and tolerates 404", async () => {
    const source = await Bun.file(".github/workflows/portable.yml").text();
    const pruneRun =
      workflowSchema.parse(YAML.parse(source)).jobs.prune.steps[0]?.run ?? "";

    const pruned = await runPruneStep(pruneRun, {
      caches: SAMPLE_CACHES,
      savedKey: NEWEST_KEY,
    });
    expect(pruned.code).toBe(0);
    expect(pruned.deleted).toStrictEqual(["21", "20", "15", "10", "5"]);

    const absent = await runPruneStep(pruneRun, {
      caches: SAMPLE_CACHES,
      savedKey: "swift-build-v2-xcode-27.2-hash-missing",
    });
    expect(absent.code).toBe(0);
    expect(absent.deleted).toStrictEqual([]);

    const onlyTwo = await runPruneStep(pruneRun, {
      caches: SAMPLE_CACHES.filter(
        (c) => c.id === NEWEST_ID || c.id === SECOND_NEWEST_ID
      ),
      savedKey: NEWEST_KEY,
    });
    expect(onlyTwo.code).toBe(0);
    expect(onlyTwo.deleted).toStrictEqual([]);

    const with404 = await runPruneStep(pruneRun, {
      caches: SAMPLE_CACHES,
      deleteExit: {
        "20": { code: 1, stderr: "HTTP 404: Could not find any caches" },
      },
      savedKey: NEWEST_KEY,
    });
    expect(with404.code).toBe(0);
    expect(with404.deleted).toStrictEqual(["21", "20", "15", "10", "5"]);

    const with403 = await runPruneStep(pruneRun, {
      caches: SAMPLE_CACHES,
      deleteExit: {
        "20": { code: 1, stderr: "HTTP 403: Resource not accessible" },
      },
      savedKey: NEWEST_KEY,
    });
    expect(with403.code).toBe(1);
  });
});

describe("hosted workflow", () => {
  it("runs planned synthetic groups read-only on dispatch and main's Swift refresh, never on PRs, without credentials", async () => {
    const source = await Bun.file(".github/workflows/portable.yml").text();
    const workflow = workflowSchema.parse(YAML.parse(source));
    expect(workflow.on).toMatchObject({
      push: {
        branches: ["main"],
        paths: expect.arrayContaining(["apps/ios/**"]),
      },
    });
    expect(workflow.on).not.toHaveProperty("pull_request");
    expect(workflow.permissions).toStrictEqual({ contents: "read" });
    expect(source).not.toMatch(unsafeConfig);
    expect(workflow.jobs.plan.if).toContain("workflow_dispatch");
    expect(workflow.jobs.plan["runs-on"]).toBe("ubuntu-24.04");
    expect(workflow.jobs.plan.outputs.matrix).toContain("steps.plan.outputs");
    expect(workflow.jobs.plan.steps.at(-1)?.run).toContain(
      "bun scripts/gates/hosted-plan.ts"
    );
    const job = workflow.jobs.check;
    expect(job.needs).toBe("plan");
    expect(job.strategy.matrix.include).toContain(
      "fromJSON(needs.plan.outputs.matrix)"
    );
    expect(
      ALL_HOSTED_MATRIX.map((row): string => row.group).sort(compare)
    ).toStrictEqual(Object.keys(hostedGroups).sort(compare));
    for (const { group, runner } of ALL_HOSTED_MATRIX) {
      expect(runner).toBe(group === "apple" ? "xcode-27" : "ubuntu-24.04");
    }
    expect(source).toContain("/Applications/Xcode_27.2.app/Contents/Developer");
    expect(
      job.steps.some((step) =>
        step.run?.includes('bun scripts/gates/hosted-check.ts "$GROUP"')
      )
    ).toBe(true);
  });
});

describe("hosted PR scoping", () => {
  it("scopes PR steps for Swift contracts, application tests, and touched Swift targets", async () => {
    const swiftStatic = await scopedHostedSteps(
      "static",
      "58bee7e8",
      ["apps/ios/Life/Views/Button.swift"],
      "linux"
    );
    expect(
      swiftStatic.some((step) => step.name === "swift contract tests")
    ).toBe(true);
    const macApple = await scopedHostedSteps(
      "apple",
      "58bee7e8",
      ["apps/mac/Sources/LifeApp/App.swift"],
      "darwin"
    );
    expect(macApple.map((step) => step.name)).toContain("swift test life");
    expect(macApple.map((step) => step.name)).not.toContain("xcodebuild");
    expect(macApple.map((step) => step.name)).not.toContain("swift test");
    const serverApp = await scopedHostedSteps(
      "application",
      "58bee7e8",
      ["apps/server/src/memory/matters/store.ts"],
      "darwin"
    );
    expect(serverApp.find((step) => step.name === "test")?.command).toContain(
      "--changed=58bee7e8"
    );
  });

  it("scopes voice-quiet, mixed Swift, and non-Swift Apple dispatches accurately", async () => {
    const vq = await scopedHostedSteps(
      "apple",
      "58bee7e8",
      ["apps/voice-quiet/Sources/QuietCore/Helper.swift"],
      "darwin"
    );
    expect(vq.map((s) => s.name)).toContain("swift test mac");
    expect(vq.map((s) => s.name)).not.toContain("swift test");
    expect(vq.map((s) => s.name)).not.toContain("swift test life");
    expect(vq.map((s) => s.name)).not.toContain("xcodebuild");

    const mixed = await scopedHostedSteps(
      "apple",
      "58bee7e8",
      [
        "apps/mac/Sources/LifeApp/App.swift",
        "apps/ios/Life/Views/Button.swift",
      ],
      "darwin"
    );
    expect(mixed.map((s) => s.name)).toContain("swift test");
    expect(mixed.map((s) => s.name)).toContain("swift test life");
    expect(mixed.map((s) => s.name)).toContain("xcodebuild");
    expect(mixed.map((s) => s.name)).not.toContain("swift test mac");

    const nonSwift = await scopedHostedSteps(
      "apple",
      "58bee7e8",
      ["apps/server/src/memory/matters/store.ts"],
      "darwin"
    );
    expect(nonSwift.map((s) => s.name)).not.toContain("swift test");
    expect(nonSwift.map((s) => s.name)).not.toContain("swift test mac");
    expect(nonSwift.map((s) => s.name)).not.toContain("swift test life");
    expect(nonSwift.map((s) => s.name)).not.toContain("xcodebuild");
    expect(nonSwift.map((s) => s.name)).toContain("periphery");
  });

  it("selects identical steps and normalized scope signatures at head and base, and supports --help capability probe", async () => {
    using dir = testWorkspace();
    const runGit = (args: string[]): string => {
      const res = git(dir.path, args);
      if (res.exitCode !== 0) {
        throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
      }
      return res.stdout.toString().trim();
    };
    runGit(["init", "-q"]);
    runGit(["config", "user.name", "Test"]);
    runGit(["config", "user.email", "test@example.com"]);
    await mkdir(join(dir.path, "apps/mac/Sources/LifeApp"), {
      recursive: true,
    });
    await mkdir(join(dir.path, "apps/server/src/memory"), { recursive: true });
    await writeFile(
      join(dir.path, "apps/mac/Sources/LifeApp/App.swift"),
      "struct App {}\n"
    );
    await writeFile(
      join(dir.path, "apps/server/src/memory/store.ts"),
      "export const v = 1;\n"
    );
    runGit(["add", "."]);
    runGit(["commit", "-qm", "base"]);
    const baseSha = runGit(["rev-parse", "HEAD"]);

    await writeFile(
      join(dir.path, "apps/mac/Sources/LifeApp/App.swift"),
      "struct App { let x = 1 }\n"
    );
    await writeFile(
      join(dir.path, "apps/server/src/memory/store.ts"),
      "export const v = 2;\n"
    );
    runGit(["commit", "-qam", "head"]);
    const headSha = runGit(["rev-parse", "HEAD"]);

    const headApp = await selectSteps(
      "application",
      "",
      baseSha,
      headSha,
      dir.path
    );
    expect(headApp.isScoped).toBe(true);
    expect(headApp.compareRef).toBe(baseSha);

    runGit(["checkout", "-q", baseSha]);
    const baseApp = await selectSteps(
      "application",
      "",
      baseSha,
      headSha,
      dir.path
    );
    expect(baseApp.isScoped).toBe(true);
    expect(baseApp.compareRef).toBe(headSha);

    // Normalized signatures match across head (--changed=base) and base (--changed=head),
    // while differing from full unscoped application tests.
    const headSig = scopeSignatureOf(headApp.steps, headApp.compareRef);
    const baseSig = scopeSignatureOf(baseApp.steps, baseApp.compareRef);
    const fullSig = scopeSignatureOf(hostedSteps("application"));
    expect(headSig).toBe(baseSig);
    expect(headSig).not.toBe(fullSig);

    // Behavioral --help capability probe detects --head on current script, and fails on legacy script without usage.
    const helpProc = Bun.spawnSync(
      ["bun", "scripts/gates/hosted-check.ts", "--help"],
      { stderr: "pipe", stdout: "pipe" }
    );
    expect(helpProc.exitCode).toBe(0);
    expect(helpProc.stdout.toString()).toContain("--head");

    const legacyScript = join(dir.path, "legacy-hosted-check.ts");
    await writeFile(
      legacyScript,
      `import { parseScriptArgs } from "${join(process.cwd(), "scripts/shared/script-cli.ts")}";
parseScriptArgs({ allowPositionals: true, options: { base: { type: "string" } } });
`
    );
    const legacyHelp = Bun.spawnSync(["bun", legacyScript, "--help"], {
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(legacyHelp.exitCode).toBe(0);
    expect(legacyHelp.stdout.toString()).not.toContain("--head");
  });

  it("wires branch scoping, full-proof fallback lookup, run-name tagging, and baseline probe in portable.yml", async () => {
    const source = await Bun.file(".github/workflows/portable.yml").text();
    const workflow = workflowSchema.parse(YAML.parse(source));
    expect(source).toContain("Life CI [scoped-branch]");
    expect(workflow.jobs.plan.outputs.scope_base).toBe(
      expr("steps.digests.outputs.scope_base")
    );
    for (const id of [
      "proof-voice-full",
      "proof-application-full",
      "proof-apple-full",
    ]) {
      const step = workflow.jobs.plan.steps.find((s) => s.id === id);
      expect(step).toBeDefined();
      expect(step?.with?.["lookup-only"]).toBe(true);
    }
    const runChecks = workflow.jobs.check.steps.find(
      (s) => s.id === "run-checks"
    );
    expect(runChecks?.env?.SCOPE_BASE).toBe(
      expr("needs.plan.outputs.scope_base")
    );
    expect(runChecks?.run).toContain(
      "bun scripts/gates/hosted-check.ts --help 2>&1 | grep -q -- '--head'"
    );
    expect(runChecks?.run).toContain(
      '--base "$SCOPE_BASE" --head "$SCOPE_HEAD"'
    );
  });

  it("bounds non-promotion macOS jobs across every workflow to at most 4 of 5 slots", async () => {
    const workflowDir = ".github/workflows";
    const files = (await readdir(workflowDir))
      .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
      .sort(compare);
    const concurrencySchema = z.object({
      "cancel-in-progress": z.union([z.boolean(), z.string()]).optional(),
      group: z.string().min(1),
      queue: z.literal("max"),
    });
    const genericWorkflowSchema = z.object({
      concurrency: z
        .object({
          "cancel-in-progress": z.union([z.boolean(), z.string()]).optional(),
          group: z.string(),
        })
        .optional(),
      jobs: z.record(
        z.string(),
        z.object({
          concurrency: concurrencySchema.optional(),
          // A job calling a reusable workflow has none; that workflow's file is checked on its own.
          "runs-on": z.string().default(""),
        })
      ),
    });

    const parsedWorkflows = new Map<
      string,
      z.infer<typeof genericWorkflowSchema>
    >();
    const nonPromoteMacGroups = new Set<string>();
    const boundedMacJobs: string[] = [];
    const matrixFallbacks: { group: string; jobId: string }[] = [];
    const plannedMacGroups: string[] = [];
    const staticLiteralGroups: string[] = [];

    for (const file of files) {
      const source = await Bun.file(join(workflowDir, file)).text();
      const parsed = genericWorkflowSchema.parse(YAML.parse(source));
      parsedWorkflows.set(file, parsed);

      for (const [jobId, job] of Object.entries(parsed.jobs)) {
        const runsOn = job["runs-on"];
        const isMatrixMac =
          file === "portable.yml" &&
          runsOn === expr("matrix.runner") &&
          ALL_HOSTED_MATRIX.some((entry) => entry.runner.startsWith("xcode-"));
        const isPlannedMac =
          file === "portable.yml" && jobId === "mac-packaged";
        const isStaticMac =
          !isPlannedMac &&
          (runsOn.includes("xcode-") || runsOn.includes("macos-"));
        if (!(isMatrixMac || isPlannedMac || isStaticMac)) {
          continue;
        }
        boundedMacJobs.push(`${file}:${jobId}`);
        expect(job.concurrency?.queue).toBe("max");
        expect(job.concurrency?.["cancel-in-progress"]).not.toBe(true);

        const group = job.concurrency?.group ?? "";
        if (isMatrixMac || isPlannedMac) {
          if (isMatrixMac) {
            matrixFallbacks.push({ group, jobId });
          } else {
            plannedMacGroups.push(group);
          }
          for (const ref of [
            "refs/heads/main",
            "refs/heads/production",
            "refs/heads/t3/feature",
            "refs/tags/v0.10.0",
            "",
            undefined,
          ]) {
            for (const runId of ["100", "101", ""]) {
              nonPromoteMacGroups.add(
                macConcurrencyGroupOf({
                  ref,
                  runId,
                  runner: isPlannedMac ? "macos-15" : "xcode-27",
                })
              );
            }
          }
        } else {
          staticLiteralGroups.push(group);
          nonPromoteMacGroups.add(group);
        }
      }
    }

    const portable = parsedWorkflows.get("portable.yml");
    // One run per ref and dispatched group: a static and an application dispatch on one branch both run to the end.
    expect(portable?.concurrency?.group).toBe(
      `synthetic-${expr("github.ref")}${expr("inputs.group != '' && format('-{0}', inputs.group) || ''")}`
    );
    expect(portable?.concurrency?.["cancel-in-progress"]).toBe(
      expr("github.ref != 'refs/heads/main'")
    );
    expect(parsedWorkflows.get("phone-build.yml")?.concurrency?.group).toBe(
      `phone-build-${expr("inputs.commit")}`
    );

    // Literal job identifiers: github.job is null during concurrency evaluation.
    expect(matrixFallbacks).toHaveLength(2);
    for (const { group, jobId } of matrixFallbacks) {
      expect(group).toContain(`unbounded-{0}-${jobId}-{1}`);
      expect(group).not.toContain("github.job");
    }
    expect(plannedMacGroups).toHaveLength(1);
    for (const group of plannedMacGroups) {
      expect(group).toContain("needs.plan.outputs.mac_packaged_concurrency");
      expect(group).not.toContain(MAC_PROMOTE_SLOT_GROUP);
    }
    expect(staticLiteralGroups).toHaveLength(5);
    for (const group of staticLiteralGroups) {
      expect(group).not.toContain("${{");
    }

    expect(boundedMacJobs.sort(compare)).toStrictEqual([
      "phone-build.yml:archive",
      "portable.yml:baseline",
      "portable.yml:check",
      "portable.yml:mac-packaged",
      "release.yml:release",
      "release.yml:stage",
      "windows-codex.yml:t3-stage",
      "windows-t3-isolation.yml:stage",
    ]);
    // Account cap is 5 hosted macOS slots; repository non-promotion cap is <= 4 so slot 5 stays open for promote/*.
    expect(nonPromoteMacGroups.size).toBeLessThanOrEqual(4);
    expect(nonPromoteMacGroups.has(MAC_PROMOTE_SLOT_GROUP)).toBe(false);
  });
});

// 19 Dec 2026: a filtered `apple` dispatch ran no step and went green without building Swift.
it("a filter outside the Bun groups fails instead of running nothing", async () => {
  await expect(selectSteps("apple", "AudioPipelineTests", "")).rejects.toThrow(
    "only in the application or voice group"
  );
  expect(
    (await selectSteps("voice", "apps/voice-server/x.test.ts", "")).steps
  ).toHaveLength(1);
});
