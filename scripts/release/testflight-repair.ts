// "TestFlight repair": the one agent a failed release delivery starts, and what decides whether it may retry.
// The agent repairs the cause on main, then runs `tools/promote.sh testflight-retry <version>` (testflight-delivery.ts);
// that command, never the agent, judges whether another upload is safe.
import { maskCredentials } from "../gates/scrub-check";
import { UnsureLaunch } from "./private-agent";
import { LOST_RECEIPT_ERROR } from "./testflight-reconcile";
import type { DeliveryAttempt } from "./testflight-state";
import {
  MAX_DELIVERY_RETRIES,
  readTestFlightState,
  writeTestFlightState,
} from "./testflight-state";
import type { DeliveryIo } from "./testflight-verify";
import { stateDirOf } from "./testflight-verify";

const REPAIR_TITLE = "TestFlight repair";
const MAX_LAUNCHES = 3;

const repairBriefOf = (failure: {
  commit: string;
  error: string;
  version: string;
}): string =>
  [
    `Life ${failure.version} (${failure.commit}) did not reach TestFlight. Find out why, fix the cause and get this release to the Pilots group.`,
    `Reason: ${maskCredentials(failure.error)}`,
    "Evidence on this Mac (private, never publish it): `tools/promote.sh status` prints the delivery's record under testflight; testflight.log in ~/.local/state/life-promotion has its runs. The code is scripts/release/testflight*.ts; how a delivery works is in docs/releasing.md.",
    "Fix a cause in Life's code on main: its own small PR, focused proof, a strict review by a separate reviewer (model-router --task review-strict), tools/merge-pr.sh. A cause on this Mac or at Apple that needs no code: repair it, if you can without the owner.",
    `Then retry from a clean checkout of origin/main with your fix: LIFE_PROMOTION_ROOT=<that checkout> tools/promote.sh testflight-retry ${failure.version}. It delivers at once and prints the result. It allows ${MAX_DELIVERY_RETRIES} retries and refuses when an upload may already be at Apple: then settle that build in App Store Connect's own answer, never with another upload.`,
    "Never upload any other way, edit testflight.json, print a key, change testers or groups, or weaken a check. A fault inside the released commit cannot be fixed under its tag: land the fix for the next release.",
    "End by telling the owner in one short mail (tools/promote.sh mail <subject> <text>): on TestFlight, or not and what he must do.",
  ].join("\n");

/** Apple may hold bytes from this attempt: only Apple's own answer settles it, never another upload. */
const mayHaveUploaded = (attempt: DeliveryAttempt): boolean =>
  attempt.appId !== undefined ||
  attempt.groupId !== undefined ||
  attempt.buildNumber !== undefined ||
  attempt.buildId !== undefined ||
  attempt.error === LOST_RECEIPT_ERROR;

/** The failed attempt `version`'s retry replaces, or why it may not. */
const retryableAttemptOf = (
  attempt: DeliveryAttempt | undefined,
  version: string
): DeliveryAttempt => {
  if (attempt?.version !== version || attempt.status !== "failed") {
    throw new Error(`${version} has no failed TestFlight delivery to retry`);
  }
  if (mayHaveUploaded(attempt)) {
    throw new Error(
      `An upload of ${version} may be at Apple: settle it in App Store Connect, never with another upload`
    );
  }
  if ((attempt.repair?.retries ?? 0) >= MAX_DELIVERY_RETRIES) {
    throw new Error(`${version} used its ${MAX_DELIVERY_RETRIES} retries`);
  }
  return attempt;
};

const needsRepairAgent = (attempt: DeliveryAttempt | undefined): boolean =>
  attempt?.status === "failed" &&
  attempt.repair?.startedAt === undefined &&
  (attempt.repair?.launches ?? 0) < MAX_LAUNCHES;

/** Starts the failed delivery's agent once. Saved before the launch, so neither a crash nor a launcher that never answered starts a second one. */
const startRepairAgent = async (
  io: Pick<DeliveryIo, "common" | "launchAgent" | "now">
): Promise<void> => {
  const stateDir = stateDirOf(io.common);
  const state = await readTestFlightState(stateDir);
  const { attempt } = state;
  if (attempt === undefined || !needsRepairAgent(attempt)) {
    return;
  }
  const repair = {
    launches: (attempt.repair?.launches ?? 0) + 1,
    retries: attempt.repair?.retries ?? 0,
  };
  await writeTestFlightState(stateDir, {
    ...state,
    attempt: {
      ...attempt,
      repair: { ...repair, startedAt: io.now().toISOString() },
    },
  });
  try {
    io.launchAgent(
      repairBriefOf({ ...attempt, error: attempt.error ?? "unknown" }),
      REPAIR_TITLE
    );
  } catch (error: unknown) {
    process.stderr.write(
      `${attempt.version} ${REPAIR_TITLE} did not start: ${maskCredentials(String(error))}\n`
    );
    if (!(error instanceof UnsureLaunch)) {
      await writeTestFlightState(stateDir, {
        ...state,
        attempt: { ...attempt, repair },
      });
    }
  }
};

export {
  MAX_LAUNCHES,
  needsRepairAgent,
  REPAIR_TITLE,
  repairBriefOf,
  retryableAttemptOf,
  startRepairAgent,
};
