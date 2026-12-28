import { maskCredentials } from "../gates/scrub-check";
import type {
  AscBuildRecord,
  ConfirmedDelivery,
  DeliveryAttempt,
  TestFlightState,
} from "./testflight-state";
import {
  appendConfirmedDelivery,
  finishPilotsDelivery,
  MAX_DELIVERY_RETRIES,
  PILOTS_GROUP_NAME,
  upsertManualAttempt,
  writeTestFlightState,
} from "./testflight-state";
import type { DeliveryIo, RunDeliveryResult } from "./testflight-verify";
import { SHORT_SHA, stateDirOf } from "./testflight-verify";

/** Why a receipt that lost its identifiers failed: its upload may be at Apple, so it is never retried. */
export const LOST_RECEIPT_ERROR =
  "Uncertain TestFlight receipt is missing pinned app, group or build number";

/** The repair agent reads a failed retry itself: the owner hears again only once an upload began or the retries are spent. */
const isAgentRetrying = (attempt: DeliveryAttempt): boolean =>
  attempt.buildNumber === undefined &&
  attempt.repair !== undefined &&
  attempt.repair.retries > 0 &&
  attempt.repair.retries < MAX_DELIVERY_RETRIES;

export const alertFailureOnce = (
  io: Pick<DeliveryIo, "mail" | "now">,
  attempt: DeliveryAttempt,
  subject: string,
  body: string
): DeliveryAttempt => {
  if (attempt.alertedAt !== undefined) {
    return attempt;
  }
  const sent = io.mail(subject, maskCredentials(body));
  return sent ? { ...attempt, alertedAt: io.now().toISOString() } : attempt;
};

export const recordFailedAttempt = async (
  io: Pick<DeliveryIo, "common" | "mail" | "now">,
  state: TestFlightState,
  attempt: DeliveryAttempt,
  reason: string
): Promise<{ error: string; state: TestFlightState }> => {
  const maskedError = maskCredentials(reason);
  const failedAttempt = alertFailureOnce(
    io,
    {
      ...attempt,
      alertedAt:
        attempt.status === "failed" || isAgentRetrying(attempt)
          ? attempt.alertedAt
          : undefined,
      error: maskedError,
      status: "failed",
      updatedAt: io.now().toISOString(),
    },
    `Life ${attempt.version} TestFlight delivery failed`,
    [
      `Automatic TestFlight (${PILOTS_GROUP_NAME}) delivery for ${attempt.version} (${attempt.commit.slice(0, SHORT_SHA)}) did not complete.`,
      attempt.buildNumber === undefined
        ? "No build was uploaded to App Store Connect."
        : `Pinned build number: ${attempt.buildNumber}${attempt.buildId === undefined ? "" : ` (ASC build ${attempt.buildId})`}. No blind retry was attempted.`,
      `Reason: ${maskedError}`,
      "The confirmed Pilots baseline was preserved.",
    ].join("\n")
  );
  const nextState: TestFlightState = { ...state, attempt: failedAttempt };
  await writeTestFlightState(stateDirOf(io.common), nextState);
  return { error: maskedError, state: nextState };
};

export const adoptManualConfirmation = async (
  stateDir: string,
  state: TestFlightState,
  manualMatch: ConfirmedDelivery,
  version: string,
  adoptedAt: string
): Promise<ConfirmedDelivery> => {
  // The external hop's 24 hours start at adoption, however old the manual upload is.
  const adopted: ConfirmedDelivery = { ...manualMatch, adoptedAt, version };
  await writeTestFlightState(stateDir, {
    ...state,
    attempt: undefined,
    confirmed: appendConfirmedDelivery(state.confirmed, adopted),
    lastConfirmed: adopted,
  });
  return adopted;
};

export const findUntrackedManualAscBuild = (
  ascBuilds: AscBuildRecord[],
  knownBuildNumbers: ReadonlySet<string>,
  tagCreatedAt: string
): AscBuildRecord | undefined => {
  const tagMs = Date.parse(tagCreatedAt);
  return ascBuilds.find((build) => {
    if (
      build.expired ||
      build.processingState === "FAILED" ||
      build.processingState === "INVALID" ||
      knownBuildNumbers.has(build.version) ||
      build.uploadedDate === undefined
    ) {
      return false;
    }
    const uploadedMs = Date.parse(build.uploadedDate);
    return !Number.isNaN(uploadedMs) && uploadedMs >= tagMs;
  });
};

