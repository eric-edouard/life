// The promotion rehearsal's repair cases: autofix, one coordinator per batch, rounds, attribution, launches, infrastructure.
import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { stepPromotion } from "./promotion";
import { loggerOf, promotionLogPathOf, squashOf } from "./promotion-io";
import type { Rehearsal } from "./promotion-rehearsal-fixture";
import {
  advance,
  CASE_TIMEOUT_MS,
  CLAIM_WAIT_MINUTES,
  CREATED_AT,
  coordinate,
  failJobEarly,
  failNextBatch,
  failRecheck,
  fakeSha,
  finishRecheck,
  finishRun,
  git,
  ioOf,
  landHotfix,
  landReviewed,
  promoteNextBatch,
  RUN_LOOKUP_WAIT_MINUTES,
  rehearsalOf,
  repairs,
  SILENT_COORDINATOR_MINUTES,
  starveJob,
  step,
  tip,
  WORKFLOW_RUNS,
} from "./promotion-rehearsal-fixture";
import {
  claimRepair,
  REPAIR_CAUSE_PREFIX,
  RUN_STILL_RUNNING,
  reportRepair,
} from "./promotion-repair";
import { findRun, latestRunOf } from "./promotion-run";
import type { PromotionState } from "./promotion-state";
import { readState, writeState } from "./promotion-state";

setDefaultTimeout(CASE_TIMEOUT_MS);

describe("promotion rehearsal: repair", () => {
  it("reruns a never-started job on its run, then collects evidence and launches one coordinator a duplicate cannot claim", async () => {
    await using r = await rehearsalOf();
    r.autofixPatch = "diff --git a/bad.md b/bad.md\n";
    await landReviewed(r, "bad.md", "bad");
    advance(r);
    await step(r);
    // A never-started job reruns on the same run, without a model.
    starveJob(r, "Voice tests (Linux)");
    expect((await step(r)).reruns).toBe(1);
    expect(r.runs).toHaveLength(1);
    finishRun(r, "failure", "Server & script tests (Linux)");
    const failed = await step(r);
    expect(failed.phase).toBe("repairing");
    expect(failed.repair?.batch).toBe(failed.candidate);
    expect(repairs(r)).toHaveLength(1);
    expect(repairs(r)[0]).toContain("[coordinate]");
    expect(repairs(r)[0]).toContain("Static checks (Linux)");
    expect(repairs(r)[0]).toContain("repair-history.md");
    expect(repairs(r)[0]).toContain("repaired|unrepaired|retry|escalate");
    expect(repairs(r)[0]).not.toContain("never wait on them before landing");
    // repair-adds-no-type-errors: round-1 repairs that skipped the one-second type check cost a whole round.
    expect(repairs(r)[0]).toContain(
      "each fix adds no type or lint error in the files it touches"
    );
    expect(repairs(r)[0]).toContain("Only report fixes needed by this batch");
    const evidence = failed.repair?.evidence ?? "";
    expect(await Bun.file(join(evidence, "failure.md")).exists()).toBe(true);
    expect(await Bun.file(join(evidence, "autofix.patch")).text()).toContain(
      "bad.md"
    );
    // The coordinator claims; a duplicate coordinator is refused.
    const batch = failed.repair?.batch ?? "";
    await claimRepair(r.common, batch, "thread-1", r.clock);
    await expect(claimRepair(r.common, batch, "thread-dup")).rejects.toThrow(
      "already claimed"
    );
    expect(r.mails).toHaveLength(0);
  });
});

describe("promotion rehearsal: repair pinned batch", () => {
  it("keeps the failed batch pinned while main moves, runs one coordinator and promotes one combined recheck", async () => {
    await using r = await rehearsalOf();
    const before = tip(r, "production");
    await landReviewed(r, "bad.md", "bad");
    const failed = await failNextBatch(r);
    const batch = failed.repair?.batch ?? "";
    await claimRepair(r.common, batch, "thread-1", r.clock);
    // Builders keep landing; the promoter starts nothing new and counts nothing.
    const runs = r.runs.length;
    await landReviewed(r, "feature.md", "unrelated feature");
    advance(r);
    const waiting = await step(r);
    expect(waiting.phase).toBe("repairing");
    expect(waiting.repair?.rounds).toBe(0);
    expect(r.runs).toHaveLength(runs);
    expect(repairs(r)).toHaveLength(1);
    // The coordinator lands a fix through main and reports.
    const fix = await landReviewed(r, "bad.md", "fixed");
    const report = {
      batch,
      by: "thread-1",
      causes: JSON.stringify([
        { id: "server-test", landed: [fix], status: "fixed", workers: ["w-1"] },
      ]),
      outcome: "repaired",
    };
    await reportRepair(r.common, report);
    // A repeated identical report (a lost response) changes nothing; another report or reporter is refused.
    await reportRepair(r.common, report);
    await expect(
      reportRepair(r.common, { ...report, outcome: "unrepaired" })
    ).rejects.toThrow("already reported");
    await expect(
      reportRepair(r.common, { ...report, by: "thread-dup" })
    ).rejects.toThrow("Only the coordinator that claimed");
    expect(
      (await readState(r.common)).repair?.causes[0]?.workers
    ).toStrictEqual(["w-1"]);
    // One combined recheck in the same step (no interval wait): the batch plus its fix, without the later feature.
    const recheck = await step(r);
    expect(recheck).toMatchObject({ phase: "hosted", pinned: batch });
    expect(git(r.trusted, "rev-parse", `${recheck.candidate}^`)).toBe(batch);
    expect(r.runs).toHaveLength(runs + 1);
    const promoted = await finishRecheck(r);
    expect(promoted.phase).toBe("idle");
    expect(promoted.repair).toBeUndefined();
    expect(tip(r, "production")).toBe(recheck.candidate ?? "");
    expect(tip(r, "production")).not.toBe(before);
    expect(r.mails).toHaveLength(0);
  });
});

