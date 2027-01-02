// External TestFlight group delivery and real signing-Mac DeliveryIo wiring for `testflight-delivery.ts`.
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { clock, HOUR } from "@life/server/src/core/clock";
import { gitOut } from "@life/server/src/core/git";

import { inHeavyLane } from "../gates/heavy-lane";
import { execSyncResult } from "../shared/script-cli";
import { launchPrivateAgent } from "./private-agent";
import type { RemoteTagDetails } from "./release-notes";
import { readPublished, readRemoteTagDetailsIn } from "./release-notes";
import { changedPlatforms } from "./release-platforms";
import { archiveExportAndPublish } from "./testflight";
import {
  deliverExternally,
  externalWindowEndOf,
  owesExternalDelivery,
} from "./testflight-external";
import {
  appendConfirmedDelivery,
  defaultAscRunner,
  readTestFlightState,
  writeTestFlightState,
} from "./testflight-state";
import type { DeliveryIo, RunDeliveryResult } from "./testflight-verify";
import { stateDirOf, verifyReleaseTag } from "./testflight-verify";

const isPublishedIn = (
  io: Pick<DeliveryIo, "readPublished">,
  version: string
): boolean => {
  try {
    return io.readPublished().includes(version);
  } catch {
    return false;
  }
};

/**
 * Sends the latest release build on to the external group (`testflight-external.ts`) and mails once per outcome,
 * folding it into the "is on TestFlight" mail when Pilots confirmed in this same pass. Runs under the TestFlight claim.
 */
export const runExternalDelivery = async (
  io: DeliveryIo,
  delivered: RunDeliveryResult
): Promise<void> => {
  const stateDir = stateDirOf(io.common);
  const state = await readTestFlightState(stateDir);
  const entry = state.lastConfirmed;
  const confirmedNow = delivered.outcome === "confirmed";
  const update = "Open TestFlight on the iPhone, select Life and tap Update.";
  if (!owesExternalDelivery(entry, io.now())) {
    if (confirmedNow) {
      io.mail(
        `Life ${delivered.version} is on TestFlight`,
        `Build ${delivered.buildNumber} is valid and in Pilots. ${update}`
      );
    }
    return;
  }
  // Pilots get the build at the approved tag; the external group only once GitHub publishes it. Unpublished (or
  // unreadable) is no failure: the next pass looks again, within the same 24 hours. In its last hour, mail once.
  if (!isPublishedIn(io, entry.version)) {
    const windowEnd = externalWindowEndOf(entry);
    if (confirmedNow) {
      io.mail(
        `Life ${entry.version} is on TestFlight`,
        `Build ${entry.buildNumber} is valid and in Pilots. The pilots' external group follows once the release is published. ${update}`
      );
    } else if (
      entry.external?.alertedAt === undefined &&
      windowEnd - io.now().getTime() <= HOUR &&
      io.mail(
        `Life ${entry.version} is still unpublished`,
        `Build ${entry.buildNumber} is in Pilots, but the GitHub release is not published. Unless it is published by ${new Date(windowEnd).toISOString()}, the pilots' external group will not get this build on its own: add it in App Store Connect once the release is published.`
      )
    ) {
      const nowIso = io.now().toISOString();
      const updated = {
        ...entry,
        external: {
          ...entry.external,
          alertedAt: nowIso,
          error: "Release not yet published",
          updatedAt: nowIso,
        },
      };
      await writeTestFlightState(stateDir, {
        ...state,
        confirmed: appendConfirmedDelivery(state.confirmed, updated),
        lastConfirmed: updated,
      });
    }
    return;
  }
  const external = await deliverExternally(
    {
      now: io.now,
      runAsc: io.runAsc,
      verifyRelease: (release): void => {
        verifyReleaseTag(io, {
          expectedCommit: release.commit,
          isPublicationRequired: true,
          published: io.readPublished(),
          version: release.version,
        });
      },
    },
    entry
  );
  const sent = external.submittedAt !== undefined;
  const withPilots = sent
    ? `It is also with the pilots' external group: they get it once Apple's beta review passes (Apple: ${external.state}).`
    : `It is not yet with the pilots' external group (${external.error}). Life retries for 24 hours.`;
  let receipt = external;
  if (confirmedNow) {
    const mailed = io.mail(
      `Life ${entry.version} is on TestFlight`,
      `Build ${entry.buildNumber} is valid and in Pilots. ${withPilots} ${update}`
    );
    if (mailed && !sent) {
      receipt = { ...external, alertedAt: io.now().toISOString() };
    }
  } else if (sent) {
    io.mail(
      `Life ${entry.version} is with TestFlight pilots`,
      `Build ${entry.buildNumber}: ${withPilots}`
    );
  } else if (
    external.alertedAt === undefined &&
    io.mail(
      `Life ${entry.version} is not yet with TestFlight pilots`,
      `Build ${entry.buildNumber} is in Pilots. ${withPilots}`
    )
  ) {
    receipt = { ...external, alertedAt: io.now().toISOString() };
  }
  const updated = { ...entry, external: receipt };
  await writeTestFlightState(stateDir, {
    ...state,
    confirmed: appendConfirmedDelivery(state.confirmed, updated),
    lastConfirmed: updated,
  });
};

