import { describe, expect, test as it } from "bun:test";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { resticRelease } from "@life/server/src/core/pinned";
import { YAML } from "bun";
import { z } from "zod";

import {
  ALL_HOSTED_MATRIX,
  MAC_PROMOTE_APPLE_SLOT_GROUP,
  MAC_PROMOTE_PACKAGED_SLOT_GROUP,
  macConcurrencyGroupOf,
} from "./hosted-plan";

const expr = (body: string): string => `$\u007b{ ${body} }}`;
const compare = (a: string, b: string): number => a.localeCompare(b);

const stepSchema = z.object({
  env: z.record(z.string(), z.string()).optional(),
  id: z.string().optional(),
  if: z.string().optional(),
  run: z.string().optional(),
  "timeout-minutes": z.number().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
});

const portableWorkflowSchema = z.object({
  jobs: z.object({
    check: z.object({
      steps: z.array(stepSchema),
      "timeout-minutes": z.string(),
    }),
    compare: z.object({ steps: z.array(stepSchema) }),
    failed: z.object({ steps: z.array(stepSchema) }),
    plan: z.object({
      outputs: z.record(z.string(), z.string()),
      steps: z.array(stepSchema),
    }),
  }),
});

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

type GenericWorkflow = z.infer<typeof genericWorkflowSchema>;
type GenericJob = GenericWorkflow["jobs"][string];

interface MacJobAudit {
  boundedMacJobs: string[];
  matrixFallbacks: { group: string; jobId: string }[];
  nonPromoteMacGroups: Set<string>;
  plannedMacGroups: string[];
  staticLiteralGroups: string[];
}

const SAMPLE_REFS = [
  "refs/heads/main",
  "refs/heads/production",
  "refs/heads/t3/feature",
  "refs/tags/v0.10.0",
  "",
  undefined,
];

const classifyMacJob = (
  file: string,
  jobId: string,
  runsOn: string
): "matrix" | "planned" | "static" | null => {
  const isMatrixMac =
    file === "portable.yml" &&
    // The `failed` job never hands `baseline` a Mac group (tested below).
    jobId !== "baseline" &&
    runsOn === expr("matrix.runner") &&
    ALL_HOSTED_MATRIX.some((entry) => entry.runner.startsWith("xcode-"));
  if (isMatrixMac) {
    return "matrix";
  }
  if (file === "portable.yml" && jobId === "mac-packaged") {
    return "planned";
  }
  if (runsOn.includes("xcode-") || runsOn.includes("macos-")) {
    return "static";
  }
  return null;
};

const addDynamicNonPromoteGroups = (
  target: Set<string>,
  runner: string
): void => {
  for (const ref of SAMPLE_REFS) {
    const group = macConcurrencyGroupOf({ ref, runner });
    if (group !== "") {
      target.add(group);
    }
  }
};

const recordMacJob = (
  audit: MacJobAudit,
  file: string,
  jobId: string,
  job: GenericJob
): void => {
  const kind = classifyMacJob(file, jobId, job["runs-on"]);
  if (kind === null) {
    return;
  }
  audit.boundedMacJobs.push(`${file}:${jobId}`);
  expect(job.concurrency?.queue).toBe("max");
  expect(job.concurrency?.["cancel-in-progress"]).not.toBe(true);

  const group = job.concurrency?.group ?? "";
  if (kind === "static") {
    audit.staticLiteralGroups.push(group);
    audit.nonPromoteMacGroups.add(group);
    return;
  }
  if (kind === "matrix") {
    audit.matrixFallbacks.push({ group, jobId });
  } else {
    audit.plannedMacGroups.push(group);
  }
  addDynamicNonPromoteGroups(
    audit.nonPromoteMacGroups,
    kind === "planned" ? "macos-15" : "xcode-27"
  );
};

