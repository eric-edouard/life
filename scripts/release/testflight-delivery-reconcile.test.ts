import { describe, expect, test as it } from "bun:test";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";
import {
  createSyntheticRepo,
  makeDeliveryFixture,
  TEST_TIMEOUT_MS,
} from "./test-support/testflight-delivery-fixture";
import {
  enqueuePilotsDelivery,
  needsTestFlightWorker,
  runExternalDelivery,
  runTestFlightDelivery,
} from "./testflight-delivery";
import { startRepairAgent } from "./testflight-repair";
import {
  claimTestFlight,
  readTestFlightState,
  RELEASE_DIR_NAME,
  writeTestFlightState,
} from "./testflight-state";

describe("TestFlight durable receipt and ASC reconciliation", () => {
  it(
    "reconciles an interrupted upload against ASC without blind retry across processing -> confirmed",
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
        archiveAndPublish: async (opts): Promise<void> => {
          fx.publishCalls.push(opts);
          // Durable receipt written strictly before upload!
          await opts.beforeUpload();
          const onDisk = await readTestFlightState(
            join(repo.common, RELEASE_DIR_NAME)
          );
          expect(onDisk.attempt?.status).toBe("uploading");
          expect(onDisk.attempt?.buildNumber).toBe(opts.buildNumber);
          // Simulate ASC receiving the upload and starting processing while CLI times out!
          fx.ascState.builds.push({
            id: "build-abc",
            processingState: "PROCESSING",
            uploadedDate: "2026-12-20T18:10:00Z",
            version: opts.buildNumber,
          });
          throw new Error("connection reset while waiting for ASC");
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
      const firstRun = await runTestFlightDelivery(fx.io);
      expect(firstRun.outcome).toBe("uncertain");
      expect(fx.publishCalls).toHaveLength(1);
      expect(fx.mails).toHaveLength(1);
      expect(fx.mails[0]?.subject).toContain("still processing");

      // Baseline is NOT advanced while uncertain
      const midState = await readTestFlightState(
        join(repo.common, RELEASE_DIR_NAME)
      );
      expect(midState.lastConfirmed).toBeUndefined();
      expect(midState.attempt?.status).toBe("uncertain");
      expect(await needsTestFlightWorker(repo.common)).toBe(true);

      // Next promoter step while still processing: NO second upload, NO duplicate mail!
      const secondRun = await runTestFlightDelivery(fx.io);
      expect(secondRun.outcome).toBe("uncertain");
      expect(fx.publishCalls).toHaveLength(1);
      expect(fx.mails).toHaveLength(1);

      // Once ASC finishes processing and build is in Pilots: reconciles as confirmed with zero re-upload!
      fx.ascState.builds[0] = {
        id: "build-abc",
        processingState: "VALID",
        uploadedDate: "2026-12-20T18:10:00Z",
        version: "20261220.1810",
      };
      fx.ascState.groupBuilds.push("build-abc");

      const thirdRun = await runTestFlightDelivery(fx.io);
      expect(thirdRun).toStrictEqual({
        buildId: "build-abc",
        buildNumber: "20261220.1810",
        outcome: "confirmed",
        version: "v0.10.0",
      });
      expect(fx.publishCalls).toHaveLength(1);
      const finalState = await readTestFlightState(
        join(repo.common, RELEASE_DIR_NAME)
      );
      expect(finalState.attempt).toBeUndefined();
      expect(finalState.lastConfirmed?.buildId).toBe("build-abc");
    },
    TEST_TIMEOUT_MS
  );

  it(
    "alerts instead of blind retry when uncertain upload is absent, FAILED, or VALID-not-in-Pilots, and retries undelivered alert mail",
    async () => {
      using ws = testWorkspace();
      const repo = await createSyntheticRepo(ws.path);
      const c1 = repo.commit("iOS change");
      const stateDir = join(repo.common, RELEASE_DIR_NAME);

      const seedUploading = async (buildNumber: string) => {
        await writeTestFlightState(stateDir, {
          attempt: {
            appId: "app-1",
            buildNumber,
            commit: c1,
            enqueuedAt: "2026-12-20T18:00:00Z",
            groupId: "grp-pilots",
            groupName: "Pilots",
            status: "uploading",
            updatedAt: "2026-12-20T18:05:00Z",
            version: "v0.10.0",
          },
          confirmed: [],
          manualAttempts: [],
        });
      };

      // Case 1: absent on ASC -> fails and alerts, NO blind upload; mail retry works when mail fails transiently
      await seedUploading("20261220.1805");
      const absentFx = makeDeliveryFixture(repo, { mailOk: false });
      const res1 = await runTestFlightDelivery(absentFx.io);
      expect(res1.outcome).toBe("failed");
      expect(absentFx.publishCalls).toHaveLength(0);
      expect(absentFx.mails).toHaveLength(1);
      expect(await needsTestFlightWorker(repo.common)).toBe(true);

      // Mail succeeds on retry -> alertedAt set, and once its repair agent started the worker is idle
      absentFx.setMailOk(true);
      await runTestFlightDelivery(absentFx.io);
      await startRepairAgent(absentFx.io);
      expect(absentFx.mails).toHaveLength(2);
      expect(absentFx.publishCalls).toHaveLength(0);
      expect(await needsTestFlightWorker(repo.common)).toBe(false);

      // An earlier processing alert must not suppress the final failure.
      await seedUploading("20261220.1810");
      const failed = makeDeliveryFixture(repo, {
        ascState: {
          builds: [
            {
              id: "bad",
              processingState: "PROCESSING",
              version: "20261220.1810",
            },
          ],
        },
      });
      expect((await runTestFlightDelivery(failed.io)).outcome).toBe(
        "uncertain"
      );
      failed.ascState.builds = [
        { id: "bad", processingState: "FAILED", version: "20261220.1810" },
      ];
      expect((await runTestFlightDelivery(failed.io)).outcome).toBe("failed");
      await runTestFlightDelivery(failed.io);
      expect(failed.mails).toHaveLength(2);
      expect(failed.mails[0]?.subject).toContain("processing");
      expect(failed.mails[1]?.subject).toContain("delivery failed");
      expect(failed.publishCalls).toHaveLength(0);

      // Assignment without confirmed membership must still fail.
      await seedUploading("20261220.1806");
      const notInGroupFx = makeDeliveryFixture(repo, {
        ascState: {
          builds: [
            {
              id: "build-orphan",
              processingState: "VALID",
              version: "20261220.1806",
            },
          ],
          groupBuilds: [],
          ignoreAssignment: true,
        },
      });
      const res2 = await runTestFlightDelivery(notInGroupFx.io);
      expect(res2.outcome).toBe("failed");
      expect(notInGroupFx.publishCalls).toHaveLength(0);
      expect(notInGroupFx.mails[0]?.text).toContain("build-orphan");
      expect(notInGroupFx.mails[0]?.text).toContain("not in Pilots");

      await seedUploading("20261220.1806");
      const repair = makeDeliveryFixture(repo, {
        ascState: { builds: notInGroupFx.ascState.builds },
      });
      expect((await runTestFlightDelivery(repair.io)).outcome).toBe(
        "confirmed"
      );
      expect(repair.ascCalls.filter((args) => args[0] === "publish")).toEqual([
        [
          "publish",
          "testflight",
          "--app",
          "app-1",
          "--build",
          "build-orphan",
          "--group",
          "grp-pilots",
        ],
      ]);
      expect(repair.publishCalls).toHaveLength(0);
      await seedUploading("20261220.1806");
      const changed = makeDeliveryFixture(repo, {
        ascState: {
          builds: notInGroupFx.ascState.builds,
          groups: [
            { id: "replacement", isInternalGroup: true, name: "Pilots" },
          ],
        },
      });
      expect((await runTestFlightDelivery(changed.io)).outcome).toBe("failed");
      expect(changed.ascCalls.some((args) => args[0] === "publish")).toBe(
        false
      );

      // Case 3: ASC unreachable -> stays uncertain, alerts once, no blind retry
      await seedUploading("20261220.1807");
      const unreachableFx = makeDeliveryFixture(repo, {
        ascState: { throwOnReconcile: "ASC timeout" },
      });
      const res3 = await runTestFlightDelivery(unreachableFx.io);
      expect(res3.outcome).toBe("uncertain");
      expect(unreachableFx.publishCalls).toHaveLength(0);
      expect(unreachableFx.mails).toHaveLength(1);
    },
    TEST_TIMEOUT_MS
  );
});