describe("promotion rehearsal: repair escalation", () => {
  it("escalates once after two unsuccessful attempts and resumes after a real fix", async () => {
    await using r = await rehearsalOf();
    const before = tip(r, "production");
    await landReviewed(r, "bad.md", "bad");
    await failNextBatch(r);
    const attempt = await landReviewed(r, "try.md", "attempt one");
    await coordinate(r, "thread-1", "repaired", [
      { id: "server-test", landed: [attempt], status: "fixed" },
    ]);
    const second = await failRecheck(r);
    expect(second.phase).toBe("repairing");
    expect(second.repair?.rounds).toBe(1);
    expect(repairs(r)).toHaveLength(2);
    expect(repairs(r)[1]).toContain("round 2");
    // The same cause recurred and the second coordinator gives up on it: two failed attempts stop the loop once.
    await coordinate(r, "thread-2", "unrepaired", [
      { id: "server-test", status: "unfixed" },
    ]);
    const stopped = await step(r);
    expect(stopped.phase).toBe("escalated");
    expect(r.mails).toHaveLength(1);
    advance(r);
    await step(r);
    expect(repairs(r)).toHaveLength(2);
    expect(r.mails).toHaveLength(1);
    expect(tip(r, "production")).toBe(before);
    // Resumed after a real fix, the batch includes the fix and everything after it.
    await writeFile(
      join(r.common, "life-promotion.json"),
      JSON.stringify({
        ...(await readState(r.common)),
        phase: "idle",
        repair: undefined,
      })
    );
    const fixed = await landReviewed(r, "bad.md", "fixed");
    const resumed = await promoteNextBatch(r);
    expect(tip(r, "production")).toBe(fixed);
    expect(resumed.repair).toBeUndefined();
  });
});

const THIRD_ROUND = 3;
const UNCERTAIN_WAIT_MINUTES = 31;

/** One round: the coordinator lands a fix for the same cause and the combined recheck still fails. */
const fixThenFail = async (
  r: Rehearsal,
  thread: string,
  file: string
): Promise<void> => {
  const fix = await landReviewed(r, file, "an attempt");
  await coordinate(r, thread, "repaired", [
    { id: "server-test", landed: [fix], status: "fixed" },
  ]);
  await failRecheck(r);
};

describe("promotion rehearsal: exhausted cause", () => {
  it("tells the coordinator after two fixes of one cause not to repair it a third time", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    await failNextBatch(r);
    await fixThenFail(r, "thread-1", "one.md");
    await fixThenFail(r, "thread-2", "two.md");
    const [, second, third] = repairs(r);
    expect(repairs(r)).toHaveLength(THIRD_ROUND);
    expect(third).toContain("Cause server-test already had 2 fixes");
    expect(second).not.toContain("already had");
    await coordinate(r, "thread-3", "unrepaired", [
      { id: "server-test", status: "unfixed" },
    ]);
    // The escalation mail is refused: the promoter keeps it until the mail command accepts it.
    Object.assign(r, { isMailDown: true });
    const escalated = await step(r);
    expect(escalated.phase).toBe("escalated");
    expect(escalated.unsentMail).toBeDefined();
    Object.assign(r, { isMailDown: false });
    expect((await step(r)).unsentMail).toBeUndefined();
    expect(r.mails).toHaveLength(1);
  });
});

describe("promotion rehearsal: repair attribution", () => {
  it("counts attempts per cause: unrelated failures in later work never stop the loop, and an unlanded fix fails", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    await failNextBatch(r);
    // Round 1 claims a fix that never reached main. The report is refused before anything is written, so the
    // coordinator can correct a mistyped sha at once; a fixed cause naming no commit is refused the same way.
    const unlandedReport = [
      { id: "a", landed: [fakeSha("d")], status: "fixed" as const },
    ];
    await expect(
      coordinate(r, "thread-1", "repaired", unlandedReport)
    ).rejects.toThrow(`Not on main, so not a fix: a: ${fakeSha("d")}`);
    await expect(
      coordinate(r, "thread-1", "repaired", [{ id: "a", status: "fixed" }])
    ).rejects.toThrow("a: no landed commit");
    const refused = await readState(r.common);
    expect(refused.repair?.reported).toBeUndefined();
    expect(refused.repair?.causes).toStrictEqual([]);
    // The promoter still judges for itself: a stored report whose fix main does not hold fails that cause once,
    // and a new round starts.
    const open = refused.repair;
    if (open === undefined) {
      throw new Error("the batch is no longer repairing");
    }
    const stored: PromotionState = {
      ...refused,
      repair: {
        ...open,
        causes: unlandedReport.map((cause) => ({
          ...cause,
          attempts: 1,
          failed: 0,
        })),
        reported: { by: "thread-1", digest: "stored", outcome: "repaired" },
      },
    };
    await writeState(r.common, stored, r.clock);
    const unlanded = await step(r);
    expect(unlanded.repair?.causes[0]).toMatchObject({
      failed: 1,
      status: "unfixed",
    });
    expect(repairs(r)).toHaveLength(2);
    // Round 2 fixes A; the recheck fails on a second cause (B); round 3 fixes B cleanly onto the pinned batch; the recheck then passes.
    await landReviewed(r, "new.md", "unrelated main work stays out");
    const fixA = await landReviewed(r, "bad.md", "fixed");
    await coordinate(r, "thread-2", "repaired", [
      { id: "a", landed: [fixA], status: "fixed" },
    ]);
    await failRecheck(r);
    const fixB = await landReviewed(r, "fix-b.md", "fixed too");
    await coordinate(r, "thread-3", "repaired", [
      { id: "b", landed: [fixB], status: "fixed" },
    ]);
    const recheck = await step(r);
    const picked = recheck.candidate ?? "";
    expect(recheck.phase).toBe("hosted");
    await finishRecheck(r);
    expect(tip(r, "production")).toBe(picked);
    expect(r.mails).toHaveLength(0);
  });

  it("relaunches a claimed coordinator that never reports", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    const failed = await failNextBatch(r);
    await claimRepair(
      r.common,
      failed.repair?.batch ?? "",
      "thread-1",
      r.clock
    );
    advance(r, SILENT_COORDINATOR_MINUTES);
    const relaunched = await step(r);
    expect(relaunched.repair?.launches).toBe(2);
    expect(relaunched.repair?.claimedBy).toBeUndefined();
    expect(repairs(r)).toHaveLength(2);
  });
});

