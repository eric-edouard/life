import { describe, expect, test as it } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { YAML } from "bun";
import { z } from "zod";

import {
  ALL_HOSTED_MATRIX,
  MAC_PROMOTE_SLOT_GROUP,
  macConcurrencyGroupOf,
} from "./hosted-plan";

const expr = (body: string): string => `$\u007b{ ${body} }}`;
const compare = (a: string, b: string): number => a.localeCompare(b);

const stepSchema = z.object({
  env: z.record(z.string(), z.string()).optional(),
  id: z.string().optional(),
  run: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
});

const portableWorkflowSchema = z.object({
  jobs: z.object({
    check: z.object({ steps: z.array(stepSchema) }),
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
    for (const runId of ["100", "101", "102", "103", "104", ""]) {
      target.add(macConcurrencyGroupOf({ ref, runId, runner }));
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

  it("puts every macOS job in a bounded group and lets branches fill all 5 Macs", async () => {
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
    expect(audit.matrixFallbacks).toHaveLength(2);
    for (const { group, jobId } of audit.matrixFallbacks) {
      expect(group).toContain(`unbounded-{0}-${jobId}-{1}`);
      expect(group).not.toContain("github.job");
    }
    expect(audit.plannedMacGroups).toHaveLength(1);
    for (const group of audit.plannedMacGroups) {
      expect(group).toContain("needs.plan.outputs.mac_packaged_concurrency");
      expect(group).not.toContain(MAC_PROMOTE_SLOT_GROUP);
    }
    expect(audit.staticLiteralGroups).toHaveLength(9);
    for (const group of audit.staticLiteralGroups) {
      expect(group).not.toContain("${{");
    }

    expect(audit.boundedMacJobs.sort(compare)).toStrictEqual([
      "mac-recovery.yml:build",
      "mac-recovery.yml:rehearse",
      "phone-build.yml:archive",
      "portable.yml:baseline",
      "portable.yml:check",
      "portable.yml:mac-packaged",
      "release-cache.yml:warm",
      "release.yml:rehearse-recovery",
      "release.yml:release",
      "release.yml:stage",
      "windows-codex.yml:t3-stage",
      "windows-t3-isolation.yml:stage",
    ]);
    // Branches can fill all 5 hosted Macs; no Mac is held back. Bounded groups keep a branch backlog from queueing
    // ahead of a promotion, a release or the phone build. Only a release's Windows stage may use its own group.
    const RELEASE_STAGE_GROUP = "mac-slot-release-stage";
    const stageGroupJobs = [...parsedWorkflows].flatMap(([file, workflow]) =>
      Object.entries(workflow.jobs)
        .filter(([, job]) => job.concurrency?.group === RELEASE_STAGE_GROUP)
        .map(([jobId]) => `${file}:${jobId}`)
    );
    expect(stageGroupJobs).toStrictEqual(["release.yml:stage"]);
    audit.nonPromoteMacGroups.delete(RELEASE_STAGE_GROUP);
    expect([...audit.nonPromoteMacGroups].sort(compare)).toStrictEqual([
      "mac-slot-branch-0",
      "mac-slot-branch-1",
      "mac-slot-branch-2",
      "mac-slot-branch-3",
      "mac-slot-branch-4",
      "mac-slot-main",
      "mac-slot-release",
    ]);
  });
});