describe("TestFlight duplicate manual delivery detection", () => {
  it(
    "detects a clean tracked manual delivery of the exact commit and adopts it without re-uploading",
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

      const stateDir = join(repo.common, RELEASE_DIR_NAME);
      await writeTestFlightState(stateDir, {
        confirmed: [
          {
            appId: "app-1",
            buildId: "build-manual-1",
            buildNumber: "20261220.1755",
            commit: c1,
            confirmedAt: "2026-12-20T17:58:00Z",
            groupId: "grp-pilots",
            groupName: "Pilots",
            source: "manual",
          },
        ],
        manualAttempts: [],
      });

      const fx = makeDeliveryFixture(repo, {
        published: ["v0.9.0", "v0.10.0"],
      });
      const enqueued = await enqueuePilotsDelivery(fx.io, {
        isPrepareSucceeded: false,
        commit: c1,
        previous: "v0.9.0",
        published: [...fx.published],
        version: "v0.10.0",
      });
      expect(enqueued).toStrictEqual({
        buildNumber: "20261220.1755",
        outcome: "already-confirmed",
        version: "v0.10.0",
      });
      expect(fx.publishCalls).toHaveLength(0);
      const state = await readTestFlightState(stateDir);
      expect(state.lastConfirmed?.commit).toBe(c1);
      expect(state.lastConfirmed?.version).toBe("v0.10.0");
      expect(state.lastConfirmed?.source).toBe("manual");
    },
    TEST_TIMEOUT_MS
  );

  it(
    "detects an untracked manual ASC build uploaded after tag creation and refuses duplicate upload",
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
          builds: [
            {
              id: "build-xcode-manual",
              processingState: "VALID",
              uploadedDate: "2026-12-20T18:03:00Z",
              version: "20261220.1803",
            },
          ],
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
      expect(fx.mails[0]?.text).toContain("untracked manual ASC build");
      expect(fx.mails[0]?.text).toContain("20261220.1803");

      // Baseline preserved (not falsely advanced for an unverified external upload)
      const state = await readTestFlightState(
        join(repo.common, RELEASE_DIR_NAME)
      );
      expect(state.lastConfirmed).toBeUndefined();
    },
    TEST_TIMEOUT_MS
  );
});

