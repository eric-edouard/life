// The promotion rehearsal's picked rechecks: a failed batch is repaired on its own snapshot while main keeps moving.
import { describe, expect, it, setDefaultTimeout } from "bun:test";

import { stepPromotion } from "./promotion";
import { approve } from "./promotion-approval";
import { PICK_TRAILER, PICKED_REF } from "./promotion-candidate";
import type { Rehearsal } from "./promotion-rehearsal-fixture";
import {
  APPROVAL_TOKEN,
  advance,
  CASE_TIMEOUT_MS,
  coordinate,
  failNextBatch,
  failRecheck,
  finishRun,
  git,
  ioOf,
  landHotfix,
  landReviewed,
  MERGE_PARENT_LINE_PARTS,
  rehearsalOf,
  repairs,
  sh,
  step,
  tip,
} from "./promotion-rehearsal-fixture";
import { readState } from "./promotion-state";

setDefaultTimeout(CASE_TIMEOUT_MS);

const MAX_ROUNDS = 8;

const filesOf = (r: Rehearsal, commit: string): string[] =>
  git(r.trusted, "ls-tree", "--name-only", commit).split("\n");
const parentsOf = (r: Rehearsal, commit: string): string[] =>
  git(r.origin, "rev-list", "--parents", "-n", "1", commit).split(" ");
const treeOf = (r: Rehearsal, commit: string): string =>
  git(r.origin, "rev-parse", `${commit}^{tree}`);

/** A failed batch; then broken work lands on main before and after its fix, and the coordinator reports the fix. */
const repairBehindBrokenWork = async (
  r: Rehearsal
): Promise<{ batch: string; fix: string }> => {
  await landReviewed(r, "bad.md", "bad");
  const failed = await failNextBatch(r);
  await landReviewed(r, "broken-1.md", "broken");
  const fix = await landReviewed(r, "bad.md", "fixed");
  await landReviewed(r, "broken-2.md", "broken");
  await coordinate(r, "thread-1", "repaired", [
    { id: "server-test", landed: [fix], status: "fixed" },
  ]);
  return { batch: failed.candidate ?? "", fix };
};

/** One due step folds production into main; returns the fold and the main it folded into. */
const foldNext = async (
  r: Rehearsal
): Promise<{ before: string; fold: string }> => {
  const before = tip(r, "main");
  advance(r);
  await step(r);
  return { before, fold: tip(r, "main") };
};

describe("promotion rehearsal: picked recheck, main keeps breaking", () => {
  it("promotes exactly the batch plus its fixes while main keeps breaking", async () => {
    await using r = await rehearsalOf();
    const { batch, fix } = await repairBehindBrokenWork(r);
    expect(repairs(r)[0]).toContain(`round 1 of at most ${MAX_ROUNDS}`);
    expect(repairs(r)[0]).toContain(`pinned snapshot ${batch}`);
    const recheck = await step(r);
    const picked = recheck.candidate ?? "";
    expect(recheck).toMatchObject({ phase: "hosted", pinned: batch });
    expect(parentsOf(r, picked)).toStrictEqual([picked, batch]);
    expect(git(r.trusted, "diff", "--name-only", batch, picked)).toBe("bad.md");
    expect(git(r.trusted, "log", "-1", "--format=%B", picked)).toContain(
      `${PICK_TRAILER}: ${fix}`
    );
    expect(r.runs.at(-1)).toMatchObject({
      branch: recheck.branch,
      headSha: picked,
    });
    expect(git(r.trusted, "rev-parse", PICKED_REF)).toBe(picked);
    // More broken work lands while the recheck runs: it never enters the batch.
    await landReviewed(r, "broken-3.md", "broken");
    finishRun(r, "success");
    const promoted = await step(r);
    expect(promoted.lastPromoted?.head).toBe(picked);
    expect(tip(r, "production")).toBe(picked);
    expect(git(r.origin, "tag", "--points-at", picked)).toBe("v0.0.1");
    expect(
      sh(["git", "rev-parse", "--verify", PICKED_REF], r.trusted).code
    ).not.toBe(0);
    expect(git(r.origin, "for-each-ref", "refs/heads/promote")).toBe("");
  });
});

