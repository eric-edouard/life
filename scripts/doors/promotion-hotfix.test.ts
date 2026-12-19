import { describe, expect, it, setDefaultTimeout } from "bun:test";

import {
  advance,
  CASE_TIMEOUT_MS,
  coordinate,
  failNextBatch,
  fakeSha,
  git,
  landHotfix,
  landReviewed,
  rehearsalOf,
  repairs,
  step,
  tip,
} from "./promotion-rehearsal-fixture";
import { claimRepair, reportRepair } from "./promotion-repair";
import { readState, shortOf, writeState } from "./promotion-state";

setDefaultTimeout(CASE_TIMEOUT_MS);

describe("promotion rehearsal: production moves", () => {
  it("keeps the active claim and attempt counts through an emergency fix", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    const batch = (await failNextBatch(r)).repair?.batch ?? "";
    await coordinate(r, "first", "unrepaired", [
      { id: "a", status: "unfixed" },
    ]);
    await step(r);
    await claimRepair(r.common, batch, "second", r.clock);
    const before = await readState(r.common);
    const emergency = await landHotfix(r);
    expect((await step(r, true)).repair).toStrictEqual(before.repair);
    const fix = await landReviewed(r, "bad.md", "fixed");
    await reportRepair(r.common, {
      batch,
      by: "second",
      outcome: "repaired",
      causes: JSON.stringify([{ id: "a", status: "fixed", landed: [fix] }]),
    });
    await step(r);
    const pinned = await step(r);
    expect(pinned.base).toBe(emergency);
    expect(pinned.candidate).toBe(tip(r, "main"));
    expect(pinned.repair?.causes[0]).toMatchObject({ attempts: 2, failed: 1 });
    expect(pinned.repair?.rounds).toBe(2);
    expect(repairs(r)).toHaveLength(2);
  });
});

describe("promotion rehearsal: production moves during a recheck", () => {
  for (const phase of ["approval", "hosted"] as const) {
    it(`keeps the repair through a hotfix during ${phase}`, async () => {
      await using r = await rehearsalOf();
      await landReviewed(r, "bad.md", "bad");
      await failNextBatch(r);
      const file = phase === "approval" ? "scripts/gates/check.ts" : "bad.md";
      const fix = await landReviewed(r, file, "fixed");
      await coordinate(r, "first", "repaired", [
        { id: "a", status: "fixed", landed: [fix] },
      ]);
      const prior = await step(r);
      expect(prior.phase).toBe(phase);
      const hostedRef = (): string =>
        git(r.origin, "for-each-ref", "refs/heads/promote/").split(" ")[0] ??
        "";
      expect(hostedRef()).toBe(phase === "hosted" ? fix : "");
      const runs = r.runs.length;
      const emergency = await landHotfix(r);
      const moved = await step(r);
      expect(hostedRef()).toBe("");
      expect(r.logs).toContain(
        `production moved to ${shortOf(emergency)} during ${phase}: re-pinning ${shortOf(fix)} after the fold`
      );
      expect(moved.recheck).toBe(fix);
      expect(moved.approval).toBeUndefined();
      expect(r.localCalls).toBe(0);
      expect(r.runs).toHaveLength(runs);
      const fold = tip(r, "main");
      await landReviewed(r, "later.md", "later");
      const next = await step(r);
      expect(next).toMatchObject({
        base: emergency,
        candidate: fold,
        phase,
        repair: { rounds: 1 },
      });
      const target =
        phase === "approval"
          ? next.approval?.candidate
          : r.runs.at(-1)?.headSha;
      expect(target).toBe(fold);
      expect(hostedRef()).toBe(phase === "hosted" ? fold : "");
      expect(next.approval?.tokenHash).not.toBe(
        prior.approval?.tokenHash ?? ""
      );
    });
  }
});

describe("promotion rehearsal: production moves and no-op intervals", () => {
  it("retains the interval when the repair restores the production tree", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "README.md", "bad");
    const failed = await failNextBatch(r);
    const fix = await landReviewed(r, "README.md", "seed\n");
    await coordinate(r, "first", "repaired", [
      { id: "a", status: "fixed", landed: [fix] },
    ]);
    const idle = await step(r);
    expect(idle.note).toBe("nothing to promote");
    expect(idle.lastStart).toBe(failed.lastStart ?? 0);
    await landReviewed(r, "next.md", "next");
    expect((await step(r)).phase).toBe("idle");
    expect(r.runs).toHaveLength(1);
  });

  it("keeps the interval and retry state across a no-op", async () => {
    await using r = await rehearsalOf();
    advance(r);
    const saved = {
      lastStart: r.clock,
      infra: 1,
    };
    await writeState(
      r.common,
      { ...saved, autofixedFrom: tip(r, "main"), phase: "idle" },
      r.clock
    );
    const idle = await step(r);
    expect(idle).toMatchObject(saved);
    expect(idle.autofixedFrom).toBeUndefined();
    await landReviewed(r, "next.md", "next");
    expect((await step(r)).phase).toBe("idle");
    expect(r.runs).toHaveLength(0);
  });
  it("clears the autofix marker when a pin has left main", async () => {
    await using r = await rehearsalOf();
    await writeState(
      r.common,
      {
        autofixedFrom: tip(r, "main"),
        phase: "idle",
        recheck: fakeSha("d"),
      },
      r.clock
    );
    const idle = await step(r);
    expect(idle.note).toBe("recheck left main");
    expect(idle.autofixedFrom).toBeUndefined();
    expect(idle.recheck).toBeUndefined();
  });

  it("does not start an empty batch after a production-only fold", async () => {
    await using r = await rehearsalOf();
    await landHotfix(r);
    await step(r, true);
    expect((await step(r, true)).note).toBe("nothing to promote");
    expect(r.runs).toHaveLength(0);
  });
});