export const reconcileActiveAttempt = async (
  io: DeliveryIo,
  state: TestFlightState,
  attempt: DeliveryAttempt
): Promise<RunDeliveryResult> => {
  const stateDir = stateDirOf(io.common);
  const nowIso = io.now().toISOString();
  if (
    attempt.appId === undefined ||
    attempt.groupId === undefined ||
    attempt.buildNumber === undefined
  ) {
    const failed = await recordFailedAttempt(
      io,
      state,
      attempt,
      LOST_RECEIPT_ERROR
    );
    return { error: failed.error, outcome: "failed", version: attempt.version };
  }

  let reconciled: Awaited<ReturnType<typeof finishPilotsDelivery>>;
  try {
    reconciled = await finishPilotsDelivery(io.runAsc, {
      appId: attempt.appId,
      buildNumber: attempt.buildNumber,
      groupId: attempt.groupId,
      notes: attempt.notes,
    });
  } catch (error: unknown) {
    const detail = maskCredentials(
      error instanceof Error ? error.message : String(error)
    );
    const uncertain = alertFailureOnce(
      io,
      { ...attempt, error: detail, status: "uncertain", updatedAt: nowIso },
      `Life ${attempt.version} TestFlight upload uncertain`,
      [
        `Could not reconcile pinned TestFlight build ${attempt.buildNumber} for ${attempt.version} against App Store Connect.`,
        `Error: ${detail}`,
        "No blind retry was attempted; the promoter will recheck ASC on the next step, and the confirmed Pilots baseline is preserved.",
      ].join("\n")
    );
    await writeTestFlightState(stateDir, { ...state, attempt: uncertain });
    return { detail, outcome: "uncertain", version: attempt.version };
  }

  if (reconciled.outcome === "confirmed") {
    const manual = state.manualAttempts.find(
      (entry) =>
        entry.buildNumber === attempt.buildNumber &&
        entry.commit === attempt.commit &&
        !entry.dirty
    );
    const confirmedEntry: ConfirmedDelivery = {
      appId: attempt.appId,
      buildId: reconciled.buildId,
      buildNumber: attempt.buildNumber,
      commit: attempt.commit,
      confirmedAt: nowIso,
      groupId: attempt.groupId,
      groupName: PILOTS_GROUP_NAME,
      source: manual === undefined ? "auto" : "manual",
      version: attempt.version,
    };
    await writeTestFlightState(stateDir, {
      ...state,
      attempt: undefined,
      confirmed: appendConfirmedDelivery(state.confirmed, confirmedEntry),
      lastConfirmed: confirmedEntry,
      manualAttempts:
        manual === undefined
          ? state.manualAttempts
          : upsertManualAttempt(state.manualAttempts, {
              ...manual,
              buildId: reconciled.buildId,
              status: "confirmed",
              updatedAt: nowIso,
            }),
    });
    return {
      buildId: reconciled.buildId,
      buildNumber: attempt.buildNumber,
      outcome: "confirmed",
      version: attempt.version,
    };
  }

  if (reconciled.outcome === "processing") {
    const detail = maskCredentials(reconciled.detail);
    const uncertain = alertFailureOnce(
      io,
      {
        ...attempt,
        buildId: reconciled.buildId ?? attempt.buildId,
        error: detail,
        status: "uncertain",
        updatedAt: nowIso,
      },
      `Life ${attempt.version} TestFlight upload still processing`,
      [
        `Pinned build ${attempt.buildNumber} for ${attempt.version} is still processing on App Store Connect (${detail}).`,
        "No duplicate upload was attempted; the promoter will keep checking ASC until it confirms in Pilots or fails.",
      ].join("\n")
    );
    await writeTestFlightState(stateDir, { ...state, attempt: uncertain });
    return { detail, outcome: "uncertain", version: attempt.version };
  }

  if (reconciled.outcome === "valid-not-in-group") {
    const failed = await recordFailedAttempt(
      io,
      state,
      { ...attempt, buildId: reconciled.buildId },
      `ASC build ${attempt.buildNumber} (${reconciled.buildId}) is VALID but not in ${PILOTS_GROUP_NAME}; inspect in App Store Connect (no duplicate upload attempted)`
    );
    return { error: failed.error, outcome: "failed", version: attempt.version };
  }

  const failed = await recordFailedAttempt(
    io,
    state,
    {
      ...attempt,
      buildId:
        ("buildId" in reconciled ? reconciled.buildId : undefined) ??
        attempt.buildId,
    },
    reconciled.detail
  );
  return { error: failed.error, outcome: "failed", version: attempt.version };
};