describe("promotion rehearsal: picked recheck, pick-only fold", () => {
  it("folds a pick-only production back with main's tree, then batches main's tip", async () => {
    await using r = await rehearsalOf();
    await repairBehindBrokenWork(r);
    const picked = (await step(r)).candidate ?? "";
    await landReviewed(r, "broken-3.md", "broken");
    finishRun(r, "success");
    await step(r);
    // The fold: production's only own commit is a pick of main's fix, so the fold keeps main's tree as is.
    const { before, fold } = await foldNext(r);
    expect(parentsOf(r, fold)).toStrictEqual([fold, before, picked]);
    expect(treeOf(r, fold)).toBe(treeOf(r, before));
    expect(git(r.origin, "log", "-1", "--format=%B", fold)).toContain(
      `Synced-production: ${picked}`
    );
    // The next batch starts from main's tip and carries the broken work for its own repair.
    advance(r);
    const next = await step(r);
    expect(next).toMatchObject({ candidate: fold, phase: "hosted" });
    expect(next.pinned).toBeUndefined();
    expect(filesOf(r, fold)).toContain("broken-3.md");
  });
});

describe("promotion rehearsal: picked recheck, overlapping rounds", () => {
  it("rebuilds overlapping fixes of two rounds on the pin and folds them back where a merge would conflict", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    const batch = (await failNextBatch(r)).candidate ?? "";
    await landReviewed(r, "broken-1.md", "broken");
    const first = await landReviewed(r, "bad.md", "fix one");
    await coordinate(r, "thread-1", "repaired", [
      { id: "server-test", landed: [first], status: "fixed" },
    ]);
    expect((await failRecheck(r)).phase).toBe("repairing");
    await landReviewed(r, "broken-2.md", "broken");
    const second = await landReviewed(r, "bad.md", "fix two");
    await coordinate(r, "thread-2", "repaired", [
      { id: "second-cause", landed: [second], status: "fixed" },
    ]);
    const recheck = await step(r);
    const picked = recheck.candidate ?? "";
    expect(recheck.pinned).toBe(batch);
    expect(git(r.trusted, "rev-parse", `${picked}~2`)).toBe(batch);
    expect(git(r.trusted, "show", `${picked}:bad.md`)).toBe("fix two");
    expect(filesOf(r, picked)).toStrictEqual(["README.md", "bad.md"]);
    finishRun(r, "success");
    await step(r);
    expect(tip(r, "production")).toBe(picked);
    // Main rewrites the same line before the fold: Git's 3-way merge conflicts, the pick-only fold does not.
    await landReviewed(r, "bad.md", "fix three");
    expect(
      sh(
        ["git", "merge-tree", "--write-tree", tip(r, "main"), picked],
        r.trusted
      ).code
    ).toBe(1);
    const { before, fold } = await foldNext(r);
    expect(parentsOf(r, fold)).toStrictEqual([fold, before, picked]);
    expect(git(r.trusted, "show", `${fold}:bad.md`)).toBe("fix three");
  });
});

describe("promotion rehearsal: picked recheck, conflicting pick", () => {
  it("falls back to main's first snapshot holding the fixes when a pick conflicts", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    await failNextBatch(r);
    await landReviewed(r, "bad.md", "refactored");
    const fix = await landReviewed(r, "bad.md", "refactored and fixed");
    await landReviewed(r, "later.md", "later");
    await coordinate(r, "thread-1", "repaired", [
      { id: "server-test", landed: [fix], status: "fixed" },
    ]);
    const recheck = await step(r);
    expect(recheck).toMatchObject({ candidate: fix, phase: "hosted" });
    expect(recheck.pinned).toBeUndefined();
    expect(r.logs.join("\n")).toContain("a pick failed or production moved");
    finishRun(r, "success");
    await step(r);
    expect(tip(r, "production")).toBe(fix);
  });
});

describe("promotion rehearsal: picked recheck, emergency fix", () => {
  it("falls back to the first fold holding the fixes and production when an emergency fix lands mid-recheck", async () => {
    await using r = await rehearsalOf();
    const { fix } = await repairBehindBrokenWork(r);
    const picked = await step(r);
    expect(picked.phase).toBe("hosted");
    expect(picked.pinned).toBeDefined();
    const emergency = await landHotfix(r);
    const repinned = await step(r);
    expect(repinned.phase).toBe("idle");
    const fold = tip(r, "main");
    expect(parentsOf(r, fold)).toHaveLength(MERGE_PARENT_LINE_PARTS);
    await landReviewed(r, "later.md", "later");
    const fallback = await step(r);
    expect(fallback).toMatchObject({
      base: emergency,
      candidate: fold,
      phase: "hosted",
      repair: { rounds: 1 },
    });
    expect(fallback.pinned).toBeUndefined();
    expect(
      git(
        r.origin,
        "merge-base",
        "--is-ancestor",
        fix,
        fallback.candidate ?? ""
      )
    ).toBe("");
  });
});

