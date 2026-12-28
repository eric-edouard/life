import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import {
  DEFAULT_INTERVAL_MINUTES,
  pausedPath,
  releasePausedPath,
} from "./promotion";
import {
  advance,
  CASE_TIMEOUT_MS,
  finishRun,
  git,
  landHotfix,
  landReviewed,
  rehearsalOf,
  step,
  tip,
} from "./promotion-rehearsal-fixture";
import { readState } from "./promotion-state";

setDefaultTimeout(CASE_TIMEOUT_MS);

const setManualPause = async (common: string): Promise<void> => {
  await rm(releasePausedPath(common), { force: true });
  await writeFile(pausedPath(common), "");
};

const setReleasePause = async (common: string): Promise<void> => {
  await mkdir(dirname(releasePausedPath(common)), { recursive: true });
  await writeFile(releasePausedPath(common), "");
  await writeFile(pausedPath(common), "");
};

const clearPause = async (common: string): Promise<void> => {
  await rm(pausedPath(common), { force: true });
  await rm(releasePausedPath(common), { force: true });
};

describe("promotion cadence and pause semantics", () => {
  it("uses a 10-minute default batch interval", () => {
    expect(DEFAULT_INTERVAL_MINUTES).toBe(10);
  });

  it("freezes every step on manual pause, but lets release-owned pause advance hosted/local and hold only publish", async () => {
    await using r = await rehearsalOf();
    const before = tip(r, "production");
    const candidate = await landReviewed(r, "a.md", "a");

    // Manual pause freezes idle -> hosted completely.
    await setManualPause(r.common);
    advance(r);
    const frozen = await step(r, true);
    expect(frozen.phase).toBe("idle");
    expect(r.runs).toHaveLength(0);
    expect(r.logs.at(-1)).toBe("paused");

    // Release-owned pause allows pinning, hosted, and local checks, then holds before moving production.
    await setReleasePause(r.common);
    const hosted = await step(r, true);
    expect(hosted.phase).toBe("hosted");
    expect(hosted.candidate).toBe(candidate);
    expect(r.runs).toHaveLength(1);

    finishRun(r, "success");
    const held = await step(r);
    expect(held.phase).toBe("publishing");
    expect(held.evidence).toBeDefined();
    expect(r.localCalls).toBe(1);
    expect(tip(r, "production")).toBe(before);
    expect(
      r.logs.some((line) => line.includes("holding production push"))
    ).toBe(true);

    // Subsequent step while still release-paused keeps holding without moving production.
    const stillHeld = await step(r);
    expect(stillHeld.phase).toBe("publishing");
    expect(tip(r, "production")).toBe(before);

    // Lifting the release pause publishes the already-verified candidate immediately.
    await clearPause(r.common);
    const promoted = await step(r);
    expect(promoted.phase).toBe("idle");
    expect(tip(r, "production")).toBe(candidate);
  });

  it("finishes promotion and preserves version tagging when production already reached candidate during release pause", async () => {
    await using r = await rehearsalOf();
    const candidate = await landReviewed(r, "lost.md", "lost");
    advance(r);
    await step(r);
    finishRun(r, "success");

    // Simulate a lost-response push that already moved production to candidate.
    r.isKillingAfterPush = true;
    const publishing = await step(r);
    expect(publishing.phase).toBe("publishing");
    expect(tip(r, "production")).toBe(candidate);
    const expectedTag = `v${publishing.version}`;
    expect(git(r.origin, "tag", "--list", expectedTag)).toBe("");

    // Even if a release pause is active when the next step runs, production === candidate reconciles FIRST.
    r.isKillingAfterPush = false;
    await setReleasePause(r.common);
    const finished = await step(r);
    expect(finished.phase).toBe("idle");
    expect(finished.lastPromoted?.head).toBe(candidate);
    expect(git(r.origin, "tag", "--list", expectedTag)).toBe(expectedTag);
  });

  it("drops stale evidence and re-pins when an emergency fix moves production during a release pause", async () => {
    await using r = await rehearsalOf();
    const candidate = await landReviewed(r, "work.md", "work");
    await setReleasePause(r.common);
    advance(r);
    await step(r, true);
    finishRun(r, "success");

    // Local checks pass and write evidence, held in publishing by the active release.
    const held = await step(r);
    expect(held.phase).toBe("publishing");
    expect(held.evidence).toBeDefined();
    expect(held.candidate).toBe(candidate);

    // Emergency hotfix moves production while held.
    const emergency = await landHotfix(r);
    await clearPause(r.common);

    // Next step must NOT publish stale evidence: it drops evidence and re-pins for fold.
    const repinned = await step(r);
    expect(repinned.phase).toBe("idle");
    expect(repinned.evidence).toBeUndefined();
    expect(tip(r, "production")).toBe(emergency);
    expect((await readState(r.common)).evidence).toBeUndefined();
  });
});
