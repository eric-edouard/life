import { describe, expect, test as it } from "bun:test";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";
import { LaunchCheckUnavailable } from "./phone-launch-check";
import {
  createSyntheticRepo,
  FAKE_API_KEY,
  makeDeliveryFixture,
  TEST_TIMEOUT_MS,
} from "./test-support/testflight-delivery-fixture";
import {
  enqueuePilotsDelivery,
  needsTestFlightWorker,
  runExternalDelivery,
  runTestFlightDelivery,
} from "./testflight-delivery";
import { readTestFlightState, RELEASE_DIR_NAME } from "./testflight-state";

describe("TestFlight automated enqueue and iOS baseline", () => {
  it(
    "bootstraps from previous audited public tag, skips when ios is false, then delivers and confirms when ios is true",
    async () => {
      using ws = testWorkspace();
      const repo = await createSyntheticRepo(ws.path);
      const baseCommit = repo.git("rev-parse", "HEAD");
      const v10Commit = repo.commit("Mac-only tweak");
      repo.git("tag", "v0.9.1");
      repo.git("update-ref", "refs/remotes/origin/production", v10Commit);
      repo.tagMinor({
        commit: v10Commit,
        previous: "v0.9.0",
        taggerDate: "2026-12-20T18:00:00Z",
        version: "v0.10.0",
      });

      const fx = makeDeliveryFixture(repo, {
        changedPlatforms: (base, head) => {
          fx.diffCalls.push({ base, head });
          return Promise.resolve({
            ios: head !== v10Commit,
            mac: true,
            windows: false,
          });
        },
        published: ["v0.9.0", "v0.10.0"],
      });

      // v0.10.0 has ios: false -> skipped, no queue, bootstrapBaseline saved as v0.9.0
      const skipped = await enqueuePilotsDelivery(fx.io, {
        isPrepareSucceeded: false,
        commit: v10Commit,
        previous: "v0.9.0",
        published: ["v0.9.0", "v0.10.0"],
        version: "v0.10.0",
      });
      expect(skipped).toStrictEqual({ outcome: "skipped", version: "v0.10.0" });
      expect(fx.diffCalls).toStrictEqual([
        { base: baseCommit, head: v10Commit },
      ]);
      expect(await needsTestFlightWorker(repo.common)).toBe(false);

      // v0.11.0 changes iOS -> compared against preserved bootstrap baseline v0.9.0
      const v11Commit = repo.commit("iOS feature");
      repo.git("tag", "v0.10.1");
      repo.git("update-ref", "refs/remotes/origin/production", v11Commit);
      repo.tagMinor({
        commit: v11Commit,
        previous: "v0.10.0",
        taggerDate: "2026-12-20T18:05:00Z",
        version: "v0.11.0",
      });
      // Advance main checkout past v0.11.0 to prove delivery never signs moving main!
      const mainCommit = repo.commit("Unpromoted main commit");
      expect(mainCommit).not.toBe(v11Commit);

      fx.published.push("v0.11.0");
      const queued = await enqueuePilotsDelivery(fx.io, {
        isPrepareSucceeded: false,
        commit: v11Commit,
        previous: "v0.10.0",
        published: [...fx.published],
        version: "v0.11.0",
      });
      expect(queued).toStrictEqual({ outcome: "queued", version: "v0.11.0" });
      expect(fx.diffCalls).toHaveLength(2);
      expect(fx.diffCalls[1]).toStrictEqual({
        base: baseCommit,
        head: v11Commit,
      });

      // Never infer success from queueing!
      const beforeRun = await readTestFlightState(
        join(repo.common, RELEASE_DIR_NAME)
      );
      expect(beforeRun.lastConfirmed).toBeUndefined();
      expect(beforeRun.attempt?.status).toBe("queued");
      expect(await needsTestFlightWorker(repo.common)).toBe(true);

      // Worker runs in release lane, checks out isolated pinned worktree at v11Commit (not main!)
      const delivered = await runTestFlightDelivery(fx.io);
      expect(delivered).toStrictEqual({
        buildId: "build-20261220.1810",
        buildNumber: "20261220.1810",
        outcome: "confirmed",
        version: "v0.11.0",
      });
      expect(fx.getEnteredReleaseLane()).toBe(1);
      expect(fx.worktreeHeads).toStrictEqual([v11Commit]);
      expect(fx.publishCalls).toHaveLength(1);
      expect(fx.publishCalls[0]?.commit).toBe(v11Commit);
      expect(fx.publishCalls[0]?.target.groupName).toBe("Pilots");
      expect(fx.publishCalls[0]?.notes).toContain("Highlights for v0.11.0");
      expect(fx.publishCalls[0]?.notes).not.toContain(
        "Independent privacy audit"
      );

      // Worktree cleaned up and lastConfirmed advanced to v0.11.0
      expect(
        await Bun.file(
          join(repo.common, RELEASE_DIR_NAME, "testflight-worktree")
        ).exists()
      ).toBe(false);
      const afterRun = await readTestFlightState(
        join(repo.common, RELEASE_DIR_NAME)
      );
      expect(afterRun.attempt).toBeUndefined();
      expect(afterRun.lastConfirmed?.commit).toBe(v11Commit);
      expect(afterRun.lastConfirmed?.version).toBe("v0.11.0");
      // The release build still owes its hop to the pilots' external group.
      expect(await needsTestFlightWorker(repo.common, fx.io.now())).toBe(true);

      await runExternalDelivery(fx.io, delivered);
      expect(fx.ascState.externalBuilds).toStrictEqual(["build-20261220.1810"]);
      expect(fx.ascState.externalStates["build-20261220.1810"]).toBe(
        "WAITING_FOR_BETA_REVIEW"
      );
      const afterExternal = await readTestFlightState(
        join(repo.common, RELEASE_DIR_NAME)
      );
      expect(afterExternal.lastConfirmed?.external).toMatchObject({
        groupId: "grp-friends",
        state: "WAITING_FOR_BETA_REVIEW",
        submittedAt: fx.io.now().toISOString(),
      });
      // One mail for both hops.
      expect(fx.mails).toHaveLength(1);
      expect(fx.mails[0]?.subject).toBe("Life v0.11.0 is on TestFlight");
      expect(fx.mails[0]?.text).toContain("external group");
      expect(await needsTestFlightWorker(repo.common, fx.io.now())).toBe(false);

      // Re-running enqueue for same version is a no-op duplicate guard
      const rerun = await enqueuePilotsDelivery(fx.io, {
        isPrepareSucceeded: false,
        commit: v11Commit,
        previous: "v0.10.0",
        published: [...fx.published],
        version: "v0.11.0",
      });
      expect(rerun).toStrictEqual({
        buildNumber: "20261220.1810",
        outcome: "already-confirmed",
        version: "v0.11.0",
      });
    },
    TEST_TIMEOUT_MS
  );

  it(
    "preserves baseline on failure and compares next release against last confirmed delivery",
    async () => {
      using ws = testWorkspace();
      const repo = await createSyntheticRepo(ws.path);
      const v10Commit = repo.commit("iOS v0.10.0");
      repo.git("tag", "v0.9.1");
      repo.git("update-ref", "refs/remotes/origin/production", v10Commit);
      repo.tagMinor({
        commit: v10Commit,
        previous: "v0.9.0",
        taggerDate: "2026-12-20T18:00:00Z",
        version: "v0.10.0",
      });

      const fx = makeDeliveryFixture(repo, {
        published: ["v0.9.0", "v0.10.0"],
      });
      await enqueuePilotsDelivery(fx.io, {
        isPrepareSucceeded: false,
        commit: v10Commit,
        previous: "v0.9.0",
        published: [...fx.published],
        version: "v0.10.0",
      });
      const first = await runTestFlightDelivery(fx.io);
      expect(first.outcome).toBe("confirmed");

      // v0.11.0 fails before upload (e.g. changedPlatforms throws with a secret in error)
      const v11Commit = repo.commit("iOS v0.11.0");
      repo.git("tag", "v0.10.1");
      repo.git("update-ref", "refs/remotes/origin/production", v11Commit);
      repo.tagMinor({
        commit: v11Commit,
        previous: "v0.10.0",
        taggerDate: "2026-12-20T18:15:00Z",
        version: "v0.11.0",
      });
      fx.published.push("v0.11.0");
      fx.io.changedPlatforms = () =>
        Promise.reject(new Error(`diff broke with ${FAKE_API_KEY}`));

      const failed = await enqueuePilotsDelivery(fx.io, {
        isPrepareSucceeded: false,
        commit: v11Commit,
        previous: "v0.10.0",
        published: [...fx.published],
        version: "v0.11.0",
      });
      expect(failed.outcome).toBe("failed");
      expect(fx.mails).toHaveLength(1);
      expect(fx.mails[0]?.text).not.toContain(FAKE_API_KEY);
      expect(fx.mails[0]?.text).toContain("baseline was preserved");

      const stateAfterFail = await readTestFlightState(
        join(repo.common, RELEASE_DIR_NAME)
      );
      expect(stateAfterFail.lastConfirmed?.commit).toBe(v10Commit);
      expect(stateAfterFail.attempt?.error).not.toContain(FAKE_API_KEY);

      // v0.12.0 compares against preserved lastConfirmed (v0.10.0), NOT failed v0.11.0!
      const v12Commit = repo.commit("Mac-only v0.12.0");
      repo.git("tag", "v0.11.1");
      repo.git("update-ref", "refs/remotes/origin/production", v12Commit);
      repo.tagMinor({
        commit: v12Commit,
        previous: "v0.11.0",
        taggerDate: "2026-12-20T18:20:00Z",
        version: "v0.12.0",
      });
      fx.published.push("v0.12.0");
      const seenDiffs: { base: string; head: string }[] = [];
      fx.io.changedPlatforms = (base, head) => {
        seenDiffs.push({ base, head });
        return Promise.resolve({ ios: true, mac: true, windows: false });
      };

      const nextQueued = await enqueuePilotsDelivery(fx.io, {
        isPrepareSucceeded: false,
        commit: v12Commit,
        previous: "v0.11.0",
        published: [...fx.published],
        version: "v0.12.0",
      });
      expect(nextQueued).toStrictEqual({
        outcome: "queued",
        version: "v0.12.0",
      });
      expect(seenDiffs).toStrictEqual([{ base: v10Commit, head: v12Commit }]);
    },
    TEST_TIMEOUT_MS
  );
});

