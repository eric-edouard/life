// A public release's iPhone build, once confirmed in Pilots, goes to the app's one external TestFlight group (pilots
// join it by public link) and to Beta App Review: the iPhone side of publishing the desktops to every user.
// Each pass re-verifies the release, reads Apple, then does only the missing step (link, then submit). Done is
// Apple's own state, never a CLI exit. Manual builds never reach here: only a confirmed entry tied to a release
// version does.
import { HOUR } from "@life/server/src/core/clock";

import { maskCredentials } from "../gates/scrub-check";
import { readExternalBuildState, readExternalGroupId } from "./pilot-feed";
import type {
  AscRunner,
  ConfirmedDelivery,
  ExternalDelivery,
} from "./testflight-state";
import { isBuildInGroup, RELEASE_TIMEOUT } from "./testflight-state";

const EXTERNAL_WINDOW = 24 * HOUR;
const SUBMITTABLE = "READY_FOR_BETA_SUBMISSION";
// Apple holds the build for external testers: in review, approved or live.
const SUBMITTED_STATES = new Set([
  "BETA_APPROVED",
  "IN_BETA_REVIEW",
  "IN_BETA_TESTING",
  "WAITING_FOR_BETA_REVIEW",
]);

interface ExternalIo {
  now: () => Date;
  runAsc: AscRunner;
  /** Throws unless the entry's release is still the newest published, verified public release. */
  verifyRelease: (entry: ReleaseDelivery) => void;
}

type ReleaseDelivery = ConfirmedDelivery & { version: string };

/** When a release build stops being owed its external hop: 24 hours after its Pilots confirmation or adoption. */
const externalWindowEndOf = (entry: ConfirmedDelivery): number =>
  Date.parse(entry.adoptedAt ?? entry.confirmedAt) + EXTERNAL_WINDOW;

/** A release build still owes its external hop. A local read: the promoter's five-minute tick asks it. */
const owesExternalDelivery = (
  entry: ConfirmedDelivery | undefined,
  now: Date
): entry is ReleaseDelivery =>
  entry?.version !== undefined &&
  entry.external?.submittedAt === undefined &&
  now.getTime() < externalWindowEndOf(entry);

/** One pass of the external hop. Returns the new receipt; never throws. */
const deliverExternally = async (
  io: ExternalIo,
  entry: ReleaseDelivery
): Promise<ExternalDelivery> => {
  const updatedAt = io.now().toISOString();
  const groupId = entry.external?.groupId;
  try {
    io.verifyRelease(entry);
    const group = await readExternalGroupId(entry.appId, io.runAsc);
    if (!(await isBuildInGroup(io.runAsc, group, entry.buildId))) {
      await io.runAsc(
        ["builds", "add-groups", "--build-id", entry.buildId, "--group", group],
        RELEASE_TIMEOUT
      );
    }
    let state = await readExternalBuildState(entry.buildId, io.runAsc);
    if (state === SUBMITTABLE) {
      await io.runAsc(
        [
          "testflight",
          "review",
          "submit",
          "--build-id",
          entry.buildId,
          "--confirm",
        ],
        RELEASE_TIMEOUT
      );
      state = await readExternalBuildState(entry.buildId, io.runAsc);
    }
    const linked = await isBuildInGroup(io.runAsc, group, entry.buildId);
    if (linked && SUBMITTED_STATES.has(state)) {
      return { groupId: group, state, submittedAt: updatedAt, updatedAt };
    }
    return {
      ...entry.external,
      error: `Build ${entry.buildNumber} is ${linked ? "in" : "not in"} the external group, Apple state ${state}`,
      groupId: group,
      state,
      updatedAt,
    };
  } catch (error: unknown) {
    return {
      ...entry.external,
      error:
        maskCredentials(
          error instanceof Error ? error.message : String(error)
        ) || "unknown error",
      groupId,
      updatedAt,
    };
  }
};

export type { ExternalIo, ReleaseDelivery };
export { deliverExternally, externalWindowEndOf, owesExternalDelivery };