describe("promotion rehearsal: deterministic autofix", () => {
  it("takes the verified main squash, never the formatter PR head", () => {
    const sha = fakeSha("a");
    expect(
      squashOf(`Verified remote squash ${sha} on origin/main for #1\n`)
    ).toBe(sha);
    expect(squashOf(`Reviewed head: ${sha}`)).toBe("");
  });
  it("lands the formatters' fix and rechecks before any model, once per lineage", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "style.ts", "unformatted");
    r.autofixFile = "style.ts";
    const fixed = await failNextBatch(r);
    expect(fixed.phase).toBe("hosted");
    expect(fixed.candidate).toBe(tip(r, "main"));
    expect(fixed.autofixedFrom).toBeDefined();
    await landReviewed(r, "later.md", "broken");
    finishRun(r, "success");
    await step(r);
    expect(tip(r, "production")).toBe(fixed.candidate ?? "");
    expect(r.agents).toHaveLength(0);
  });

  it("hands a failure the formatters could not fix to one coordinator", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "style.ts", "unformatted");
    r.autofixFile = "style.ts";
    await failNextBatch(r);
    const still = await failRecheck(r);
    expect(still.phase).toBe("repairing");
    expect(repairs(r)).toHaveLength(1);
  });
});

describe("promotion rehearsal: repair launches", () => {
  it("retries an unclaimed or failed coordinator launch without duplicating it, then escalates", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    r.agentFailures = 1;
    const down = await failNextBatch(r);
    expect(down.phase).toBe("repairing");
    expect(down.repair?.launches).toBe(1);
    expect(repairs(r)).toHaveLength(0);
    // Restarts before the 10-minute claim window (at 9 min): no relaunch.
    advance(r, 9);
    await step(r);
    expect(repairs(r)).toHaveLength(0);
    // At 10 minutes: relaunches.
    advance(r, 1);
    const relaunched = await step(r);
    expect(relaunched.repair?.launches).toBe(2);
    expect(repairs(r)).toHaveLength(1);
    // That launch was lost (never claims): one more, then escalate.
    advance(r, CLAIM_WAIT_MINUTES);
    await step(r);
    expect(repairs(r)).toHaveLength(2);
    advance(r, CLAIM_WAIT_MINUTES);
    expect((await step(r)).phase).toBe("escalated");
    expect(repairs(r)).toHaveLength(2);
    expect(r.mails).toHaveLength(1);
  });
});

describe("promotion rehearsal: repair infrastructure", () => {
  it("reruns never-started jobs six times on one run, then mails without a new run", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "j.md", "j");
    advance(r);
    await step(r);
    for (let fault = 1; fault <= 6; fault += 1) {
      // GitHub ends an unstarted job as cancelled or as failed: neither is the code.
      starveJob(
        r,
        "iOS & macOS Swift checks (macOS)",
        fault % 2 === 0 ? "failure" : "cancelled"
      );
      // eslint-disable-next-line no-await-in-loop -- each step reads the run the last one reran.
      expect(await step(r)).toMatchObject({ phase: "hosted", reruns: fault });
    }
    starveJob(r, "iOS & macOS Swift checks (macOS)");
    expect((await step(r)).phase).toBe("escalated");
    expect(r.runs).toHaveLength(1);
    expect(r.mails).toHaveLength(1);
    expect(r.agents).toHaveLength(0);
  });

  it("does not rerun a job that started and hung: a new run proves the same snapshot", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "j.md", "j");
    advance(r);
    const started = await step(r);
    finishRun(r, "cancelled", "iOS & macOS Swift checks (macOS)");
    const retry = await step(r);
    expect(retry).toMatchObject({ infra: 1, phase: "approval" });
    expect(retry.reruns).toBeUndefined();
    expect(retry.candidate).toBe(started.candidate);
    expect(r.runs[0]?.status).toBe("completed");
  });

  it("retries infrastructure failures on the same snapshot without a model", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "j.md", "j");
    advance(r);
    const started = await step(r);
    // The run never appears (lost dispatch): retry the same candidate.
    r.runs.length = 0;
    advance(r, RUN_LOOKUP_WAIT_MINUTES);
    const retry = await step(r);
    expect(retry.phase).toBe("approval");
    expect(retry.infra).toBe(1);
    const again = await step(r);
    expect(again.phase).toBe("hosted");
    expect(again.candidate).toBe(started.candidate);
    finishRun(r, "success");
    await step(r);
    expect(tip(r, "production")).toBe(started.candidate ?? "");
    expect(r.agents).toHaveLength(0);
  });

  it("counts a run GitHub stops answering for as infrastructure, after a bounded wait", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "k.md", "k");
    advance(r);
    const started = await step(r);
    finishRun(r, "success");
    Object.assign(r, { isGitHubDown: true });
    expect((await step(r)).phase).toBe("hosted");
    advance(r, RUN_LOOKUP_WAIT_MINUTES);
    const retry = await step(r);
    expect(retry.phase).toBe("approval");
    expect(retry.infra).toBe(1);
    expect(retry.candidate).toBe(started.candidate);
    expect(r.agents).toHaveLength(0);
  });
});

