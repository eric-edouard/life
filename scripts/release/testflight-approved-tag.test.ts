import { describe, expect, test as it } from "bun:test";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";
import {
  createSyntheticRepo,
  makeDeliveryFixture,
} from "./test-support/testflight-delivery-fixture";
import {
  enqueuePilotsDelivery,
  needsTestFlightWorker,
  runExternalDelivery,
  runTestFlightDelivery,
  verifyReleaseTag,
} from "./testflight-delivery";
import { readTestFlightState, RELEASE_DIR_NAME } from "./testflight-state";

const TEST_TIMEOUT_MS = 30_000;

/** v0.10.0 tagged on a promoted commit (or not), approved but not yet published. */
const approvedTag = async (
  dir: string,
  options: { isPromoted?: boolean; published?: string[] } = {}
) => {
  const repo = await createSyntheticRepo(dir);
  const commit = repo.commit("iOS feature");
  if (options.isPromoted !== false) {
    repo.git("tag", "v0.9.1");
  }
  repo.git("update-ref", "refs/remotes/origin/production", commit);
  repo.tagMinor({
    commit,
    previous: "v0.9.0",
    taggerDate: "2026-12-20T18:00:00Z",
    version: "v0.10.0",
  });
  const fx = makeDeliveryFixture(repo, {
    published: options.published ?? ["v0.9.0"],
  });
  const enqueue = (isPrepareSucceeded: boolean) =>
    enqueuePilotsDelivery(fx.io, {
      commit,
      isPrepareSucceeded,
      previous: "v0.9.0",
      published: fx.io.readPublished(),
      version: "v0.10.0",
    });
  return { commit, enqueue, fx, repo };
};