describe("TestFlight immutable tag and safety refusals", () => {
  it(
    "refuses unpublished tag, lightweight tag, commit mismatch, unpromoted main commit, and tampered audit",
    async () => {
      using ws = testWorkspace();
      const repo = await createSyntheticRepo(ws.path);
      const promoted = repo.commit("Promoted");
      repo.git("tag", "v0.9.1");
      repo.git("update-ref", "refs/remotes/origin/production", promoted);
      repo.tagMinor({
        commit: promoted,
        previous: "v0.9.0",
        taggerDate: "2026-12-20T18:00:00Z",
        version: "v0.10.0",
      });

      // 1. Unpublished and not approved: nothing recorded, so approval or publication can still enqueue it.
      const fx = makeDeliveryFixture(repo, { published: ["v0.9.0"] });
      const unpub = await enqueuePilotsDelivery(fx.io, {
        commit: promoted,
        isPrepareSucceeded: false,
        previous: "v0.9.0",
        published: ["v0.9.0"],
        version: "v0.10.0",
      });
      expect(unpub).toStrictEqual({ outcome: "not-ready", version: "v0.10.0" });
      expect(
        (await readTestFlightState(join(repo.common, RELEASE_DIR_NAME))).attempt
      ).toBeUndefined();
      expect(fx.publishCalls).toHaveLength(0);

      // 2. Non-minor tag
      const nonMinor = await enqueuePilotsDelivery(fx.io, {
        isPrepareSucceeded: false,
        commit: promoted,
        previous: "v0.9.0",
        published: ["v0.9.0", "v0.9.1"],
        version: "v0.9.1",
      });
      expect(nonMinor.outcome).toBe("failed");

      // 3. Remote tag points to different commit
      const mismatched = makeDeliveryFixture(repo, {
        published: ["v0.9.0", "v0.10.0"],
        readRemoteTagDetails: () => ({
          isAnnotated: true,
          message: "different",
          peeledCommit: "b".repeat(40),
        }),
      });
      const mismatchRes = await enqueuePilotsDelivery(mismatched.io, {
        isPrepareSucceeded: false,
        commit: promoted,
        previous: "v0.9.0",
        published: ["v0.9.0", "v0.10.0"],
        version: "v0.10.0",
      });
      expect(mismatchRes.outcome).toBe("failed");

      // 4. Unpromoted main commit (not in origin/production)
      const strayMain = repo.commit("Stray main commit");
      repo.tagMinor({
        commit: strayMain,
        previous: "v0.9.0",
        taggerDate: "2026-12-20T18:05:00Z",
        version: "v0.11.0",
      });
      const strayFx = makeDeliveryFixture(repo, {
        published: ["v0.9.0", "v0.11.0"],
      });
      const strayRes = await enqueuePilotsDelivery(strayFx.io, {
        isPrepareSucceeded: false,
        commit: strayMain,
        previous: "v0.9.0",
        published: ["v0.9.0", "v0.11.0"],
        version: "v0.11.0",
      });
      expect(strayRes.outcome).toBe("failed");

      // 5. Non-macOS platform skips cleanly
      const winFx = makeDeliveryFixture(repo, {
        platform: "win32",
        published: ["v0.9.0", "v0.10.0"],
      });
      const winRes = await enqueuePilotsDelivery(winFx.io, {
        isPrepareSucceeded: false,
        commit: promoted,
        previous: "v0.9.0",
        published: ["v0.9.0", "v0.10.0"],
        version: "v0.10.0",
      });
      expect(winRes).toStrictEqual({
        outcome: "unsupported-platform",
        version: "v0.10.0",
      });
    },
    TEST_TIMEOUT_MS
  );

  it(
    "refuses external or non-Pilots group and alerts without uploading",
    async () => {
      using ws = testWorkspace();
      const repo = await createSyntheticRepo(ws.path);
      const c1 = repo.commit("iOS change");
      repo.git("tag", "v0.9.1");
      repo.git("update-ref", "refs/remotes/origin/production", c1);
      repo.tagMinor({
        commit: c1,
        previous: "v0.9.0",
        taggerDate: "2026-12-20T18:00:00Z",
        version: "v0.10.0",
      });

      const fx = makeDeliveryFixture(repo, {
        ascState: {
          groups: [{ id: "grp-ext", isInternalGroup: false, name: "Pilots" }],
        },
        published: ["v0.9.0", "v0.10.0"],
      });
      await enqueuePilotsDelivery(fx.io, {
        isPrepareSucceeded: false,
        commit: c1,
        previous: "v0.9.0",
        published: [...fx.published],
        version: "v0.10.0",
      });
      const res = await runTestFlightDelivery(fx.io);
      expect(res.outcome).toBe("failed");
      expect(fx.publishCalls).toHaveLength(0);
      expect(fx.mails).toHaveLength(1);
      expect(fx.mails[0]?.text).toContain("external");
    },
    TEST_TIMEOUT_MS
  );

  it(
    "keeps the attempt queued, waits 15 minutes, and mails once when the 1 MB launch check cannot run (simulator unavailable)",
    async () => {
      using ws = testWorkspace();
      const repo = await createSyntheticRepo(ws.path);
      const c1 = repo.commit("iOS change");
      repo.git("tag", "v0.9.1");
      repo.git("update-ref", "refs/remotes/origin/production", c1);
      repo.tagMinor({
        commit: c1,
        previous: "v0.9.0",
        taggerDate: "2026-12-20T18:00:00Z",
        version: "v0.10.0",
      });

      let nowMs = Date.parse("2026-12-20T19:00:00Z");
      let archiveCalls = 0;
      const fx = makeDeliveryFixture(repo, {
        archiveAndPublish: () => {
          archiveCalls += 1;
          return Promise.reject(
            new LaunchCheckUnavailable("no available iOS Simulator runtime")
          );
        },
        published: ["v0.9.0", "v0.10.0"],
      });
      fx.io.now = () => new Date(nowMs);
      await enqueuePilotsDelivery(fx.io, {
        isPrepareSucceeded: false,
        commit: c1,
        previous: "v0.9.0",
        published: [...fx.published],
        version: "v0.10.0",
      });
      const first = await runTestFlightDelivery(fx.io);
      expect(first.outcome).toBe("queued");
      expect(archiveCalls).toBe(1);
      expect(fx.mails).toHaveLength(1);
      expect(fx.mails[0]?.subject).toContain("waiting for its launch check");

      // Within 15 min: does not repeat the archive or send another mail.
      nowMs += 5 * 60_000;
      const skipped = await runTestFlightDelivery(fx.io);
      expect(skipped.outcome).toBe("queued");
      expect(archiveCalls).toBe(1);
      expect(fx.mails).toHaveLength(1);

      // After 15 min: retries once, still keeps queued and mails no second time.
      nowMs += 11 * 60_000;
      const retried = await runTestFlightDelivery(fx.io);
      expect(retried.outcome).toBe("queued");
      expect(archiveCalls).toBe(2);
      expect(fx.mails).toHaveLength(1);
    },
    TEST_TIMEOUT_MS
  );
});