const EPOCH = Date.parse("2026-01-01T00:00:00Z");
const SECOND = 1000;
const SKEWED_SECONDS = 30;
const EARLIER_RUN = 41;

describe("promotion rehearsal: dispatch correlation", () => {
  it("never takes a run that existed before this dispatch for its own", () => {
    const at = (seconds: number): string =>
      new Date(EPOCH + seconds * SECOND).toISOString();
    const io = {
      gh: () => ({
        code: 0,
        stderr: "",
        stdout: JSON.stringify({
          [WORKFLOW_RUNS]: [{ [CREATED_AT]: at(0), id: EARLIER_RUN }],
        }),
      }),
      repository: "owner/life",
    };
    const dispatch = {
      branch: "promote/x",
      candidate: "c",
      lastStart: Date.parse(at(SKEWED_SECONDS)),
    };
    // An earlier run inside the clock skew: taken without knowing the runs before dispatch, never with it.
    // An unreadable baseline is no baseline: dispatch waits for it instead of guessing none.
    expect(latestRunOf(io, dispatch)).toBe(EARLIER_RUN);
    for (const answer of [
      { code: 1, stderr: "502", stdout: "" },
      { code: 0, stderr: "", stdout: "{}" },
      { code: 0, stderr: "", stdout: "<html>" },
    ]) {
      expect(
        latestRunOf({ ...io, gh: () => answer }, dispatch)
      ).toBeUndefined();
    }
    expect(findRun(io, dispatch)).toBe(EARLIER_RUN);
    expect(findRun(io, { ...dispatch, priorRun: EARLIER_RUN })).toBeUndefined();
  });
});

/** Leaves a main landing's record behind, as a failed squash does: only a person reconciles it. */
const leaveMainRecord = (r: Rehearsal, pr: string): Promise<number> =>
  Bun.write(
    join(r.common, "life-publication.json"),
    JSON.stringify({
      branch: "main",
      phase: "publishing",
      pid: 1,
      start: "gone",
      target: pr,
    })
  );

describe("promotion rehearsal: uncertain write", () => {
  it("mails the owner once per blocked write, retries a refused mail, and resumes after a reconcile", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "m.md", "m");
    await leaveMainRecord(r, "7");
    advance(r);
    expect((await step(r)).phase).toBe("idle");
    advance(r, UNCERTAIN_WAIT_MINUTES);
    // A mail the command refuses is retried, never marked sent.
    Object.assign(r, { isMailDown: true });
    expect((await step(r)).uncertain?.isMailed).toBe(false);
    Object.assign(r, { isMailDown: false });
    await step(r);
    await step(r);
    expect(r.mails).toHaveLength(1);
    // A different blocked write gets its own clock and its own mail.
    await leaveMainRecord(r, "8");
    expect((await step(r)).uncertain?.isMailed).toBe(false);
    advance(r, UNCERTAIN_WAIT_MINUTES);
    await step(r);
    expect(r.mails).toHaveLength(2);
    await rm(join(r.common, "life-publication.json"));
    const resumed = await step(r);
    expect(resumed.uncertain).toBeUndefined();
    expect(resumed.phase).toBe("hosted");
  });

  it("alerts about one unchanged blocked write even when its error text varies every step", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "n.md", "n");
    await leaveMainRecord(r, "9");
    const base = ioOf(r);
    let seconds = 0;
    const io = {
      ...base,
      publication: (args: string[]) => {
        seconds += 1;
        return args.join(" ") === "reconcile main"
          ? Promise.resolve({
              code: 1,
              out: `fetch timed out after ${seconds}s`,
            })
          : base.publication(args);
      },
    };
    advance(r);
    await stepPromotion(io);
    advance(r, UNCERTAIN_WAIT_MINUTES);
    await stepPromotion(io);
    expect(r.mails).toHaveLength(1);
  });
});