it("serializes the publisher, the manual command and the signing worker", async () => {
  using ws = testWorkspace();
  {
    using first = await claimTestFlight(ws.path);
    expect(first).not.toBeNull();
    expect(await claimTestFlight(ws.path)).toBeNull();
  }
  using next = await claimTestFlight(ws.path);
  expect(next).not.toBeNull();
});

it(
  "reconciles an interrupted manual upload even after the signing job was queued",
  async () => {
    using ws = testWorkspace();
    const repo = await createSyntheticRepo(ws.path);
    const commit = repo.commit("iOS change");
    const stateDir = join(repo.common, RELEASE_DIR_NAME);
    const now = "2026-12-20T18:00:00Z";
    const buildNumber = "20261220.1755";
    await writeTestFlightState(stateDir, {
      attempt: {
        commit,
        enqueuedAt: now,
        status: "queued",
        updatedAt: now,
        version: "v0.10.0",
      },
      confirmed: [],
      manualAttempts: [
        {
          appId: "app-1",
          buildNumber,
          commit,
          dirty: false,
          groupId: "grp-pilots",
          groupName: "Pilots",
          startedAt: now,
          status: "uncertain",
          updatedAt: now,
        },
      ],
    });
    const fx = makeDeliveryFixture(repo, {
      ascState: {
        builds: [
          {
            id: "build-manual",
            processingState: "VALID",
            version: buildNumber,
          },
        ],
        groupBuilds: [],
      },
    });
    expect((await runTestFlightDelivery(fx.io)).outcome).toBe("confirmed");
    expect(fx.publishCalls).toHaveLength(0);
    const state = await readTestFlightState(stateDir);
    expect(state.lastConfirmed?.source).toBe("manual");
    expect(state.manualAttempts[0]?.status).toBe("confirmed");
  },
  TEST_TIMEOUT_MS
);