describe("promotion rehearsal: picked recheck, restart", () => {
  it("keeps the persisted picked candidate across a crash mid-dispatch", async () => {
    await using r = await rehearsalOf();
    const { batch } = await repairBehindBrokenWork(r);
    const real = ioOf(r);
    const crashing = {
      ...real,
      gh: (args: string[]) => {
        if (args[0] === "workflow") {
          throw new Error("promoter crashed");
        }
        return real.gh(args);
      },
    };
    await expect(stepPromotion(crashing, { isNow: true })).rejects.toThrow(
      "promoter crashed"
    );
    const persisted = await readState(r.common);
    expect(persisted).toMatchObject({ phase: "approval", pinned: batch });
    await landReviewed(r, "later.md", "later");
    const resumed = await step(r);
    expect(resumed).toMatchObject({
      candidate: persisted.candidate,
      phase: "hosted",
    });
    expect(r.runs.at(-1)?.headSha).toBe(persisted.candidate);
  });
});

describe("promotion rehearsal: picked recheck, approval narrowing", () => {
  it("narrows verifier approval to the picks when the pinned snapshot was approved", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "scripts/gates/check.ts", "export {};\n");
    advance(r);
    const held = await step(r);
    const batch = held.candidate ?? "";
    const brief =
      r.agents.find((a: string): boolean => a.startsWith("Approve")) ?? "";
    await approve(r.common, {
      candidate: batch,
      note: "clear",
      reviewer: "astra",
      token: APPROVAL_TOKEN.exec(brief)?.groups?.token ?? "",
    });
    expect((await step(r)).phase).toBe("hosted");
    finishRun(r, "failure", "Server & script tests (Linux)");
    expect((await step(r)).phase).toBe("repairing");
    await landReviewed(r, "scripts/gates/broken.ts", "export {};\n");
    const fix = await landReviewed(r, "bad.md", "fixed");
    await coordinate(r, "thread-1", "repaired", [
      { id: "server-test", landed: [fix], status: "fixed" },
    ]);
    const recheck = await step(r);
    expect(recheck).toMatchObject({
      approved: { candidate: batch },
      phase: "hosted",
      pinned: batch,
    });
    expect(
      r.agents.filter((a: string): boolean => a.startsWith("Approve"))
    ).toHaveLength(1);
  });

  it("reuses prior picked approval across rounds with distinct wall-clock timestamps and falls back on reordered picks", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    await failNextBatch(r);
    const earlierFix = await landReviewed(r, "earlier.md", "earlier");
    await landReviewed(r, "unrelated.md", "unrelated");
    const verifierFix1 = await landReviewed(
      r,
      "scripts/gates/first-fix.ts",
      "export const a = 1;\n"
    );
    await coordinate(r, "thread-1", "repaired", [
      { id: "first", landed: [verifierFix1], status: "fixed" },
    ]);

    // Step with a fake wall-clock offset on commit-tree defaults to prove pickOnto sets explicit dates from fix.
    let wallClockOffset = 0;
    const stepWithShiftedClock = (): Promise<
      Awaited<ReturnType<typeof step>>
    > => {
      wallClockOffset += 600;
      const real = ioOf(r);
      const fakeDate = `${1_700_000_000 + wallClockOffset} +0000`;
      return stepPromotion({
        ...real,
        git: (args, cwd, timeoutMs, env) =>
          real.git(args, cwd, timeoutMs, {
            GIT_AUTHOR_DATE: fakeDate,
            GIT_COMMITTER_DATE: fakeDate,
            ...env,
          }),
      });
    };

    // Round 2: verifierFix1 needs approval.
    const round2 = await stepWithShiftedClock();
    expect(round2.phase).toBe("approval");
    const round2Candidate = round2.candidate ?? "";
    const brief2 = r.agents.at(-1) ?? "";
    await approve(r.common, {
      candidate: round2Candidate,
      note: "clear",
      reviewer: "astra",
      token: APPROVAL_TOKEN.exec(brief2)?.groups?.token ?? "",
    });
    expect((await stepWithShiftedClock()).phase).toBe("hosted");
    finishRun(r, "failure", "Server & script tests (Linux)");
    expect((await stepWithShiftedClock()).phase).toBe("repairing");

    // Round 3: append a non-verifier fix -> deterministic pick keeps round2Candidate as first-parent ancestor -> 0 new approvals.
    const nonVerifierFix = await landReviewed(r, "notes.md", "fixed");
    await coordinate(r, "thread-2", "repaired", [
      { id: "second", landed: [nonVerifierFix], status: "fixed" },
    ]);
    const round3 = await stepWithShiftedClock();
    expect(round3).toMatchObject({
      approved: { candidate: round2Candidate },
      phase: "hosted",
    });
    expect(
      r.agents.filter((a: string): boolean => a.startsWith("Approve"))
    ).toHaveLength(1);
    finishRun(r, "failure", "Server & script tests (Linux)");
    expect((await stepWithShiftedClock()).phase).toBe("repairing");

    // Round 4: append a second verifier fix -> narrows approval to only the new verifier file.
    const verifierFix2 = await landReviewed(
      r,
      "scripts/gates/second-fix.ts",
      "export const b = 2;\n"
    );
    await coordinate(r, "thread-3", "repaired", [
      { id: "third", landed: [verifierFix2], status: "fixed" },
    ]);
    const round4 = await stepWithShiftedClock();
    expect(round4.phase).toBe("approval");
    const brief4 = r.agents.at(-1) ?? "";
    expect(brief4).toContain(
      `scripts/gates/first-fix.ts (already approved at ${round2Candidate})`
    );
    expect(brief4).toContain("scripts/gates/second-fix.ts.");
    await approve(r.common, {
      candidate: round4.candidate ?? "",
      note: "clear",
      reviewer: "astra",
      token: APPROVAL_TOKEN.exec(brief4)?.groups?.token ?? "",
    });
    expect((await stepWithShiftedClock()).phase).toBe("hosted");
    finishRun(r, "failure", "Server & script tests (Linux)");
    expect((await stepWithShiftedClock()).phase).toBe("repairing");

    // Round 5: insert an earlier fix before verifierFix1 -> changes prefix SHA -> safely falls back to full approval.
    await coordinate(r, "thread-4", "repaired", [
      { id: "fourth", landed: [earlierFix], status: "fixed" },
    ]);
    const round5 = await stepWithShiftedClock();
    expect(round5.phase).toBe("approval");
    const brief5 = r.agents.at(-1) ?? "";
    expect(brief5).toContain(
      "(production..main): scripts/gates/first-fix.ts, scripts/gates/second-fix.ts."
    );
  });
});

