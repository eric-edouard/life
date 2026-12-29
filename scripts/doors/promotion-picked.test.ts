// The promotion rehearsal's picked rechecks: a failed batch is repaired on its own snapshot while main keeps moving.
import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { stepPromotion } from "./promotion";
import { approve } from "./promotion-approval";
import {
  heldCaseFixesOf,
  parsePickHunks,
  parsePickPaths,
  PICK_HUNKS_TRAILER,
  PICK_PATHS_TRAILER,
  PICK_TRAILER,
  PICKED_REF,
  promotionRecheckOf,
  spliceSelectedHunks,
} from "./promotion-candidate";
import type { Rehearsal } from "./promotion-rehearsal-fixture";
import {
  APPROVAL_TOKEN,
  advance,
  CASE_TIMEOUT_MS,
  coordinate,
  failNextBatch,
  failRecheck,
  finishRecheck,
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
    const promoted = await finishRecheck(r);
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
    await finishRecheck(r);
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
    await finishRecheck(r);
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
  it("keeps the pinned snapshot frozen, writes pick-conflict.md, preserves failure.md, and lets supersession keep unrelated fixes", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    await landReviewed(r, "other.md", "other-bad");
    const batch = (await failNextBatch(r)).candidate ?? "";
    const originalFailure = await readFile(
      join(r.common, "life-promotion", `${batch}-repair`, "failure.md"),
      "utf-8"
    );
    await landReviewed(r, "bad.md", "refactored");
    const conflictingFix = await landReviewed(
      r,
      "bad.md",
      "refactored and fixed"
    );
    const cleanOtherFix = await landReviewed(r, "other.md", "other-fixed");
    await landReviewed(r, "later.md", "later");
    await coordinate(r, "thread-1", "repaired", [
      { id: "server-test", landed: [conflictingFix], status: "fixed" },
      { id: "other-test", landed: [cleanOtherFix], status: "fixed" },
    ]);
    const conflicted = await step(r);
    expect(conflicted).toMatchObject({
      phase: "repairing",
      pinned: batch,
      recheck: undefined,
    });
    expect(conflicted.candidate).not.toBe(conflictingFix);
    expect(
      conflicted.repair?.causes.find((c) => c.id === "server-test")
    ).toMatchObject({
      failed: 1,
      id: "server-test",
      status: "unfixed",
    });
    expect(
      conflicted.repair?.causes.find((c) => c.id === "other-test")
    ).toMatchObject({
      failed: 0,
      id: "other-test",
      status: "fixed",
    });
    const evidenceDir = conflicted.repair?.evidence ?? "";
    expect(await readFile(join(evidenceDir, "failure.md"), "utf-8")).toBe(
      originalFailure
    );
    const conflictDoc = await readFile(
      join(evidenceDir, "pick-conflict.md"),
      "utf-8"
    );
    expect(conflictDoc).toContain(batch);
    expect(conflictDoc).toContain(conflictingFix);
    expect(conflictDoc).toContain("server-test");
    expect(conflictDoc).toContain("CONFLICT");
    expect(conflictDoc).toContain("bad.md");

    // Supersede the conflicting fix under the same cause ID with a clean fix onto pinned (a new file that applies cleanly).
    const adaptedFix = await landReviewed(r, "adapted.md", "cleanly pickable");
    await coordinate(r, "thread-2", "repaired", [
      { id: "server-test", landed: [adaptedFix], status: "fixed" },
    ]);
    const recheck = await step(r);
    const picked = recheck.candidate ?? "";
    expect(recheck).toMatchObject({ phase: "hosted", pinned: batch });
    // Unrelated successful fix (other.md) survived and later.md stayed out.
    expect(filesOf(r, picked)).toContain("adapted.md");
    expect(git(r.trusted, "show", `${picked}:other.md`)).toBe("other-fixed");
    expect(filesOf(r, picked)).not.toContain("later.md");
    await finishRecheck(r);
    expect(tip(r, "production")).toBe(picked);
  });

  it("escalates cleanly when the same cause hits a second pick conflict", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    const batch = (await failNextBatch(r)).candidate ?? "";
    await landReviewed(r, "bad.md", "refactored");
    const conflict1 = await landReviewed(r, "bad.md", "conflict one");
    await coordinate(r, "thread-1", "repaired", [
      { id: "server-test", landed: [conflict1], status: "fixed" },
    ]);
    expect((await step(r)).phase).toBe("repairing");

    const conflict2 = await landReviewed(r, "bad.md", "conflict two");
    await coordinate(r, "thread-2", "repaired", [
      { id: "server-test", landed: [conflict2], status: "fixed" },
    ]);
    const escalated = await step(r);
    expect(escalated).toMatchObject({ phase: "escalated", pinned: batch });
    expect(escalated.note).toContain("server-test failed 2 attempts");
  });

  it("treats transient Git failures during pick rebuild as infra without consuming the repair budget", async () => {
    await using r = await rehearsalOf();
    const { batch, fix } = await repairBehindBrokenWork(r);
    const real = ioOf(r);
    let failedCommitTreeOnce = false;
    const flakyGit = {
      ...real,
      git: (
        args: string[],
        cwd?: string,
        timeoutMs?: number,
        env?: Record<string, string | undefined>
      ) => {
        if (!failedCommitTreeOnce && args[0] === "commit-tree") {
          failedCommitTreeOnce = true;
          throw new Error("git commit-tree: transient object store I/O error");
        }
        return real.git(args, cwd, timeoutMs, env);
      },
    };
    const retried = await stepPromotion(flakyGit, { isNow: false });
    expect(retried).toMatchObject({
      infra: 1,
      phase: "idle",
      pinned: batch,
      recheck: fix,
    });
    expect(retried.repair?.causes[0]).toMatchObject({
      failed: 0,
      id: "server-test",
      status: "fixed",
    });
    expect(retried.repair?.rounds).toBe(1);
    // Next step succeeds and promotes the exact picked candidate without relaunching repair.
    const recheck = await step(r);
    expect(recheck).toMatchObject({ phase: "hosted", pinned: batch });
    const promoted = await finishRecheck(r);
    expect(tip(r, "production")).toBe(promoted.lastPromoted?.head ?? "");
    expect(repairs(r)).toHaveLength(1);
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
      r.agents.find((a: string): boolean => a.includes("\n[approve]\n")) ?? "";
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
      r.agents.filter((a: string): boolean => a.includes("\n[approve]\n"))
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
      r.agents.filter((a: string): boolean => a.includes("\n[approve]\n"))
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

const heldLineOf = (id: string, sha: string): string =>
  `${id}.json: its test apps/server/src/a.test.ts is not in apps/server/src/, or no test there names it; main already names it there since ${sha}: this checkout lacks that commit`;
const casesLogOf = (...problems: string[]): string =>
  [
    "listed: naming: noise",
    "$ bun lint",
    "✗ cases (full log: derived/check/running/cases.log)",
    ...problems,
    "",
  ].join("\n");
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

describe("cases main already holds: the commits a failed local check names", () => {
  it("names each commit once when every problem of the lone cases failure is held on main", () => {
    expect(
      heldCaseFixesOf(
        casesLogOf(
          heldLineOf("one", SHA_A),
          heldLineOf("two", SHA_A),
          heldLineOf("three", SHA_B)
        )
      )
    ).toStrictEqual([SHA_A, SHA_B]);
  });
  it.each([
    ["a passing log", "synthetic private checks"],
    [
      "another step failing",
      casesLogOf(heldLineOf("one", SHA_A)).replace("✗ cases", "✗ scrub"),
    ],
    [
      "a problem main does not hold",
      casesLogOf(
        heldLineOf("one", SHA_A),
        "two.json: its audit file is missing"
      ),
    ],
    [
      "a held case with no commit named",
      casesLogOf(heldLineOf("one", SHA_A).replace(` since ${SHA_A}`, "")),
    ],
    ["a short sha", casesLogOf(heldLineOf("one", SHA_A.slice(0, 12)))],
    [
      "a multi-line schema problem",
      casesLogOf(
        heldLineOf("one", SHA_A),
        "two.json: ✖ Invalid input",
        "  → at status"
      ),
    ],
    [
      "a second failed step",
      casesLogOf(heldLineOf("one", SHA_A), "✗ scrub (full log: x)"),
    ],
    ["no problem line", casesLogOf()],
  ])("names none for %s", (_name: string, log: string) => {
    expect(heldCaseFixesOf(log)).toStrictEqual([]);
  });
});

/** One step whose local private checks fail with this log. */
const failLocal = (r: Rehearsal, log: string): ReturnType<typeof step> =>
  stepPromotion(
    { ...ioOf(r), localCheck: () => Promise.resolve({ isPassed: false, log }) },
    { isNow: false }
  );

/** A batch whose hosted run passed and whose test for a live case landed on main after it, behind broken work. */
const batchBehindItsCase = async (
  r: Rehearsal
): Promise<{ batch: string; held: string }> => {
  await landReviewed(r, "feature.md", "feature");
  advance(r);
  const batch = (await step(r)).candidate ?? "";
  await landReviewed(r, "broken-1.md", "broken");
  const held = await landReviewed(r, "case.test.md", "names the case");
  await landReviewed(r, "broken-2.md", "broken");
  finishRun(r, "success");
  return { batch, held };
};

describe("promotion rehearsal: cases main already holds", () => {
  it("picks the commit the cases gate names and promotes with no coordinator", async () => {
    await using r = await rehearsalOf();
    const { batch, held } = await batchBehindItsCase(r);
    const recheck = await failLocal(r, casesLogOf(heldLineOf("one", held)));
    const picked = recheck.candidate ?? "";
    expect(recheck).toMatchObject({ infra: 0, phase: "hosted", pinned: batch });
    expect(recheck.repair?.rounds).toBe(0);
    expect(git(r.trusted, "diff", "--name-only", batch, picked)).toBe(
      "case.test.md"
    );
    finishRun(r, "success");
    await step(r);
    expect(tip(r, "production")).toBe(picked);
    expect(r.agents).toHaveLength(0);
  });

  it("hands a case still failing after its pick to one coordinator, as round 1", async () => {
    await using r = await rehearsalOf();
    const { held } = await batchBehindItsCase(r);
    const log = casesLogOf(heldLineOf("one", held));
    await failLocal(r, log);
    finishRun(r, "success");
    const still = await failLocal(r, log);
    expect(still.phase).toBe("repairing");
    expect(repairs(r)).toHaveLength(1);
    expect(repairs(r)[0]).toContain(`round 1 of at most ${MAX_ROUNDS}`);
    expect(repairs(r)[0]).toContain(held);
  });

  it("hands a named commit main does not hold to a coordinator", async () => {
    await using r = await rehearsalOf();
    await batchBehindItsCase(r);
    const failed = await failLocal(r, casesLogOf(heldLineOf("one", SHA_A)));
    expect(failed.phase).toBe("repairing");
    expect(failed.recheck).toBeUndefined();
    expect(repairs(r)).toHaveLength(1);
  });

  it("hands a conflicting automatic cases pick to a coordinator without ENOTDIR and preserves the local log", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "case.test.md", "v1");
    advance(r);
    const batch = (await step(r)).candidate ?? "";
    await landReviewed(r, "case.test.md", "v2");
    const conflictingHeld = await landReviewed(r, "case.test.md", "v3");
    finishRun(r, "success");
    const failed = await failLocal(
      r,
      casesLogOf(heldLineOf("one", conflictingHeld))
    );
    expect(failed).toMatchObject({
      phase: "repairing",
      pinned: batch,
      recheck: undefined,
    });
    const evidenceDir = failed.repair?.evidence ?? "";
    expect(evidenceDir).toContain("-repair");
    const conflictDoc = await readFile(
      join(evidenceDir, "pick-conflict.md"),
      "utf-8"
    );
    expect(conflictDoc).toContain(conflictingHeld);
    const localLog = join(r.common, "life-promotion", `${batch}-local.log`);
    expect(await readFile(localLog, "utf-8")).toContain(conflictingHeld);
    expect(await readFile(join(evidenceDir, "failure.md"), "utf-8")).toContain(
      localLog
    );
  });

  it("hands a failure with any other problem to a coordinator", async () => {
    await using r = await rehearsalOf();
    const { held } = await batchBehindItsCase(r);
    const failed = await failLocal(
      r,
      casesLogOf(heldLineOf("one", held), "two.json: its audit file is missing")
    );
    expect(failed.phase).toBe("repairing");
    expect(repairs(r)).toHaveLength(1);
  });
});