describe("hosted workflow wiring and macOS concurrency bounds", () => {
  it("wires branch scoping, full-proof fallback lookup, run-name tagging, and baseline probe in portable.yml", async () => {
    const source = await Bun.file(".github/workflows/portable.yml").text();
    const workflow = portableWorkflowSchema.parse(YAML.parse(source));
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
    // `linux` runs voice and application, so it reuses their proof; it never runs apple.
    for (const [group, isInLinux] of [
      ["voice", true],
      ["application", true],
      ["apple", false],
    ] as const) {
      for (const id of [`proof-${group}-full`, `proof-${group}`]) {
        const step = workflow.jobs.plan.steps.find((s) => s.id === id);
        expect(step?.if).toContain(`inputs.group == '${group}'`);
        expect(step?.if?.includes("inputs.group == 'linux'")).toBe(isInLinux);
      }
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

  // Regression case swift-cache-timeout-trap: main's uncached Swift check ran out of its job's 30 minutes, which cancels
  // the job, so it never saved the cache the next one needed (29 Dec 2026).
  it("gives an uncached Swift check time to end and save its build cache", async () => {
    const { jobs } = portableWorkflowSchema.parse(
      YAML.parse(await Bun.file(".github/workflows/portable.yml").text())
    );
    expect(jobs.check["timeout-minutes"]).toBe(
      expr("matrix.group == 'apple' && 55 || 30")
    );
    // A step out of time is a failure, which promotion repairs as broken code, and leaves its builds writing.
    const runChecks = jobs.check.steps.find((step) => step.id === "run-checks");
    expect(runChecks?.["timeout-minutes"]).toBeUndefined();
  });

  // Regression case hosted-mac-base-recheck: a failed Mac check took a second Mac for 30 minutes (23 Dec 2026).
  it("rechecks the base of failed Linux and Windows groups, never of a Mac group", async () => {
    const { jobs } = portableWorkflowSchema.parse(
      YAML.parse(await Bun.file(".github/workflows/portable.yml").text())
    );
    const select = jobs.failed.steps.find((step) => step.id === "select");
    const matrix = [
      ...ALL_HOSTED_MATRIX,
      { group: "mac", label: "Other Mac", runner: "macos-15" },
      { group: "windows", label: "Windows", runner: "windows-2025" },
    ];
    const selectedOf = async (failed: string[]): Promise<string[]> => {
      const output = join(await mkdtemp(join(tmpdir(), "failed-")), "output");
      const { exitCode } = Bun.spawnSync(
        ["bash", "-ec", `gh() { printf '%s' "$JOBS"; }\n${select?.run}`],
        {
          env: {
            ...Bun.env,
            GITHUB_OUTPUT: output,
            JOBS: JSON.stringify({
              jobs: failed.map((name) => ({ conclusion: "failure", name })),
            }),
            MATRIX: JSON.stringify(matrix),
          },
        }
      );
      expect(exitCode).toBe(0);
      const text = await Bun.file(output).text();
      return z
        .array(z.object({ label: z.string() }))
        .parse(JSON.parse(text.replace("matrix=", "")))
        .map(({ label }) => label);
    };
    expect(await selectedOf(matrix.map(({ label }) => label))).toStrictEqual(
      matrix
        .filter(({ runner }) => /^(?:ubuntu|windows)-/u.test(runner))
        .map(({ label }) => label)
    );
    expect(
      await selectedOf(["iOS & macOS Swift checks (macOS)"])
    ).toStrictEqual([]);
    // With nothing to recheck, GitHub lists the skipped base job; asking for its log would fail the comparison.
    expect(
      jobs.compare.steps.some(
        (step) => step.run?.includes('.conclusion != "skipped"') === true
      )
    ).toBe(true);
  });

  // Regression case hosted-linux-restic-is-lifes: Ubuntu's 0.16 left a tagged cold pack looked up by its old id.
  it("tests backups on Linux with the restic Life ships", async () => {
    const source = await Bun.file(".github/workflows/portable.yml").text();
    const release = dirname(resticRelease("arm64").url);
    expect(source).toContain(`${release}/restic_`);
    expect(source).not.toMatch(/apt-get install.*\brestic\b/u);
  });

  // Regression case: windows-t3-staged-on-main (a changed pin waited for a Mac inside the promotion).
  it("stages the Windows T3 from main when a file in its cache key changes", async () => {
    const stage = await Bun.file(
      ".github/workflows/windows-t3-stage.yml"
    ).text();
    const hashed = /hashFiles\((?<files>[^)]*)\)/u.exec(stage)?.groups?.files;
    const keyed = [...(hashed ?? "").matchAll(/'(?<file>[^']+)'/gu)].map(
      (m) => m.groups?.file ?? ""
    );
    const { on } = z
      .object({
        on: z.object({
          push: z.object({
            branches: z.array(z.string()),
            paths: z.array(z.string()),
          }),
        }),
      })
      .parse(YAML.parse(stage));
    expect(on.push.branches).toStrictEqual(["main"]);
    expect(on.push.paths).toStrictEqual([
      ...keyed,
      ".github/workflows/windows-t3-stage.yml",
    ]);
    expect(
      await Bun.file(".github/workflows/windows-codex.yml").text()
    ).toContain("uses: ./.github/workflows/windows-t3-stage.yml");
  });

  it("groups main, release and promotion Mac jobs and never makes one branch's Life CI Mac check wait for another's", async () => {
    const workflowDir = ".github/workflows";
    const files = (await readdir(workflowDir))
      .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
      .sort(compare);

    const parsedWorkflows = new Map<string, GenericWorkflow>();
    const audit: MacJobAudit = {
      boundedMacJobs: [],
      matrixFallbacks: [],
      nonPromoteMacGroups: new Set<string>(),
      plannedMacGroups: [],
      staticLiteralGroups: [],
    };

    for (const file of files) {
      const source = await Bun.file(join(workflowDir, file)).text();
      const parsed = genericWorkflowSchema.parse(YAML.parse(source));
      parsedWorkflows.set(file, parsed);
      for (const [jobId, job] of Object.entries(parsed.jobs)) {
        recordMacJob(audit, file, jobId, job);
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
    expect(audit.matrixFallbacks).toHaveLength(1);
    for (const { group, jobId } of audit.matrixFallbacks) {
      expect(group).toContain("matrix.concurrencyGroup || ");
      expect(group).toContain(`unbounded-{0}-${jobId}-{1}`);
      expect(group).not.toContain("github.job");
    }
    expect(audit.plannedMacGroups).toHaveLength(1);
    for (const group of audit.plannedMacGroups) {
      expect(group).toContain("needs.plan.outputs.mac_packaged_concurrency");
      expect(group).toContain("unbounded-{0}-mac-packaged");
      expect(group).not.toContain(MAC_PROMOTE_APPLE_SLOT_GROUP);
      expect(group).not.toContain(MAC_PROMOTE_PACKAGED_SLOT_GROUP);
    }
    // Off main, the T3 live checks take the next free Mac: in main's group a branch run held main's only place (23 Dec 2026).
    const windowsStageGroup = expr(
      "github.ref == 'refs/heads/main' && 'mac-slot-main' || format('unbounded-{0}-windows-t3', github.run_id)"
    );
    // Regression case: trial-build-never-holds-release-slot (29 Dec 2026): a replaced trial build, waiting for an
    // approval nobody could give any more, held the slot of the owner's own signed update for an hour.
    const releaseGroup = expr(
      "contains(github.ref, '-rc.') && github.ref || 'mac-slot-release'"
    );
    expect(audit.staticLiteralGroups).toContain(releaseGroup);
    const literalGroups = audit.staticLiteralGroups.filter(
      (group) => group !== windowsStageGroup && group !== releaseGroup
    );
    audit.nonPromoteMacGroups.delete(windowsStageGroup);
    audit.nonPromoteMacGroups.delete(releaseGroup);
    expect(audit.staticLiteralGroups).toHaveLength(9);
    expect(literalGroups).toHaveLength(7);
    for (const group of literalGroups) {
      expect(group).not.toContain("${{");
    }

    expect(audit.boundedMacJobs.sort(compare)).toStrictEqual([
      "mac-recovery.yml:build",
      "mac-recovery.yml:rehearse",
      "mac-recovery.yml:upgrade",
      "phone-build.yml:archive",
      "portable.yml:check",
      "portable.yml:mac-packaged",
      "release-cache.yml:warm-mac",
      "release.yml:rehearse-recovery",
      "release.yml:release",
      "release.yml:window",
      "windows-t3-isolation.yml:mac",
    ]);
    // Regression case: windows-t3-staged-on-linux (28 Dec 2026: 1.6.0's checks and its release both waited for a hosted
    // Mac to build the Windows T3). Every job that stages it runs on Linux.
    const rawJobs = z.object({
      jobs: z.record(
        z.string(),
        z.looseObject({ "runs-on": z.unknown().optional() })
      ),
    });
    const sources = await Promise.all(
      files.map(async (file) => ({
        file,
        jobs: rawJobs.parse(
          YAML.parse(await Bun.file(join(workflowDir, file)).text())
        ).jobs,
      }))
    );
    const stagers = sources.flatMap(({ file, jobs }) =>
      Object.entries(jobs)
        .filter(([, job]) =>
          JSON.stringify(job).includes("scripts/packaging/windows-t3.ts --from")
        )
        .map(([jobId, job]) => `${file}:${jobId} ${String(job["runs-on"])}`)
    );
    expect(stagers.sort(compare)).toStrictEqual([
      "release-cache.yml:warm-windows-t3 ubuntu-24.04",
      "release.yml:stage ubuntu-24.04",
      "windows-t3-isolation.yml:stage ubuntu-24.04",
      "windows-t3-stage.yml:t3-stage ubuntu-24.04",
    ]);
    expect([...audit.nonPromoteMacGroups].sort(compare)).toStrictEqual([
      "mac-slot-main",
      "mac-slot-phone",
      // Update rehearsals, by hand: one Mac at most.
      "mac-slot-recovery",
      "mac-slot-upgrade",
      // The Mac app's window: never behind a build that signs.
      "mac-slot-window",
    ]);
  });

  // Regression case: mac-packaged-cache-bloat (28 Dec 2026): saving mac-app-build-cache-* on every promote/* branch
  // filled 9.89 GB of GitHub's 10 GB cache cap with single-use branch copies.
  it("keeps mac-packaged build cache saves on main only, falls back to release-mac-build-, and prunes older keys", async () => {
    const portable = z
      .object({
        jobs: z.object({
          "mac-packaged": z.object({
            outputs: z.record(z.string(), z.string()),
            steps: z.array(stepSchema.extend({ uses: z.string().optional() })),
          }),
          "prune-mac-app-cache": z.object({
            if: z.string(),
            needs: z.string(),
            steps: z.array(stepSchema.extend({ uses: z.string().optional() })),
          }),
        }),
      })
      .parse(
        YAML.parse(await Bun.file(".github/workflows/portable.yml").text())
      );
    const macJob = portable.jobs["mac-packaged"];
    const restore = macJob.steps.find((s) => s.id === "mac-app-cache");
    expect(restore?.uses).toStartWith("actions/cache/restore@");
    const restoreKeys = z.string().parse(restore?.with?.["restore-keys"]);
    expect(restoreKeys).toContain("mac-app-build-cache-");
    expect(restoreKeys).toContain("release-mac-build-");
    const save = macJob.steps.find((s) => s.id === "save-mac-app-cache");
    expect(save?.uses).toStartWith("actions/cache/save@");
    expect(save?.if).toContain("github.ref == 'refs/heads/main'");
    expect(save?.if).toContain(
      "steps.mac-app-cache.outputs.cache-hit != 'true'"
    );
    expect(portable.jobs["prune-mac-app-cache"].needs).toBe("mac-packaged");
    expect(portable.jobs["prune-mac-app-cache"].if).toContain(
      "github.ref == 'refs/heads/main'"
    );
    expect(
      portable.jobs["prune-mac-app-cache"].steps.some((s) =>
        (s.uses ?? "").startsWith("actions/checkout@")
      )
    ).toBe(false);
    expect(
      portable.jobs["prune-mac-app-cache"].steps
        .map((s) => s.run ?? "")
        .join("\n")
    ).toContain(".[1:]");
  });
});
