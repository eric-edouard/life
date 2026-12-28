import { describe, expect, test as it } from "bun:test";

import { testWorkspace } from "../shared/test-workspace";
import { launchPrivateAgent, UnsureLaunch } from "./private-agent";
import {
  createSyntheticRepo,
  makeDeliveryFixture,
  TEST_TIMEOUT_MS,
} from "./test-support/testflight-delivery-fixture";
import {
  enqueuePilotsDelivery,
  needsTestFlightWorker,
  retryFailedDelivery,
  runTestFlightDelivery,
} from "./testflight-delivery";
import { LOST_RECEIPT_ERROR } from "./testflight-reconcile";
import { REPAIR_TITLE, startRepairAgent } from "./testflight-repair";
import type { DeliveryAttempt } from "./testflight-state";
import { readTestFlightState, writeTestFlightState } from "./testflight-state";
import { stateDirOf } from "./testflight-verify";

const VERSION = "v0.10.0";
const PUBLISHED = ["v0.9.0", VERSION];

/** An approved release whose archive fails the way v1.4.0's did, until `heal`. */
const failedRelease = async (
  path: string,
  overrides: Parameters<typeof makeDeliveryFixture>[1] = {}
) => {
  const repo = await createSyntheticRepo(path);
  const commit = repo.commit("iOS change");
  repo.git("tag", "v0.9.1");
  repo.git("update-ref", "refs/remotes/origin/production", commit);
  repo.tagMinor({
    commit,
    previous: "v0.9.0",
    taggerDate: "2026-12-20T18:00:00Z",
    version: VERSION,
  });
  const health = { archives: false };
  const fx = makeDeliveryFixture(repo, { published: PUBLISHED, ...overrides });
  const publish = fx.io.archiveAndPublish;
  fx.io.archiveAndPublish = (options) =>
    health.archives
      ? publish(options)
      : Promise.reject(new Error("exportArchive: No Accounts"));
  await enqueuePilotsDelivery(fx.io, {
    commit,
    isPrepareSucceeded: true,
    previous: "v0.9.0",
    published: PUBLISHED,
    version: VERSION,
  });
  await runTestFlightDelivery(fx.io);
  const stateDir = stateDirOf(repo.common);
  const readAttempt = async (): Promise<DeliveryAttempt | undefined> =>
    (await readTestFlightState(stateDir)).attempt;
  const seedAttempt = async (
    change: Partial<DeliveryAttempt>
  ): Promise<void> => {
    const state = await readTestFlightState(stateDir);
    if (state.attempt === undefined) throw new Error("no attempt");
    await writeTestFlightState(stateDir, {
      ...state,
      attempt: { ...state.attempt, ...change },
    });
  };
  return { commit, fx, health, readAttempt, repo, seedAttempt };
};