describe("promotion rehearsal: path-scoped picks", () => {
  it("picks only the declared paths from a bundled main commit whose other files conflict on pinned, then promotes and folds", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    const batch = (await failNextBatch(r)).candidate ?? "";
    // Post-batch file added on main after the pin.
    await landReviewed(r, "post.md", "post-v1");
    // A single main commit fixes bad.md AND modifies post.md (which does not exist in `batch`).
    git(r.writer, "fetch", "-q", "origin", "main");
    git(r.writer, "checkout", "-q", "--detach", "origin/main");
    await Bun.write(join(r.writer, "bad.md"), "fixed\n");
    await Bun.write(join(r.writer, "post.md"), "post-v2\n");
    git(r.writer, "add", "bad.md", "post.md");
    git(
      r.writer,
      "commit",
      "-q",
      "-m",
      "Bundled fix\n\nReviewed-landing: deadbeef0000 deadbeef0000 clear\nShown-outcome: #99"
    );
    git(r.writer, "push", "-q", "origin", "HEAD:refs/heads/main");
    const bundled = tip(r, "main");

    // Whole-commit pick conflicts on missing post.md.
    await coordinate(r, "thread-1", "repaired", [
      { id: "server-test", landed: [bundled], status: "fixed" },
    ]);
    const conflicted = await step(r);
    expect(conflicted).toMatchObject({ phase: "repairing", pinned: batch });

    // Superseding with paths: ["bad.md"] picks only bad.md cleanly.
    await coordinate(r, "thread-2", "repaired", [
      {
        id: "server-test",
        landed: [bundled],
        paths: ["bad.md"],
        status: "fixed",
      },
    ]);
    const recheck = await step(r);
    const picked = recheck.candidate ?? "";
    expect(recheck).toMatchObject({ phase: "hosted", pinned: batch });
    expect(git(r.trusted, "show", `${picked}:bad.md`).trim()).toBe("fixed");
    expect(filesOf(r, picked)).not.toContain("post.md");
    const msg = git(r.trusted, "log", "-1", "--format=%B", picked);
    expect(msg).toContain(`${PICK_TRAILER}: ${bundled}`);
    expect(msg).toContain(`${PICK_PATHS_TRAILER}: bad.md`);

    await finishRecheck(r);
    expect(tip(r, "production")).toBe(picked);
    const { before, fold } = await foldNext(r);
    expect(parentsOf(r, fold)).toStrictEqual([fold, before, picked]);
    expect(treeOf(r, fold)).toBe(treeOf(r, before));
  });

  it("rejects a missing path in paths as a pick conflict", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    const batch = (await failNextBatch(r)).candidate ?? "";
    const fix = await landReviewed(r, "bad.md", "fixed");
    await coordinate(r, "thread-1", "repaired", [
      {
        id: "server-test",
        landed: [fix],
        paths: ["does-not-exist.md"],
        status: "fixed",
      },
    ]);
    const conflicted = await step(r);
    expect(conflicted).toMatchObject({ phase: "repairing", pinned: batch });
    const conflictDoc = await readFile(
      join(conflicted.repair?.evidence ?? "", "pick-conflict.md"),
      "utf-8"
    );
    expect(conflictDoc).toContain("does-not-exist.md");
  });
});