describe("promotion rehearsal: early repair", () => {
  it("starts repair on the first failed job while the run still runs, and cancels the doomed run once repaired", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    advance(r);
    await step(r);
    failJobEarly(r, "Voice tests (Linux)");
    const failed = await step(r);
    const doomedRunId = r.runs.at(-1)?.id ?? 0;
    expect(r.runs.at(-1)?.status).toBe("in_progress");
    expect(r.cancelledRuns).toStrictEqual([]);
    expect(failed.phase).toBe("repairing");
    expect(failed.note).toContain(RUN_STILL_RUNNING);
    expect(repairs(r)).toHaveLength(1);
    expect(repairs(r)[0]).toContain("It is still running");
    expect(repairs(r)[0]).toContain("do not wait on slow remaining jobs");
    const evidence = failed.repair?.evidence ?? "";
    const logs = await Bun.file(join(evidence, "failed-jobs.log")).text();
    expect(logs).toContain("=== Voice tests (Linux)");
    expect(logs).toContain("synthetic failed job log");
    const runs = (await readdir(join(r.common, "life-promotion"))).filter(
      (f: string): boolean => f.includes("-run-")
    );
    expect(runs).toHaveLength(1);
    // Coordinator reports repaired while the doomed run is still running: next step cancels it and starts Round 2.
    const fix = await landReviewed(r, "bad.md", "fixed");
    await coordinate(r, "thread-1", "repaired", [
      { id: "voice-test", landed: [fix], status: "fixed" },
    ]);
    const recheck = await step(r);
    expect(r.cancelledRuns).toStrictEqual([doomedRunId]);
    expect(r.runs[0]?.conclusion).toBe("cancelled");
    expect(recheck.phase).toBe("hosted");
    expect(r.runs).toHaveLength(2);
  });

  it("cancels a doomed promotion run immediately when Static checks fails early", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.ts", "bad");
    advance(r);
    await step(r);
    failJobEarly(r, "Static checks (Linux)");
    const failed = await step(r);
    const doomedRunId = r.runs.at(-1)?.id ?? 0;
    expect(r.cancelledRuns).toStrictEqual([doomedRunId]);
    expect(r.runs.at(-1)?.conclusion).toBe("cancelled");
    expect(failed.phase).toBe("repairing");
    expect(failed.note).not.toContain(RUN_STILL_RUNNING);
    expect(repairs(r)).toHaveLength(1);
    expect(repairs(r)[0]).not.toContain("It is still running");
  });
});

describe("promotion rehearsal: idle main", () => {
  it("makes no model call and starts no run while main has no new commit", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "feature.md", "feature");
    expect((await promoteNextBatch(r)).phase).toBe("idle");
    const agents = r.agents.length;
    const runs = r.runs.length;
    const DayMinutes = 1440;
    advance(r, DayMinutes);
    await step(r);
    await step(r, true);
    expect(r.agents).toHaveLength(agents);
    expect(r.runs).toHaveLength(runs);
  });
});

describe("promotion rehearsal: versions", () => {
  it("names each promotion by its next patch, titles its run and tags production once per promotion", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "feature.md", "feature");
    const first = await promoteNextBatch(r);
    expect(r.runs.at(-1)?.branch).toBe("promote/v0.0.1");
    expect(r.runs.at(-1)?.title).toBe("Promote v0.0.1 · 1 change");
    const tags = (): string =>
      git(r.origin, "tag", "--points-at", tip(r, "production"));
    expect(tags()).toBe("v0.0.1");
    expect(first.phase).toBe("idle");
    // An idle step never re-tags a tagged tip; the next promotion is the next patch.
    await step(r);
    expect(git(r.origin, "tag", "--list", "v*")).toBe("v0.0.1");
    await landReviewed(r, "second.md", "second");
    await landReviewed(r, "third.md", "third");
    await promoteNextBatch(r);
    expect(r.runs.at(-1)?.title).toBe("Promote v0.0.2 · 2 changes");
    expect(tags()).toBe("v0.0.2");
    await landReviewed(r, "bad.md", "bad");
    await failNextBatch(r);
    expect(r.agents.at(-1)).toStartWith(
      "Promote v0.0.2 → v0.0.3: repair round 1\n"
    );
  });

  it("starts no batch while the promoted commit is untagged, so no version is taken twice", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "feature.md", "feature");
    r.isTagRefused = true;
    await promoteNextBatch(r);
    expect(git(r.origin, "tag", "--list", "v*")).toBe("");
    const runs = r.runs.length;
    await landReviewed(r, "second.md", "second");
    advance(r);
    await step(r, true);
    expect(r.runs).toHaveLength(runs);
    r.isTagRefused = false;
    await promoteNextBatch(r);
    expect(git(r.origin, "tag", "--list", "v*").split("\n")).toStrictEqual([
      "v0.0.1",
      "v0.0.2",
    ]);
    expect(r.runs.at(-1)?.title).toBe("Promote v0.0.2 · 1 change");
  });

  it("retries an approver launch that failed outright on the next step, not after the approval wait", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "scripts/gates/check.ts", "export {};\n");
    r.agentFailures = 1;
    advance(r);
    await step(r);
    expect(r.agents).toHaveLength(0);
    advance(r, 1);
    await step(r);
    expect(
      r.agents.filter((a: string): boolean => a.includes("\n[approve]\n"))
    ).toHaveLength(1);
  });
});

const TIMESTAMP_PREFIX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /u;