describe("TestFlight repair", () => {
  it(
    "starts one agent for a failed delivery, one already mailed included, then delivers on its retry",
    async () => {
      using ws = testWorkspace();
      const { fx, health, readAttempt, repo } = await failedRelease(ws.path);
      expect(fx.mails).toHaveLength(1);
      expect((await readAttempt())?.repair).toBeUndefined();
      expect(await needsTestFlightWorker(repo.common)).toBe(true);

      await startRepairAgent(fx.io);
      await startRepairAgent(fx.io);
      expect(fx.launches.map(({ title }) => title)).toStrictEqual([
        "TestFlight repair",
      ]);
      expect(fx.launches[0]?.brief).toContain("No Accounts");
      expect(fx.launches[0]?.brief).toContain(`testflight-retry ${VERSION}`);
      expect(await needsTestFlightWorker(repo.common)).toBe(false);

      health.archives = true;
      const delivered = await retryFailedDelivery(fx.io, VERSION);
      expect(delivered.outcome).toBe("confirmed");
      expect(await readAttempt()).toBeUndefined();
      expect(fx.publishCalls).toHaveLength(1);
      expect(fx.mails).toHaveLength(1);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "tries a launcher that fails three times, and still mails",
    async () => {
      using ws = testWorkspace();
      const { fx, readAttempt, repo } = await failedRelease(ws.path, {
        launcherOk: () => false,
      });
      for (const launches of [1, 2, 3]) {
        // oxlint-disable-next-line no-await-in-loop -- one promoter step after the other
        await startRepairAgent(fx.io);
        // oxlint-disable-next-line no-await-in-loop -- one promoter step after the other
        expect((await readAttempt())?.repair).toStrictEqual({
          launches,
          retries: 0,
        });
      }
      await startRepairAgent(fx.io);
      expect(fx.launches).toHaveLength(3);
      expect(await needsTestFlightWorker(repo.common)).toBe(false);
      expect(fx.mails).toHaveLength(1);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "never starts a second agent after a launcher that did not answer",
    async () => {
      using ws = testWorkspace();
      const { fx, repo } = await failedRelease(ws.path, {
        launcherOk: () => {
          throw new UnsureLaunch("cut off");
        },
      });
      await startRepairAgent(fx.io);
      await startRepairAgent(fx.io);
      expect(fx.launches).toHaveLength(1);
      expect(await needsTestFlightWorker(repo.common)).toBe(false);
      expect(fx.mails).toHaveLength(1);
    },
    TEST_TIMEOUT_MS
  );

  it("cuts off a launcher that hangs, and tells that from one that fails", () => {
    using ws = testWorkspace();
    const launch = (command: string): string => {
      const before = process.env.LIFE_PROMOTION_AGENT;
      process.env.LIFE_PROMOTION_AGENT = command;
      try {
        return launchPrivateAgent(
          { brief: "b", cwd: ws.path, role: "coordinate", title: "t" },
          300
        );
      } finally {
        if (before === undefined) delete process.env.LIFE_PROMOTION_AGENT;
        else process.env.LIFE_PROMOTION_AGENT = before;
      }
    };
    expect(() => launch("sleep 30; true")).toThrow(UnsureLaunch);
    expect(() => launch("false")).toThrow("Agent launcher failed: exit 1");
    expect(launch("echo thread-1; true")).toBe("thread-1");
  });

  it(
    "keeps the retry count through failures at enqueue and at the archive, then stops and mails",
    async () => {
      using ws = testWorkspace();
      const { fx, readAttempt } = await failedRelease(ws.path);
      await startRepairAgent(fx.io);

      expect((await retryFailedDelivery(fx.io, VERSION)).outcome).toBe(
        "failed"
      );
      expect((await readAttempt())?.repair?.retries).toBe(1);

      // The tag no longer verifies: the enqueue itself fails.
      const readRemote = fx.io.readRemoteTagDetails;
      fx.io.readRemoteTagDetails = () => undefined;
      expect((await retryFailedDelivery(fx.io, VERSION)).outcome).toBe(
        "failed"
      );
      expect((await readAttempt())?.repair?.retries).toBe(2);
      expect(fx.mails).toHaveLength(1);

      // Thrown before its one write: the failed attempt and its count stay.
      fx.io.readRemoteTagDetails = readRemote;
      const readPublished = fx.io.readPublished;
      fx.io.readPublished = () => {
        throw new Error("GitHub is down");
      };
      await expect(retryFailedDelivery(fx.io, VERSION)).rejects.toThrow("down");
      expect((await readAttempt())?.repair?.retries).toBe(2);
      fx.io.readPublished = readPublished;

      expect((await retryFailedDelivery(fx.io, VERSION)).outcome).toBe(
        "failed"
      );
      expect(fx.mails).toHaveLength(2);
      await expect(retryFailedDelivery(fx.io, VERSION)).rejects.toThrow(
        "used its 3 retries"
      );
      expect(fx.launches).toHaveLength(1);
      expect(fx.launches[0]?.title).toBe(REPAIR_TITLE);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "never uploads again once Apple may hold a build, for another version, or without iPhone changes",
    async () => {
      using ws = testWorkspace();
      let isIosChanged = true;
      const { fx, health, seedAttempt } = await failedRelease(ws.path, {
        changedPlatforms: () =>
          Promise.resolve({ ios: isIosChanged, mac: false, windows: false }),
      });
      health.archives = true;
      await expect(retryFailedDelivery(fx.io, "v0.9.0")).rejects.toThrow(
        "no failed TestFlight delivery"
      );
      const reason = "exportArchive: No Accounts";
      for (const sign of [
        { buildNumber: "20261220.1810" },
        { appId: "app-1" },
        { groupId: "grp-pilots" },
        { buildId: "build-1" },
        { error: LOST_RECEIPT_ERROR },
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one receipt file
        await seedAttempt(sign);
        // oxlint-disable-next-line no-await-in-loop -- one receipt file
        await expect(retryFailedDelivery(fx.io, VERSION)).rejects.toThrow(
          "may be at Apple"
        );
        // oxlint-disable-next-line no-await-in-loop -- one receipt file
        await seedAttempt({
          appId: undefined,
          buildId: undefined,
          buildNumber: undefined,
          error: reason,
          groupId: undefined,
        });
      }
      await seedAttempt({ status: "uncertain" });
      await expect(retryFailedDelivery(fx.io, VERSION)).rejects.toThrow(
        "no failed TestFlight delivery"
      );
      await seedAttempt({ status: "failed" });

      isIosChanged = false;
      expect((await retryFailedDelivery(fx.io, VERSION)).outcome).toBe(
        "skipped"
      );
      expect(fx.publishCalls).toHaveLength(0);
    },
    TEST_TIMEOUT_MS
  );
});