describe("internal Pilots at the approved tag", () => {
  it(
    "delivers to Pilots before publication, and sends the external hop only once published",
    async () => {
      using ws = testWorkspace();
      const { commit, enqueue, fx, repo } = await approvedTag(ws.path);

      expect(await enqueue(true)).toStrictEqual({
        outcome: "queued",
        version: "v0.10.0",
      });
      const delivered = await runTestFlightDelivery(fx.io);
      expect(delivered.outcome).toBe("confirmed");
      expect(fx.worktreeHeads).toStrictEqual([commit]);
      expect(fx.publishCalls[0]?.target.groupName).toBe("Pilots");

      // Unpublished: no external call, no failure recorded, one mail that names what follows.
      await runExternalDelivery(fx.io, delivered);
      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(
        fx.ascCalls.filter(
          (args) => args[1] === "add-groups" || args[1] === "review"
        )
      ).toStrictEqual([]);
      const stateDir = join(repo.common, RELEASE_DIR_NAME);
      expect(
        (await readTestFlightState(stateDir)).lastConfirmed?.external
      ).toBeUndefined();
      expect(fx.mails.map((m) => m.subject)).toStrictEqual([
        "Life v0.10.0 is on TestFlight",
      ]);
      expect(fx.mails[0]?.text).toContain("once the release is published");
      expect(await needsTestFlightWorker(repo.common, fx.io.now())).toBe(true);

      // A rerun of the same tag, approved or published, uploads nothing again.
      fx.published.push("v0.10.0");
      expect((await enqueue(true)).outcome).toBe("already-confirmed");
      expect((await enqueue(false)).outcome).toBe("already-confirmed");
      expect(fx.publishCalls).toHaveLength(1);

      // Published: the external hop goes.
      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(fx.ascState.externalBuilds).toHaveLength(1);
      expect(fx.mails.at(-1)?.subject).toBe(
        "Life v0.10.0 is with TestFlight pilots"
      );
    },
    TEST_TIMEOUT_MS
  );

  it(
    "mails once in the external window's last hour while the release stays unpublished",
    async () => {
      using ws = testWorkspace();
      const { enqueue, fx, repo } = await approvedTag(ws.path);
      await enqueue(true);
      const delivered = await runTestFlightDelivery(fx.io);
      await runExternalDelivery(fx.io, delivered);
      const confirmedAt = Date.parse(fx.io.now().toISOString());
      const hour = 60 * 60 * 1000;
      fx.setNow(new Date(confirmedAt + 22 * hour));
      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(fx.mails).toHaveLength(1);
      fx.setNow(new Date(confirmedAt + 23.5 * hour));
      await runExternalDelivery(fx.io, { outcome: "idle" });
      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(fx.mails.map((m) => m.subject)).toStrictEqual([
        "Life v0.10.0 is on TestFlight",
        "Life v0.10.0 is still unpublished",
      ]);
      expect(
        (await readTestFlightState(join(repo.common, RELEASE_DIR_NAME)))
          .lastConfirmed?.external?.alertedAt
      ).toBeDefined();
      expect(fx.ascState.externalBuilds).toStrictEqual([]);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "refuses an approved tag superseded by a newer published release",
    async () => {
      using ws = testWorkspace();
      const { enqueue, fx } = await approvedTag(ws.path, {
        published: ["v0.9.0", "v0.11.0"],
      });
      const result = await enqueue(true);
      expect(result.outcome).toBe("failed");
      expect(fx.publishCalls).toHaveLength(0);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "a newer release of the host alone leaves the phone's build due; one that ships mobile supersedes it",
    async () => {
      using ws = testWorkspace();
      const { enqueue, fx, repo } = await approvedTag(ws.path, {
        published: ["v0.9.0", "v0.10.0"],
      });
      const later = (version: string, ships: string) => {
        const commit = repo.commit(`Work for ${version}`);
        repo.git("update-ref", "refs/remotes/origin/production", commit);
        repo.tagMinor({
          commit,
          message: `Life ${version}\nCommit: ${commit}\nSince: v0.10.0\nVoice server contract: unchanged\n${ships}Independent privacy audit: safe\n\nNotes.\n`,
          version,
        });
        fx.published.push(version);
      };
      later("v0.11.0", "Ships: host\n");
      expect((await enqueue(true)).outcome).toBe("queued");
      const delivered = await runTestFlightDelivery(fx.io);
      expect(delivered.outcome).toBe("confirmed");
      later("v0.12.0", "Ships: mobile\n");
      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(fx.ascState.externalBuilds).toStrictEqual([]);
      const { lastConfirmed } = await readTestFlightState(
        join(repo.common, RELEASE_DIR_NAME)
      );
      expect(lastConfirmed?.external?.error).toContain("superseded");
    },
    TEST_TIMEOUT_MS
  );

  it(
    "takes a newer release's side from origin, never from a local tag, and refuses when origin is unreadable",
    async () => {
      using ws = testWorkspace();
      const { commit, fx, repo } = await approvedTag(ws.path, {
        published: ["v0.9.0", "v0.10.0", "v0.11.0"],
      });
      const newer = repo.commit("Newer work");
      repo.git("update-ref", "refs/remotes/origin/production", newer);
      const messageOf = (ships: string) =>
        `Life v0.11.0\nCommit: ${newer}\nSince: v0.10.0\nVoice server contract: unchanged\n${ships}Independent privacy audit: safe\n\nNotes.\n`;
      repo.tagMinor({
        commit: newer,
        message: messageOf("Ships: host\n"),
        version: "v0.11.0",
      });
      const verifyWith = (message: string | undefined) => () =>
        verifyReleaseTag(
          {
            ...fx.io,
            readRemoteTagDetails: (version) => {
              if (version !== "v0.11.0") {
                return fx.io.readRemoteTagDetails(version);
              }
              return message === undefined
                ? undefined
                : { isAnnotated: true, message, peeledCommit: newer };
            },
          },
          {
            expectedCommit: commit,
            isPublicationRequired: true,
            published: fx.io.readPublished(),
            version: "v0.10.0",
          }
        );
      expect(verifyWith(messageOf(""))).toThrow("superseded");
      expect(verifyWith(undefined)).toThrow("Could not read newer release tag");
      expect(verifyWith(messageOf("Ships: host\n"))().version).toBe("v0.10.0");
    },
    TEST_TIMEOUT_MS
  );

  it(
    "refuses an approved tag whose commit is not promoted",
    async () => {
      using ws = testWorkspace();
      const { enqueue } = await approvedTag(ws.path, { isPromoted: false });
      const result = await enqueue(true);
      expect(result.outcome).toBe("failed");
      expect(result.outcome === "failed" ? result.error : "").toContain(
        "not a promoted commit"
      );
    },
    TEST_TIMEOUT_MS
  );
});