const parseRepairCauseLines = (
  logText: string
): { entry: unknown; isStamped: boolean }[] =>
  logText
    .split("\n")
    .filter((line: string): boolean => line.includes(REPAIR_CAUSE_PREFIX))
    .map((line: string): { entry: unknown; isStamped: boolean } => {
      const marker = line.indexOf(REPAIR_CAUSE_PREFIX);
      const entry: unknown = JSON.parse(
        line.slice(marker + REPAIR_CAUSE_PREFIX.length)
      );
      return { entry, isStamped: TIMESTAMP_PREFIX.test(line) };
    });

const createSideCommit = (r: Rehearsal, parent: string): string => {
  const tree = git(r.trusted, "rev-parse", `${parent}^{tree}`);
  return git(
    r.trusted,
    "commit-tree",
    tree,
    "-p",
    parent,
    "-m",
    "side branch commit"
  );
};

const promoteWithRealLog = async (r: Rehearsal): Promise<void> => {
  const realLogIo = { ...ioOf(r), log: loggerOf(r.common) };
  await stepPromotion(realLogIo);
  finishRun(r, "success");
  const after = await stepPromotion(realLogIo);
  if (after.phase === "hosted") {
    finishRun(r, "success");
    await stepPromotion(realLogIo);
  }
};

const expectedCauseLogEntriesOf = (commits: {
  batch: string;
  diverged: string;
  fix: string;
  missing: string;
  prior: string;
}): unknown[] => [
  {
    batch: commits.batch,
    by: "thread-1",
    candidate: commits.batch,
    id: "server-test",
    landed: [
      { isAfterCandidate: true, relation: "after", sha: commits.fix },
      { isAfterCandidate: false, relation: "before", sha: commits.prior },
      { isAfterCandidate: false, relation: "at", sha: commits.batch },
    ],
    outcome: "repaired",
    round: 1,
    status: "fixed",
    workers: ["w-1"],
  },
  {
    batch: commits.batch,
    by: "thread-1",
    candidate: commits.batch,
    id: "flaky-note",
    landed: [
      { isAfterCandidate: false, relation: "diverged", sha: commits.diverged },
      { isAfterCandidate: false, relation: "unknown", sha: commits.missing },
    ],
    outcome: "repaired",
    round: 1,
    status: "unfixed",
    workers: ["w-2"],
  },
];

describe("promotion rehearsal: repair cause log", () => {
  it("appends one promotion log line per reported cause with ancestry against the candidate and keeps them after promotion", async () => {
    await using r = await rehearsalOf();
    const prior = await landReviewed(r, "prior.md", "prior");
    await landReviewed(r, "bad.md", "bad");
    const batch = (await failNextBatch(r)).repair?.batch ?? "";
    await claimRepair(r.common, batch, "thread-1", r.clock);
    const fix = await landReviewed(r, "bad.md", "fixed");
    const diverged = createSideCommit(r, prior);
    const missing = fakeSha("e");
    const report = {
      batch,
      by: "thread-1",
      causes: JSON.stringify([
        {
          id: "server-test",
          landed: [fix, prior, batch],
          status: "fixed",
          workers: ["w-1"],
        },
        {
          id: "flaky-note",
          landed: [diverged, missing],
          status: "unfixed",
          workers: ["w-2"],
        },
      ]),
      outcome: "repaired",
    };
    await reportRepair(r.common, report);
    await reportRepair(r.common, report);
    await promoteWithRealLog(r);
    expect((await readState(r.common)).repair).toBeUndefined();
    const logText = await Bun.file(promotionLogPathOf(r.common)).text();
    const logged = parseRepairCauseLines(logText);
    expect(logText).toContain("promoted ");
    expect(logged.every((item): boolean => item.isStamped)).toBe(true);
    expect(logged.map((item): unknown => item.entry)).toStrictEqual(
      expectedCauseLogEntriesOf({ batch, diverged, fix, missing, prior })
    );
  });
});

describe("promotion rehearsal: repair cause log never blocks a report", () => {
  it("records the report when the cause log cannot be written", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    const batch = (await failNextBatch(r)).repair?.batch ?? "";
    await claimRepair(r.common, batch, "thread-1", r.clock);
    const fix = await landReviewed(r, "bad.md", "fixed");
    const logPath = promotionLogPathOf(r.common);
    await rm(logPath, { force: true });
    await mkdir(logPath, { recursive: true });
    await reportRepair(r.common, {
      batch,
      by: "thread-1",
      causes: JSON.stringify([
        { id: "server-test", landed: [fix], status: "fixed" },
      ]),
      outcome: "repaired",
    });
    const causeIds = (await readState(r.common)).repair?.causes.map(
      (cause): string => cause.id
    );
    expect(causeIds).toStrictEqual(["server-test"]);
  });
});