describe("A release build's hop to the pilots' external group", () => {
  const confirmedAt = "2026-12-20T18:10:00.000Z";

  const releaseConfirmedInPilots = async (
    dir: string,
    overrides: Parameters<typeof makeDeliveryFixture>[1] = {}
  ) => {
    const repo = await createSyntheticRepo(dir);
    const commit = repo.commit("iOS feature");
    repo.git("tag", "v0.9.1");
    repo.git("update-ref", "refs/remotes/origin/production", commit);
    repo.tagMinor({
      commit,
      previous: "v0.9.0",
      taggerDate: "2026-12-20T18:00:00Z",
      version: "v0.10.0",
    });
    const entry = {
      appId: "app-1",
      buildId: "build-1",
      buildNumber: "20261220.1810",
      commit,
      confirmedAt,
      groupId: "grp-pilots",
      groupName: "Pilots" as const,
      source: "auto" as const,
      version: "v0.10.0",
    };
    const stateDir = join(repo.common, RELEASE_DIR_NAME);
    await writeTestFlightState(stateDir, {
      confirmed: [entry],
      lastConfirmed: entry,
      manualAttempts: [],
    });
    const fx = makeDeliveryFixture(repo, {
      now: new Date("2026-12-20T18:15:00.000Z"),
      published: ["v0.9.0", "v0.10.0"],
      ...overrides,
    });
    return { fx, repo, stateDir };
  };

  it(
    "mails once on a failure, retries each pass, then sends and stops within 24 hours",
    async () => {
      using ws = testWorkspace();
      const { fx, repo, stateDir } = await releaseConfirmedInPilots(ws.path, {
        ascState: { externalGroups: [] },
      });
      expect(await needsTestFlightWorker(repo.common, fx.io.now())).toBe(true);

      await runExternalDelivery(fx.io, { outcome: "idle" });
      let state = await readTestFlightState(stateDir);
      expect(state.lastConfirmed?.external?.submittedAt).toBeUndefined();
      expect(state.lastConfirmed?.external?.alertedAt).toBeDefined();
      expect(fx.mails.map((m) => m.subject)).toStrictEqual([
        "Life v0.10.0 is not yet with TestFlight pilots",
      ]);

      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(fx.mails).toHaveLength(1);
      expect(await needsTestFlightWorker(repo.common, fx.io.now())).toBe(true);

      fx.ascState.externalGroups.push("grp-friends");
      await runExternalDelivery(fx.io, { outcome: "idle" });
      state = await readTestFlightState(stateDir);
      expect(state.lastConfirmed?.external?.submittedAt).toBeDefined();
      expect(state.confirmed.at(-1)?.external?.submittedAt).toBeDefined();
      expect(fx.mails.at(-1)?.subject).toBe(
        "Life v0.10.0 is with TestFlight pilots"
      );
      expect(await needsTestFlightWorker(repo.common, fx.io.now())).toBe(false);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "gives up 24 hours after the Pilots confirmation",
    async () => {
      using ws = testWorkspace();
      const { fx, repo } = await releaseConfirmedInPilots(ws.path);
      const dayLater = new Date(Date.parse(confirmedAt) + 24 * 60 * 60 * 1000);
      expect(await needsTestFlightWorker(repo.common, dayLater)).toBe(false);
      fx.setNow(dayLater);
      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(fx.ascState.externalBuilds).toStrictEqual([]);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "never sends a release that a newer published release superseded",
    async () => {
      using ws = testWorkspace();
      const { fx, repo, stateDir } = await releaseConfirmedInPilots(ws.path, {
        published: ["v0.9.0", "v0.10.0", "v0.11.0"],
      });
      const newer = repo.commit("Newer release");
      repo.tagMinor({
        commit: newer,
        previous: "v0.10.0",
        taggerDate: "2026-12-20T18:12:00Z",
        version: "v0.11.0",
      });
      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(
        fx.ascCalls.filter(
          (args) => args[1] === "add-groups" || args[1] === "review"
        )
      ).toStrictEqual([]);
      const state = await readTestFlightState(stateDir);
      expect(state.lastConfirmed?.external?.error).toContain("superseded");
    },
    TEST_TIMEOUT_MS
  );

  it(
    "reads Apple first: a build already in review is done without linking or submitting again",
    async () => {
      using ws = testWorkspace();
      const { fx, stateDir } = await releaseConfirmedInPilots(ws.path, {
        ascState: {
          externalBuilds: ["build-1"],
          externalStates: { "build-1": "IN_BETA_TESTING" },
        },
      });
      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(
        fx.ascCalls.filter(
          (args) => args[1] === "add-groups" || args[1] === "review"
        )
      ).toStrictEqual([]);
      const state = await readTestFlightState(stateDir);
      expect(state.lastConfirmed?.external?.state).toBe("IN_BETA_TESTING");
      expect(state.lastConfirmed?.external?.submittedAt).toBeDefined();
    },
    TEST_TIMEOUT_MS
  );

  it(
    "links but does not count a build Apple has not taken for review",
    async () => {
      using ws = testWorkspace();
      const { fx, stateDir } = await releaseConfirmedInPilots(ws.path, {
        ascState: {
          externalStates: { "build-1": "MISSING_EXPORT_COMPLIANCE" },
        },
      });
      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(fx.ascState.externalBuilds).toStrictEqual(["build-1"]);
      expect(fx.ascCalls.some((args) => args[1] === "review")).toBe(false);
      const state = await readTestFlightState(stateDir);
      expect(state.lastConfirmed?.external?.submittedAt).toBeUndefined();
      expect(state.lastConfirmed?.external?.error).toContain(
        "MISSING_EXPORT_COMPLIANCE"
      );
    },
    TEST_TIMEOUT_MS
  );

  it(
    "sends a manual build a release adopts, timing its 24 hours from the adoption",
    async () => {
      using ws = testWorkspace();
      const { fx, repo, stateDir } = await releaseConfirmedInPilots(ws.path);
      const state = await readTestFlightState(stateDir);
      if (state.lastConfirmed === undefined) {
        throw new Error("expected lastConfirmed");
      }
      const manual = {
        ...state.lastConfirmed,
        confirmedAt: "2026-12-18T09:00:00.000Z",
        source: "manual" as const,
        version: undefined,
      };
      await writeTestFlightState(stateDir, {
        confirmed: [manual],
        manualAttempts: [],
      });
      const adopted = await enqueuePilotsDelivery(fx.io, {
        isPrepareSucceeded: false,
        commit: manual.commit,
        previous: "v0.9.0",
        published: [...fx.published],
        version: "v0.10.0",
      });
      expect(adopted.outcome).toBe("already-confirmed");
      expect(await needsTestFlightWorker(repo.common, fx.io.now())).toBe(true);
      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(fx.ascState.externalBuilds).toStrictEqual(["build-1"]);
      const after = await readTestFlightState(stateDir);
      expect(after.lastConfirmed?.adoptedAt).toBe(fx.io.now().toISOString());
      expect(after.lastConfirmed?.external?.submittedAt).toBeDefined();
    },
    TEST_TIMEOUT_MS
  );

  it(
    "leaves a manual build that no release adopted in Pilots only",
    async () => {
      using ws = testWorkspace();
      const { fx, repo, stateDir } = await releaseConfirmedInPilots(ws.path);
      const state = await readTestFlightState(stateDir);
      if (state.lastConfirmed === undefined) {
        throw new Error("expected lastConfirmed");
      }
      const manual = {
        ...state.lastConfirmed,
        source: "manual" as const,
        version: undefined,
      };
      await writeTestFlightState(stateDir, {
        ...state,
        confirmed: [manual],
        lastConfirmed: manual,
      });
      expect(await needsTestFlightWorker(repo.common, fx.io.now())).toBe(false);
      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(fx.ascCalls).toStrictEqual([]);
    },
    TEST_TIMEOUT_MS
  );
});
