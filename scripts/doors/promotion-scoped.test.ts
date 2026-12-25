import { describe, expect, setDefaultTimeout, test } from "bun:test";

import {
  advance,
  CASE_TIMEOUT_MS,
  coordinate,
  finishRun,
  landReviewed,
  rehearsalOf,
  step,
  tip,
} from "./promotion-rehearsal-fixture";
import type { JobRecord, RunRecord } from "./promotion-run";
import { scopedGroupOf, verifyScopedRunOf } from "./promotion-run";

setDefaultTimeout(CASE_TIMEOUT_MS);

const job = (
  name: string,
  conclusion: string | null = "failure",
  status = "completed"
): JobRecord => ({
  conclusion,
  id: 1,
  name,
  runner_name: "GitHub Actions 1",
  status,
  steps: [{}],
});

const baseRun: RunRecord = {
  conclusion: "success",
  display_title: "Promote v0.0.1 · 1 change",
  event: "workflow_dispatch",
  head_branch: "promote/v0.0.1",
  head_sha: "a".repeat(40),
  id: 101,
  path: ".github/workflows/portable.yml",
  repository: { full_name: "owner/life" },
  status: "completed",
};

describe("scopedGroupOf", () => {
  test("maps single-group failures and returns undefined for multi-group or unknown jobs", () => {
    expect(scopedGroupOf([job("Static checks (Linux)")])).toBe("static");
    expect(scopedGroupOf([job("iOS & macOS Swift checks (macOS)")])).toBe(
      "apple"
    );
    expect(
      scopedGroupOf([
        job("Server & script tests (Linux)"),
        job("Server & script tests (macOS)"),
      ])
    ).toBe("application");
    expect(
      scopedGroupOf([
        job("Windows install & Codex proof / Build"),
        job("Windows install & Codex proof / Tray"),
      ])
    ).toBe("windows");
    expect(scopedGroupOf([])).toBeUndefined();
    expect(
      scopedGroupOf([
        job("Static checks (Linux)"),
        job("iOS & macOS Swift checks (macOS)"),
      ])
    ).toBeUndefined();
    expect(scopedGroupOf([job("Unknown job")])).toBeUndefined();
  });
});

describe("verifyScopedRunOf", () => {
  test("requires strict success on a target-group job and rejects skipped or wrong-group jobs", () => {
    const expected = {
      branch: "promote/v0.0.1",
      candidate: "a".repeat(40),
      group: "apple" as const,
      repository: "owner/life",
    };
    expect(
      verifyScopedRunOf(
        baseRun,
        [
          job("Plan checks", "success"),
          job("iOS & macOS Swift checks (macOS)", "success"),
        ],
        expected
      ).problems
    ).toEqual([]);
    expect(
      verifyScopedRunOf(
        baseRun,
        [
          job("Plan checks", "success"),
          job("iOS & macOS Swift checks (macOS)", "skipped"),
        ],
        expected
      ).problems
    ).toContain("scoped group apple has no passing job");
    expect(
      verifyScopedRunOf(
        baseRun,
        [
          job("Plan checks", "success"),
          job("Static checks (Linux)", "success"),
        ],
        expected
      ).problems
    ).toContain("scoped group apple has no passing job");
  });
});

describe("promotion rehearsal: scoped repair recheck", () => {
  test("rechecks the failed group first, then immediately dispatches full proof on the same candidate", async () => {
    await using r = await rehearsalOf();
    const broken = await landReviewed(r, "app.txt", "broken\n", "broken");
    advance(r);
    await step(r);
    expect(r.runs.at(-1)?.group).toBe("all");
    finishRun(r, "failure", "iOS & macOS Swift checks (macOS)");
    const repairing = await step(r);
    expect(repairing.phase).toBe("repairing");
    expect(repairing.repair?.repairGroup).toBe("apple");
    expect(repairing.scopedGroup).toBeUndefined();

    const fix = await landReviewed(r, "app.txt", "fixed\n", "fix swift");
    await coordinate(r, "coord-1", "repaired", [
      { id: "swift-fix", landed: [fix], status: "fixed" },
    ]);

    // First recheck dispatches only group=apple (not group=all).
    const scopedState = await step(r);
    expect(scopedState.phase).toBe("hosted");
    expect(scopedState.scopedGroup).toBe("apple");
    const scopedRun = r.runs.at(-1);
    expect(scopedRun?.group).toBe("apple");

    // Passing the scoped precheck immediately dispatches group=all on the same candidate with priorRun >= scopedRun.id.
    finishRun(r, "success");
    const fullState = await step(r);
    expect(fullState.phase).toBe("hosted");
    expect(fullState.scopedGroup).toBeUndefined();
    expect(fullState.repair?.repairGroup).toBeUndefined();
    expect(fullState.candidate).toBe(scopedState.candidate);
    expect(fullState.priorRun).toBeGreaterThanOrEqual(scopedRun?.id ?? 0);
    expect(r.runs.at(-1)?.group).toBe("all");
    expect(tip(r, "production")).not.toBe(fullState.candidate);

    // Full proof passing promotes to production.
    finishRun(r, "success");
    const done = await step(r);
    expect(done.phase).toBe("idle");
    expect(tip(r, "production")).toBe(fullState.candidate);
  });

  test("starts the next repair round without dispatching group=all when scoped precheck fails", async () => {
    await using r = await rehearsalOf();
    const broken = await landReviewed(r, "app.txt", "broken\n", "broken");
    advance(r);
    await step(r);
    finishRun(r, "failure", "Static checks (Linux)");
    await step(r);

    const fix1 = await landReviewed(
      r,
      "app.txt",
      "still-broken\n",
      "attempt 1"
    );
    await coordinate(r, "coord-1", "repaired", [
      { id: "static-lint", landed: [fix1], status: "fixed" },
    ]);
    const scoped = await step(r);
    expect(scoped.scopedGroup).toBe("static");
    expect(r.runs.at(-1)?.group).toBe("static");

    finishRun(r, "failure", "Static checks (Linux)");
    const round2 = await step(r);
    expect(round2.phase).toBe("repairing");
    expect(round2.scopedGroup).toBeUndefined();
    expect(round2.repair?.repairGroup).toBe("static");
    expect(r.runs.map((x) => x.group)).toEqual(["all", "static"]);
  });
});