describe("promotion rehearsal: repair cause log across rounds", () => {
  it("tracks the latest failed candidate separately from the original batch across repair rounds", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    const batch = (await failNextBatch(r)).repair?.batch ?? "";
    const fixOne = await landReviewed(r, "try.md", "round one");
    await coordinate(r, "thread-1", "repaired", [
      { id: "server-test", landed: [fixOne], status: "fixed" },
    ]);
    const secondCandidate = (await failRecheck(r)).candidate ?? "";
    expect(secondCandidate).not.toBe(batch);
    const fixTwo = await landReviewed(r, "bad.md", "round two");
    await coordinate(r, "thread-2", "repaired", [
      { id: "server-test", landed: [fixOne, fixTwo], status: "fixed" },
    ]);
    await promoteWithRealLog(r);
    expect((await readState(r.common)).repair).toBeUndefined();
    const logText = await Bun.file(promotionLogPathOf(r.common)).text();
    const logged = parseRepairCauseLines(logText);
    expect(logged.map((item): unknown => item.entry)).toStrictEqual([
      {
        batch,
        by: "thread-1",
        candidate: batch,
        id: "server-test",
        landed: [{ isAfterCandidate: true, relation: "after", sha: fixOne }],
        outcome: "repaired",
        round: 1,
        status: "fixed",
        workers: [],
      },
      {
        batch,
        by: "thread-2",
        candidate: secondCandidate,
        id: "server-test",
        landed: [
          { isAfterCandidate: false, relation: "at", sha: fixOne },
          { isAfterCandidate: true, relation: "after", sha: fixTwo },
        ],
        outcome: "repaired",
        round: 2,
        status: "fixed",
        workers: [],
      },
    ]);
    const history = await Bun.file(
      join(r.common, "life-promotion", `${batch}-repair`, "repair-history.md")
    ).text();
    expect(history).toContain("Round 1");
    expect(history).toContain("Round 2");
    expect(history).toContain("server-test(fixed:");
  });
});