const withDetachedWorktree =
  (common: string, cwd: string) =>
  async <T>(
    commit: string,
    fn: (worktreeDir: string) => Promise<T>
  ): Promise<T> => {
    const dir = join(stateDirOf(common), "testflight-worktree");
    execSyncResult(["git", "worktree", "remove", "--force", dir], { cwd });
    await rm(dir, { force: true, recursive: true });
    gitOut(cwd, ["worktree", "add", "--quiet", "--detach", dir, commit]);
    try {
      return await fn(dir);
    } finally {
      execSyncResult(["git", "worktree", "remove", "--force", dir], { cwd });
      await rm(dir, { force: true, recursive: true });
    }
  };

export const realDeliveryIo = (cwd = "."): DeliveryIo => {
  const root = join(import.meta.dir, "../..");
  const common = gitOut(cwd, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  return {
    archiveAndPublish: archiveExportAndPublish,
    changedPlatforms: (base, head) =>
      Promise.resolve(changedPlatforms(base, head)),
    common,
    cwd,
    enterReleaseLane: (): Promise<void> =>
      inHeavyLane("release", undefined, { priority: true }),
    fetchTag: (version: string): void => {
      const res = execSyncResult(
        ["git", "fetch", "--quiet", "origin", "tag", version, "--no-tags"],
        { cwd }
      );
      if (res.code !== 0) {
        throw new Error(
          `Failed to fetch tag ${version} from origin: ${res.stderr.trim()}`
        );
      }
    },
    launchAgent: (brief: string, title: string): void => {
      launchPrivateAgent({ brief, cwd, role: "coordinate", title });
    },
    mail: (subject: string, text: string): boolean => {
      const statePromote =
        Bun.env.LIFE_PROMOTION_STATE !== undefined &&
        Bun.env.LIFE_PROMOTION_STATE !== ""
          ? join(Bun.env.LIFE_PROMOTION_STATE, "promote.sh")
          : undefined;
      const promoteScript =
        statePromote !== undefined && Bun.file(statePromote).size > 0
          ? statePromote
          : join(root, "tools/promote.sh");
      return (
        execSyncResult(["zsh", promoteScript, "mail", subject, text], {
          cwd,
        }).code === 0
      );
    },
    now: (): Date => clock(),
    platform: process.platform,
    readPublished: (): string[] => readPublished(cwd),
    readRemoteTagDetails: (version: string): RemoteTagDetails | undefined =>
      readRemoteTagDetailsIn(cwd, version),
    root,
    runAsc: defaultAscRunner,
    withPinnedWorktree: withDetachedWorktree(common, cwd),
  };
};