describe("promotion rehearsal: picked recheck, pick order", () => {
  it("picks only its fixes onto the pinned snapshot in main order, leaving intervening and later work out", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    await failNextBatch(r);
    const first = await landReviewed(r, "first.md", "one");
    await landReviewed(r, "new.md", "new failure");
    const last = await landReviewed(r, "last.md", "two");
    await landReviewed(r, "later.md", "later failure");
    await coordinate(r, "thread-1", "repaired", [
      { id: "two", landed: [last], status: "fixed" },
      { id: "one", landed: [first], status: "fixed" },
    ]);
    const { candidate = "" } = await step(r);
    // The first fix follows the pin directly and is taken as is; the second is picked onto it.
    expect(git(r.trusted, "rev-parse", `${candidate}^`)).toBe(first);
    expect(git(r.trusted, "log", "-1", "--format=%B", candidate)).toContain(
      `${PICK_TRAILER}: ${last}`
    );
    expect(filesOf(r, candidate)).toStrictEqual([
      "README.md",
      "bad.md",
      "first.md",
      "last.md",
    ]);
    finishRun(r, "failure", "Server & script tests (Linux)");
    expect((await step(r)).phase).toBe("repairing");
    expect(repairs(r)).toHaveLength(2);
  });
});

describe("promotion rehearsal: picked recheck, refused push", () => {
  it("counts a refused push of the picked candidate as infrastructure and retries the same candidate", async () => {
    await using r = await rehearsalOf();
    await repairBehindBrokenWork(r);
    const real = ioOf(r);
    const refusing = {
      ...real,
      git: (args: string[], cwd?: string): string => {
        if (args[0] === "push") {
          throw new Error("remote refused");
        }
        return real.git(args, cwd);
      },
    };
    const refused = await stepPromotion(refusing, { isNow: true });
    expect(refused).toMatchObject({ infra: 1, phase: "approval" });
    expect(refused.note).toContain("could not start the hosted run");
    const retried = await step(r);
    expect(retried).toMatchObject({
      candidate: refused.candidate,
      phase: "hosted",
    });
  });
});