describe("promotion rehearsal: full proof on repair and flake retry", () => {
  it("dispatches full 4-group proof directly on repair without a scoped precheck", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "app.txt", "broken\n");
    advance(r);
    await step(r);
    expect(r.runs.at(-1)?.group).toBe("all");
    finishRun(r, "failure", "iOS & macOS Swift checks (macOS)");
    expect((await step(r)).phase).toBe("repairing");

    const fix = await landReviewed(r, "app.txt", "fixed\n");
    await coordinate(r, "coord-1", "repaired", [
      { id: "swift-fix", landed: [fix], status: "fixed" },
    ]);

    const recheck = await step(r);
    expect(recheck.phase).toBe("hosted");
    expect(r.runs.at(-1)?.group).toBe("all");

    finishRun(r, "success");
    const done = await step(r);
    expect(done.phase).toBe("idle");
    expect(tip(r, "production")).toBe(recheck.candidate ?? "");
  });

  it("handles flake retry: persists flakeRetriedFor, cancels still-running run, dispatches full proof, is idempotent, and refuses 2nd retry or exhausted cause", async () => {
    await using r = await rehearsalOf();
    const candidate = await landReviewed(r, "flake.md", "flake");
    advance(r);
    await step(r);
    const firstRunId = r.runs.at(-1)?.id ?? 0;
    // Fail one job early while the run is still running.
    failJobEarly(r, "Voice tests (Linux)");
    const repairing = await step(r);
    expect(repairing.phase).toBe("repairing");
    expect(repairing.note).toContain(RUN_STILL_RUNNING);
    const batch = repairing.repair?.batch ?? "";

    await claimRepair(r.common, batch, "coord-flake", r.clock);
    const retryReport = {
      batch,
      by: "coord-flake",
      causes: JSON.stringify([{ id: "voice-flake", status: "unfixed" }]),
      outcome: "retry",
    };
    await reportRepair(r.common, retryReport);
    // Duplicate identical retry report is an idempotent no-op.
    await reportRepair(r.common, retryReport);

    const dispatched = await step(r);
    expect(dispatched.phase).toBe("hosted");
    expect(dispatched.candidate).toBe(candidate);
    expect(dispatched.flakeRetriedFor).toBe(candidate);
    expect(dispatched.repair?.rounds).toBe(1);
    expect(dispatched.repair?.causes).toStrictEqual([]);
    expect(r.cancelledRuns).toContain(firstRunId);
    expect(r.runs.at(-1)?.group).toBe("all");
    expect(r.logs.some((line) => line.startsWith("flake retry "))).toBe(true);

    // If the exact same candidate fails again, a 2nd flake retry is refused.
    finishRun(r, "failure", "Voice tests (Linux)");
    const repairing2 = await step(r);
    expect(repairing2.phase).toBe("repairing");
    expect(repairing2.flakeRetriedFor).toBe(candidate);
    await claimRepair(r.common, batch, "coord-flake-2", r.clock);
    await expect(
      reportRepair(r.common, { ...retryReport, by: "coord-flake-2" })
    ).rejects.toThrow("Flake retry already used");

    // A cause that already exhausted MAX_REPAIR_ATTEMPTS is also refused for retry on a new candidate.
    if (repairing2.repair === undefined) {
      throw new Error("expected active repair");
    }
    await writeState(
      r.common,
      {
        ...repairing2,
        candidate: fakeSha("c"),
        flakeRetriedFor: undefined,
        repair: {
          ...repairing2.repair,
          causes: [
            { attempts: 2, failed: 1, id: "exhausted-cause", status: "fixed" },
          ],
          claimedBy: "coord-flake-2",
          reported: undefined,
        },
      },
      r.clock
    );
    await expect(
      reportRepair(r.common, {
        batch,
        by: "coord-flake-2",
        causes: JSON.stringify([{ id: "exhausted-cause", status: "unfixed" }]),
        outcome: "retry",
      })
    ).rejects.toThrow("Cannot retry exhausted cause");
  });

  it("preserves the exact failed candidate SHA on flake retry after a mixed-cause unrepaired round and still honors hotfix repinning", async () => {
    await using r = await rehearsalOf();
    const candidate = await landReviewed(r, "mixed.md", "broken");
    const repairing1 = await failNextBatch(r);
    const batch = repairing1.repair?.batch ?? "";
    expect(batch).toBe(candidate);

    // Round 1 lands a partial fix for cause-a but leaves cause-b unrepaired.
    const fixOne = await landReviewed(r, "partial.md", "partial fix");
    await coordinate(r, "coord-1", "unrepaired", [
      { id: "cause-a", landed: [fixOne], status: "fixed" },
      { id: "cause-b", status: "unfixed" },
    ]);
    const repairing2 = await step(r);
    expect(repairing2.phase).toBe("repairing");
    expect(repairing2.candidate).toBe(candidate);

    // Round 2 classifies the remaining failure as a flake: retry MUST re-dispatch exact `candidate`,
    // NOT rebuild a new SHA from accumulated round-1 fixes.
    await coordinate(r, "coord-2", "retry", [
      { id: "cause-b", status: "unfixed" },
    ]);
    const dispatched = await step(r);
    expect(dispatched.phase).toBe("hosted");
    expect(dispatched.candidate).toBe(candidate);
    expect(dispatched.flakeRetriedFor).toBe(candidate);
    expect(r.runs.at(-1)?.headSha).toBe(candidate);
    expect(r.runs.at(-1)?.group).toBe("all");

    // Hotfix safeguard: if production moves before a flake retry dispatches, it repins instead of dispatching stale candidate.
    await using rHotfix = await rehearsalOf();
    const hotfixCandidate = await landReviewed(rHotfix, "hot.md", "hot");
    await failNextBatch(rHotfix);
    const partialFix = await landReviewed(rHotfix, "part2.md", "part2");
    await coordinate(rHotfix, "coord-h1", "unrepaired", [
      { id: "cause-a", landed: [partialFix], status: "fixed" },
      { id: "cause-b", status: "unfixed" },
    ]);
    await step(rHotfix);
    await coordinate(rHotfix, "coord-h2", "retry", [
      { id: "cause-b", status: "unfixed" },
    ]);
    const runsBefore = rHotfix.runs.length;
    await landHotfix(rHotfix);
    const afterHotfix = await step(rHotfix);
    expect(afterHotfix.phase).toBe("idle");
    expect(afterHotfix.note).toContain("production moved");
    expect(rHotfix.runs).toHaveLength(runsBefore);
    expect(afterHotfix.flakeRetriedFor).toBe(hotfixCandidate);
  });

  it("escalates immediately on outcome escalate without burning a retry round, cancels any running job, and rejects missing unfixed causes", async () => {
    await using r = await rehearsalOf();
    const candidate = await landReviewed(r, "entangled.md", "broken");
    const repairing = await failNextBatch(r);
    const batch = repairing.repair?.batch ?? "";
    expect(batch).toBe(candidate);
    const repairLaunchesBefore = repairs(r).length;

    await claimRepair(r.common, batch, "coord-esc-1", r.clock);
    // Rejects escalate when no cause is marked unfixed.
    const partialFix = await landReviewed(r, "partial-esc.md", "partial");
    await expect(
      reportRepair(r.common, {
        batch,
        by: "coord-esc-1",
        causes: JSON.stringify([
          { id: "fixed-only", landed: [partialFix], status: "fixed" },
        ]),
        outcome: "escalate",
      })
    ).rejects.toThrow("at least one unfixed cause");

    // Rejects duplicate cause IDs (e.g. unfixed then fixed for the same id).
    await expect(
      reportRepair(r.common, {
        batch,
        by: "coord-esc-1",
        causes: JSON.stringify([
          { id: "dup-cause", status: "unfixed" },
          { id: "dup-cause", landed: [partialFix], status: "fixed" },
        ]),
        outcome: "escalate",
      })
    ).rejects.toThrow("Duplicate cause id(s) in report: dup-cause");

    // Still enforces refuseFixesNotOnMain for any partial fixed cause alongside an unfixed cause.
    await expect(
      reportRepair(r.common, {
        batch,
        by: "coord-esc-1",
        causes: JSON.stringify([
          { id: "bad-sha", landed: [fakeSha("d")], status: "fixed" },
          { id: "entangled-cause", status: "unfixed" },
        ]),
        outcome: "escalate",
      })
    ).rejects.toThrow("Not on main");

    // Simulate a still-running hosted job when the coordinator reports escalate.
    const runningState = await readState(r.common);
    await writeState(
      r.common,
      {
        ...runningState,
        note: "run still running; group apple failed",
        run: 4242,
      },
      r.clock
    );

    await reportRepair(r.common, {
      batch,
      by: "coord-esc-1",
      causes: JSON.stringify([
        { id: "partial-ok", landed: [partialFix], status: "fixed" },
        { id: "entangled-cause", status: "unfixed" },
      ]),
      outcome: "escalate",
    });

    const escalated = await step(r);
    expect(escalated.phase).toBe("escalated");
    expect(escalated.candidate).toBe(candidate);
    expect(escalated.pinned).toBe(repairing.pinned);
    expect(escalated.note).toContain("entangled-cause");
    expect(repairs(r)).toHaveLength(repairLaunchesBefore);
    expect(r.mails).toHaveLength(1);
    expect(r.mails[0]).toBe("Life promotion needs attention");
    expect(r.cancelledRuns).toContain(4242);

    const history = await Bun.file(
      join(r.common, "life-promotion", `${batch}-repair`, "repair-history.md")
    ).text();
    expect(history).toContain("escalate");
    expect(history).toContain("entangled-cause(unfixed)");
  });
});