describe("promotion rehearsal: hunk-scoped picks", () => {
  it("picks only the declared --unified=0 hunk from a same-file bundled commit (even under conflicting git diff config and -diff attribute), then promotes and folds", async () => {
    await using r = await rehearsalOf();
    const initial = [
      "line 1",
      "line 2",
      "line 3",
      "line 4",
      "line 5",
      "line 6",
      'for ref in ["voice", "watcher", "computer/night"]',
      "line 8",
      "",
    ].join("\n");
    await landReviewed(r, "setup.swift", initial);
    // Add .gitattributes with -diff and conflicting repo diff config to prove determinism.
    await landReviewed(r, ".gitattributes", "*.swift -diff\n");
    const batch = (await failNextBatch(r)).candidate ?? "";
    git(r.trusted, "config", "diff.interHunkContext", "10");
    git(r.trusted, "config", "core.bigFileThreshold", "1");

    // A single post-batch commit adds a post-batch line 5 lines above AND fixes the pre-batch typo.
    const bundledText = [
      "line 1",
      "post-batch feature line",
      "line 2",
      "line 3",
      "line 4",
      "line 5",
      "line 6",
      'for ref in ["voice", "watcher", "card/night"]',
      "line 8",
      "",
    ].join("\n");
    const bundled = await landReviewed(r, "setup.swift", bundledText);

    // Even when parent === onto (batch is directly bundled^), scoped hunks must NOT take the whole commit as-is,
    // and GIT_DIFF_OPTS=-u3 in the environment must NOT collapse the two hunks into one.
    const prevDiffOpts = Bun.env.GIT_DIFF_OPTS;
    Bun.env.GIT_DIFF_OPTS = "-u3";
    let recheck: Awaited<ReturnType<typeof step>>;
    try {
      await coordinate(r, "thread-1", "repaired", [
        {
          hunks: { "setup.swift": [2] },
          id: "setup-line-test",
          landed: [bundled],
          status: "fixed",
        },
      ]);
      recheck = await step(r);
    } finally {
      if (prevDiffOpts === undefined) {
        delete Bun.env.GIT_DIFF_OPTS;
      } else {
        Bun.env.GIT_DIFF_OPTS = prevDiffOpts;
      }
    }
    const picked = recheck.candidate ?? "";
    expect(recheck).toMatchObject({ phase: "hosted", pinned: batch });
    const pickedContent = git(r.trusted, "show", `${picked}:setup.swift`);
    expect(pickedContent).toContain("card/night");
    expect(pickedContent).not.toContain("post-batch feature line");
    const msg = git(r.trusted, "log", "-1", "--format=%B", picked);
    expect(msg).toContain(`${PICK_TRAILER}: ${bundled}`);
    expect(msg).toContain(`${PICK_HUNKS_TRAILER}: setup.swift#2`);

    await finishRecheck(r);
    expect(tip(r, "production")).toBe(picked);
    const { before, fold } = await foldNext(r);
    expect(parentsOf(r, fold)).toStrictEqual([fold, before, picked]);
    expect(treeOf(r, fold)).toBe(treeOf(r, before));
  });

  it("splices skipped insertions/deletions, repeated lines, nonconsecutive hunks, CRLF, missing final LF, and Unicode paths byte-for-byte", async () => {
    await using r = await rehearsalOf();
    const initial = "dup\r\ndup\r\nkeep\r\ndup\r\nold-mid\r\nkeep2\r\nold-tail";
    await landReviewed(r, "café.txt", initial);
    const batch = (await failNextBatch(r)).candidate ?? "";

    // Hunk 1: insert 2 lines + delete/replace line 1; Hunk 2: replace dup at line 4; Hunk 3: replace tail (no final LF).
    const updated =
      "inserted-1\r\ninserted-2\r\ndup\r\nkeep\r\nfixed-4\r\nold-mid\r\nkeep2\r\nfixed-tail";
    const bundled = await landReviewed(r, "café.txt", updated);

    // Two causes union hunks [2] and [3] (skipping hunk 1's net +1 line shift).
    await coordinate(r, "thread-1", "repaired", [
      {
        hunks: { "café.txt": [2] },
        id: "cause-a",
        landed: [bundled],
        status: "fixed",
      },
      {
        hunks: { "café.txt": [3] },
        id: "cause-b",
        landed: [bundled],
        status: "fixed",
      },
    ]);
    const recheck = await step(r);
    const picked = recheck.candidate ?? "";
    expect(recheck).toMatchObject({ phase: "hosted", pinned: batch });
    const raw = Bun.spawnSync(
      ["git", "-C", r.trusted, "cat-file", "blob", `${picked}:café.txt`],
      { stdout: "pipe" }
    ).stdout;
    const expected =
      "dup\r\ndup\r\nkeep\r\nfixed-4\r\nold-mid\r\nkeep2\r\nfixed-tail";
    expect(Buffer.from(raw)).toStrictEqual(Buffer.from(expected, "utf8"));
    const msg = git(r.trusted, "log", "-1", "--format=%B", picked);
    expect(msg).toContain(`${PICK_HUNKS_TRAILER}: café.txt#2+3`);
  });

  it("merges whole-file paths over hunks and whole-commit over scoped causes, and classifies invalid hunk picks as conflict", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "a.txt", "1\n2\n3\n");
    await landReviewed(r, "b.txt", "x\ny\nz\n");
    const batch = (await failNextBatch(r)).candidate ?? "";

    git(r.writer, "fetch", "-q", "origin", "main");
    git(r.writer, "checkout", "-q", "--detach", "origin/main");
    await Bun.write(join(r.writer, "a.txt"), "1a\n2\n3a\n");
    await Bun.write(join(r.writer, "b.txt"), "x1\ny\nz1\n");
    git(r.writer, "add", "a.txt", "b.txt");
    git(
      r.writer,
      "commit",
      "-q",
      "-m",
      "Multi-file bundled\n\nReviewed-landing: deadbeef0000 deadbeef0000 clear\nShown-outcome: #100"
    );
    git(r.writer, "push", "-q", "origin", "HEAD:refs/heads/main");
    const bundled = tip(r, "main");

    // Out-of-range hunk index is a pick conflict (not infra).
    await coordinate(r, "thread-1", "repaired", [
      {
        hunks: { "a.txt": [99] },
        id: "hunk-oob",
        landed: [bundled],
        status: "fixed",
      },
    ]);
    const oob = await step(r);
    expect(oob).toMatchObject({ phase: "repairing", pinned: batch });
    expect(oob.note).toContain("pick conflict");

    // Cause 1 requests a.txt whole-file; Cause 2 requests a.txt#1 and b.txt#2 -> a.txt subsumed into paths, b.txt stays in hunks.
    await coordinate(r, "thread-2", "repaired", [
      {
        id: "hunk-oob",
        landed: [bundled],
        paths: ["a.txt"],
        status: "fixed",
      },
      {
        hunks: { "a.txt": [1], "b.txt": [2] },
        id: "hunk-b",
        landed: [bundled],
        status: "fixed",
      },
    ]);
    const merged = await step(r);
    const picked = merged.candidate ?? "";
    expect(merged).toMatchObject({ phase: "hosted", pinned: batch });
    expect(git(r.trusted, "show", `${picked}:a.txt`)).toBe("1a\n2\n3a");
    expect(git(r.trusted, "show", `${picked}:b.txt`)).toBe("x\ny\nz1");
    const msg = git(r.trusted, "log", "-1", "--format=%B", picked);
    expect(msg).toContain(`${PICK_PATHS_TRAILER}: a.txt`);
    expect(msg).toContain(`${PICK_HUNKS_TRAILER}: b.txt#2`);
  });

  it("rejects binary NUL blobs, enforces cross-language malformed trailer parity, honors whole-commit precedence, and classifies update-index errors as infra", async () => {
    const parentBuf = Buffer.from([0x61, 0x00, 0x0a]);
    const fixBuf = Buffer.from([0x62, 0x00, 0x0a]);
    const diffBuf = Buffer.from("--- a/f\n+++ b/f\n@@ -1 +1 @@\n-a\n+b\n");
    expect(
      spliceSelectedHunks(parentBuf, fixBuf, diffBuf, [1])
    ).toBeUndefined();

    // Cross-language malformed trailer parity with publication.py.
    expect(parsePickHunks(`${PICK_HUNKS_TRAILER}: a.txt#1\u0662`)).toBe(false);
    expect(parsePickHunks(`${PICK_HUNKS_TRAILER}: a.txt#1\u001E`)).toBe(false);
    expect(parsePickHunks(`${PICK_HUNKS_TRAILER}: a.txt#1\uFEFF`)).toBe(false);
    expect(parsePickPaths(`${PICK_PATHS_TRAILER}: a.txt\u001E`)).toBe(false);
    expect(parsePickPaths(`${PICK_PATHS_TRAILER}: a.txt\uFEFF`)).toBe(false);

    // Whole-commit precedence + update-index infra failure classification + schema rejection.
    await using r = await rehearsalOf();
    await landReviewed(r, "a.txt", "1\n2\n3\n");
    await landReviewed(r, "b.txt", "x\ny\nz\n");
    const batch = (await failNextBatch(r)).candidate ?? "";
    const bundled = await landReviewed(r, "a.txt", "1a\n2\n3a\n");
    git(r.trusted, "fetch", "-q", "origin", "main");

    // Schema rejections on report: empty hunks map, unsafe int, overlapping paths+hunks (same claimant so claimRepair passes).
    await expect(
      coordinate(r, "thread-bad-1", "repaired", [
        { hunks: {}, id: "c1", landed: [bundled], status: "fixed" },
      ])
    ).rejects.toThrow("Causes must be");
    await expect(
      coordinate(r, "thread-bad-1", "repaired", [
        {
          hunks: { "a.txt": [Number.MAX_SAFE_INTEGER + 1] },
          id: "c1",
          landed: [bundled],
          status: "fixed",
        },
      ])
    ).rejects.toThrow("Causes must be");
    await expect(
      coordinate(r, "thread-bad-1", "repaired", [
        {
          hunks: { "a.txt": [1] },
          id: "c1",
          landed: [bundled],
          paths: ["a.txt"],
          status: "fixed",
        },
      ])
    ).rejects.toThrow("Causes must be");

    // Infrastructure failure during update-index propagates as kind: "infra" (never consumes repair attempt).
    const baseIo = ioOf(r);
    const failingIo = {
      ...baseIo,
      git: (
        args: string[],
        cwd?: string,
        timeoutMs?: number,
        env?: Record<string, string | undefined>
      ): string => {
        if (args[0] === "update-index") {
          throw new Error("simulated index write EIO");
        }
        return baseIo.git(args, cwd, timeoutMs, env);
      },
    };
    const infraRes = promotionRecheckOf(
      failingIo,
      {
        base: tip(r, "production"),
        phase: "idle",
        pinned: batch,
        recheck: bundled,
        repair: {
          batch,
          causes: [
            {
              attempts: 1,
              failed: 0,
              hunks: { "a.txt": [1] },
              id: "c1",
              landed: [bundled],
              status: "fixed",
            },
          ],
          evidence: "",
          launchedAt: 0,
          launches: 0,
          rounds: 1,
        },
      },
      { main: tip(r, "main"), production: tip(r, "production") }
    );
    expect(infraRes.pickFailure?.kind).toBe("infra");
    expect(infraRes.pickFailure?.detail).toContain("simulated index write EIO");

    // Whole-commit cause + hunk-scoped cause on same SHA -> whole commit wins (takes bundled as-is when parent === batch).
    const wholeRes = promotionRecheckOf(
      baseIo,
      {
        base: tip(r, "production"),
        phase: "idle",
        pinned: batch,
        recheck: bundled,
        repair: {
          batch,
          causes: [
            {
              attempts: 1,
              failed: 0,
              hunks: { "a.txt": [1] },
              id: "c-hunk",
              landed: [bundled],
              status: "fixed",
            },
            {
              attempts: 1,
              failed: 0,
              id: "c-whole",
              landed: [bundled],
              status: "fixed",
            },
          ],
          evidence: "",
          launchedAt: 0,
          launches: 0,
          rounds: 1,
        },
      },
      { main: tip(r, "main"), production: tip(r, "production") }
    );
    expect(wholeRes.main).toBe(bundled);
  });

  it("preserves prior landed commits when a follow-up round adds unscoped fixes under the same fixed cause id", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    const batch = (await failNextBatch(r)).candidate ?? "";
    const firstFix = await landReviewed(r, "first.md", "round 1 fix");
    await coordinate(r, "thread-1", "repaired", [
      { id: "same-cause", landed: [firstFix], status: "fixed" },
    ]);
    // Round 1's recheck still fails and needs a companion commit in round 2 under the same cause id.
    const round2 = await failRecheck(r);
    expect(round2.phase).toBe("repairing");

    const secondFix = await landReviewed(r, "second.md", "round 2 follow-up");
    await coordinate(r, "thread-2", "repaired", [
      { id: "same-cause", landed: [secondFix], status: "fixed" },
    ]);
    const recheck = await step(r);
    expect(recheck).toMatchObject({ phase: "hosted", pinned: batch });
    expect(
      recheck.repair?.causes.find((c) => c.id === "same-cause")?.landed
    ).toEqual([firstFix, secondFix]);
    const picked = recheck.candidate ?? "";
    expect(git(r.trusted, "show", `${picked}:first.md`)).toBe("round 1 fix");
    expect(git(r.trusted, "show", `${picked}:second.md`)).toBe(
      "round 2 follow-up"
    );
  });

  it("replaces landed commits when a prior fixed cause was path-scoped so scope is never widened silently", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    const batch = (await failNextBatch(r)).candidate ?? "";
    git(r.writer, "fetch", "-q", "origin", "main");
    git(r.writer, "checkout", "-q", "--detach", "origin/main");
    await Bun.write(join(r.writer, "fix.md"), "needed\n");
    await Bun.write(join(r.writer, "post.md"), "unrelated post-batch\n");
    git(r.writer, "add", "fix.md", "post.md");
    git(
      r.writer,
      "commit",
      "-q",
      "-m",
      "Bundled fix\n\nReviewed-landing: deadbeef0000 deadbeef0000 clear\nShown-outcome: #100"
    );
    git(r.writer, "push", "-q", "origin", "HEAD:refs/heads/main");
    const bundled = tip(r, "main");
    await coordinate(r, "thread-1", "repaired", [
      {
        id: "scoped-cause",
        landed: [bundled],
        paths: ["fix.md"],
        status: "fixed",
      },
    ]);
    const round2 = await failRecheck(r);
    expect(round2.phase).toBe("repairing");

    const replacement = await landReviewed(r, "clean.md", "standalone fix");
    await coordinate(r, "thread-2", "repaired", [
      { id: "scoped-cause", landed: [replacement], status: "fixed" },
    ]);
    const recheck = await step(r);
    expect(recheck).toMatchObject({ phase: "hosted", pinned: batch });
    expect(
      recheck.repair?.causes.find((c) => c.id === "scoped-cause")?.landed
    ).toEqual([replacement]);
    expect(filesOf(r, recheck.candidate ?? "")).not.toContain("post.md");
  });

  it("replaces prior landed commits on an unscoped fixed cause when replace: true is passed", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    const batch = (await failNextBatch(r)).candidate ?? "";
    const wrongFix = await landReviewed(r, "wrong.md", "wrong approach");
    await coordinate(r, "thread-1", "repaired", [
      { id: "same-cause", landed: [wrongFix], status: "fixed" },
    ]);
    const round2 = await failRecheck(r);
    expect(round2.phase).toBe("repairing");

    const rightFix = await landReviewed(r, "right.md", "right approach");
    await coordinate(r, "thread-2", "repaired", [
      { id: "same-cause", landed: [rightFix], replace: true, status: "fixed" },
    ]);
    const recheck = await step(r);
    expect(recheck).toMatchObject({ phase: "hosted", pinned: batch });
    const cause = recheck.repair?.causes.find((c) => c.id === "same-cause");
    expect(cause?.landed).toEqual([rightFix]);
    expect("replace" in (cause ?? {})).toBe(false);
    expect(filesOf(r, recheck.candidate ?? "")).not.toContain("wrong.md");
    expect(git(r.trusted, "show", `${recheck.candidate ?? ""}:right.md`)).toBe(
      "right approach"
    );
  });
});
