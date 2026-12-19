import { describe, expect, test as it } from "bun:test";

import { scopedHostedSteps } from "./hosted-check";
import type { HostedRunRecord } from "./hosted-proof";
import {
  canReuseHostedProof,
  hostedProofFromJobs,
  selectTrustedHostedRun,
} from "./hosted-proof";

const SHA_LEN = 40;
const HEAD_SHA = "a".repeat(SHA_LEN);
const OTHER_SHA = "b".repeat(SHA_LEN);
const RUN_IDS = {
  filtered: 101,
  scoped: 105,
  valid: 104,
  wrongSha: 102,
  wrongWorkflow: 103,
} as const;
const makeRun = (
  id: number,
  title: string,
  opts?: { event?: string; path?: string; sha?: string }
): HostedRunRecord => ({
  display_title: title,
  event: opts?.event ?? "pull_request",
  head_sha: opts?.sha ?? HEAD_SHA,
  id,
  path: opts?.path ?? ".github/workflows/portable.yml",
  status: "completed",
});

describe("base proof isolation", () => {
  it("never credits a green base job to the reviewed head", () => {
    expect(
      hostedProofFromJobs(
        makeRun(RUN_IDS.valid, "Life CI"),
        [
          {
            name: "Base / Static checks (Linux)",
            status: "completed",
            conclusion: "success",
          },
        ],
        []
      )
    ).toBeUndefined();
  });
});
describe("hosted proof consumption", () => {
  it("refuses hosted proof when the diff modifies the workflow or gate harness", () => {
    expect(canReuseHostedProof(["apps/server/src/core/clock.ts"])).toBe(true);
    expect(canReuseHostedProof(null)).toBe(false);
    for (const selector of [
      "check-scope.ts",
      "static-tests.json",
      "check-swift-targets.ts",
      "check-trees.ts",
    ]) {
      expect(
        canReuseHostedProof([
          "apps/server/example.ts",
          `scripts/gates/${selector}`,
        ])
      ).toBe(false);
    }
    expect(canReuseHostedProof([".github/workflows/portable.yml"])).toBe(false);
    expect(canReuseHostedProof(["scripts/gates/hosted-check.ts"])).toBe(false);
    expect(canReuseHostedProof(["scripts/gates/hosted-plan.ts"])).toBe(false);
    expect(canReuseHostedProof(["scripts/gates/hosted-digest.ts"])).toBe(false);
    expect(canReuseHostedProof(["scripts/gates/check.ts"])).toBe(false);
  });

  it("selects only trusted, unfiltered runs matching the exact commit SHA", () => {
    const filtered = makeRun(RUN_IDS.filtered, "Synthetic checks [filtered]", {
      event: "workflow_dispatch",
    });
    const wrongSha = makeRun(RUN_IDS.wrongSha, "Synthetic checks", {
      sha: OTHER_SHA,
    });
    const wrongWorkflow = makeRun(RUN_IDS.wrongWorkflow, "Other", {
      path: ".github/workflows/other.yml",
    });
    const valid = makeRun(RUN_IDS.valid, "Synthetic checks");
    expect(
      selectTrustedHostedRun([filtered, wrongSha, wrongWorkflow], HEAD_SHA)
    ).toBeUndefined();
    expect(
      selectTrustedHostedRun(
        [filtered, wrongSha, wrongWorkflow, valid],
        HEAD_SHA
      )?.id
    ).toBe(RUN_IDS.valid);
  });

  it("accepts scoped PR runs only for matching base and non-full checks", () => {
    const scoped = makeRun(RUN_IDS.scoped, "Life CI [scoped:58bee7e8]");
    expect(
      selectTrustedHostedRun([scoped], HEAD_SHA, {
        baseRef: "58bee7e8deadbeef",
        isFull: false,
      })?.id
    ).toBe(scoped.id);
    expect(
      selectTrustedHostedRun([scoped], HEAD_SHA, {
        baseRef: "58bee7e8deadbeef",
        isFull: true,
      })
    ).toBeUndefined();
    expect(
      selectTrustedHostedRun([scoped], HEAD_SHA, {
        baseRef: "99999999deadbeef",
        isFull: false,
      })
    ).toBeUndefined();

    const scopedBranch = makeRun(RUN_IDS.scoped, "Life CI [scoped-branch]", {
      event: "workflow_dispatch",
    });
    expect(
      selectTrustedHostedRun([scopedBranch], HEAD_SHA, {
        baseRef: "58bee7e8deadbeef",
        isFull: false,
      })
    ).toBeUndefined();
    expect(
      selectTrustedHostedRun([scopedBranch], HEAD_SHA, {
        isFull: true,
      })
    ).toBeUndefined();
    expect(selectTrustedHostedRun([scopedBranch], HEAD_SHA)).toBeUndefined();
  });

  it("credits mixed fixture and server static tests only to the scoped application job", async () => {
    const files = ["fixtures/e2e/opening.json", "apps/server/src/example.ts"];
    const application = {
      name: "Server & script tests (Linux)",
      status: "completed",
      conclusion: "success",
    };
    const lint = { ...application, name: "Static checks (Linux)" };
    const scoped = makeRun(RUN_IDS.scoped, `Life CI [scoped:${OTHER_SHA}]`);
    const selected = await scopedHostedSteps(
      "application",
      OTHER_SHA,
      files,
      "linux"
    );
    expect(
      selected.find((step) => step.name === "static tests")?.command
    ).toContain("./apps/server/");
    const covers = (
      run: HostedRunRecord,
      job = application,
      changed = files
    ): boolean =>
      hostedProofFromJobs(run, [job], changed, OTHER_SHA)?.steps.has(
        "static tests"
      ) ?? false;
    expect(covers(scoped)).toBe(true);
    expect(covers(scoped, lint)).toBe(false);
    expect(covers(scoped, { ...application, conclusion: "cancelled" })).toBe(
      false
    );
    expect(covers(scoped, application, ["package.json"])).toBe(false);
    expect(covers(makeRun(RUN_IDS.scoped, "Life CI"))).toBe(false);
    expect(
      covers(makeRun(RUN_IDS.scoped, `Life CI [scoped:${HEAD_SHA}]`))
    ).toBe(false);
    expect(covers({ ...scoped, event: "workflow_dispatch" })).toBe(false);
  });

  it("maps only successful hosted jobs to their exact synthetic steps and never includes private steps", () => {
    const proof = hostedProofFromJobs(
      makeRun(RUN_IDS.scoped, "Life CI"),
      [
        {
          conclusion: "success",
          name: "Static checks (Linux)",
          status: "completed",
        },
        {
          conclusion: "success",
          name: "Voice tests (Linux)",
          status: "completed",
        },
        {
          conclusion: "failure",
          name: "Server & script tests (Linux)",
          status: "completed",
        },
        {
          conclusion: "success",
          name: "check (apple, ubuntu-24.04)",
          status: "completed",
        },
      ],
      []
    );
    expect(proof?.runId).toBe(RUN_IDS.scoped);
    expect(proof?.groups).toStrictEqual(["static", "voice"]);
    expect(proof?.steps.has("lint")).toBe(true);
    expect(proof?.steps.has("voice test")).toBe(true);
    expect(proof?.steps.has("test")).toBe(false);
    expect(proof?.steps.has("xcodebuild")).toBe(false);
    expect(proof?.steps.has("scrub")).toBe(false);
    expect(proof?.steps.has("baselines")).toBe(false);
    expect(proof?.steps.has("voice eval")).toBe(false);
  });
});
