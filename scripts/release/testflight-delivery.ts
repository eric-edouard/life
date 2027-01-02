// Automated signing-Mac TestFlight delivery for new public minor releases:
//   bun scripts/release/testflight-delivery.ts run | retry <version> | needs-worker | status
// Enqueues internal Pilots delivery once the tag's release run is approved (its prepare job succeeded) or the release is
// published; the external hop (`testflight-external.ts`) waits for publication. Delivers only when iOS inputs changed since the last confirmed Pilots delivery
// (bootstrapping from the previous audited public tag), signs from an isolated detached worktree pinned to the
// verified release tag commit on the trusted release lane, writes a durable attempted receipt before upload,
// reconciles uncertain uploads against ASC, detects duplicate manual deliveries, and alerts on failure while
// preserving the baseline.
import { clock, MIN } from "@life/server/src/core/clock";

import { maskCredentials } from "../gates/scrub-check";
import { parseScriptArgs } from "../shared/script-cli";
import { LaunchCheckUnavailable } from "./phone-launch-check";
import { releaseVersionOf } from "./release-version";
import {
  realDeliveryIo,
  runExternalDelivery,
} from "./testflight-delivery-external";
import { owesExternalDelivery } from "./testflight-external";
import {
  adoptManualConfirmation,
  alertFailureOnce,
  findUntrackedManualAscBuild,
  reconcileActiveAttempt,
  recordFailedAttempt,
} from "./testflight-reconcile";
import {
  needsRepairAgent,
  retryableAttemptOf,
  startRepairAgent,
} from "./testflight-repair";
import type { DeliveryAttempt, TestFlightState } from "./testflight-state";
import {
  claimTestFlight,
  knownBuildNumbersOf,
  listAscBuilds,
  PILOTS_GROUP_NAME,
  pickPinnedBuildNumber,
  readIosProjectConfig,
  readTestFlightState,
  resolvePilotsTarget,
  writeTestFlightState,
} from "./testflight-state";
import type {
  DeliveryIo,
  EnqueueResult,
  RunDeliveryResult,
  VerifiedReleaseTag,
} from "./testflight-verify";
import {
  resolveBaselineCommit,
  SHORT_SHA,
  stateDirOf,
  verifyReleaseTag,
} from "./testflight-verify";

const JSON_INDENT = 2;
/** Minimum wait between TestFlight retries when the 1 MB launch check cannot run (matches release-main's 15 min). */
const LAUNCH_WAIT_MS: number = 15 * MIN;

const existingEnqueueDecision = async (
  io: DeliveryIo,
  state: TestFlightState,
  input: { commit: string; version: string }
): Promise<EnqueueResult | undefined> => {
  if (
    state.lastConfirmed?.commit === input.commit ||
    state.lastConfirmed?.version === input.version
  ) {
    return {
      buildNumber: state.lastConfirmed.buildNumber,
      outcome: "already-confirmed",
      version: input.version,
    };
  }
  if (
    state.lastSkipped?.version === input.version &&
    state.lastSkipped.commit === input.commit
  ) {
    return { outcome: "skipped", version: input.version };
  }
  if (
    state.attempt?.version === input.version &&
    state.attempt.commit === input.commit
  ) {
    return {
      outcome: "already-tracked",
      status: state.attempt.status,
      version: input.version,
    };
  }
  if (state.attempt !== undefined && state.attempt.status !== "failed") {
    const alerted = alertFailureOnce(
      io,
      state.attempt,
      `Life ${input.version} TestFlight waiting on unsettled ${state.attempt.version}`,
      `Cannot enqueue TestFlight for ${input.version} while ${state.attempt.version} (build ${state.attempt.buildNumber ?? "unknown"}) is still ${state.attempt.status}. Reconcile ASC before proceeding.`
    );
    await writeTestFlightState(stateDirOf(io.common), {
      ...state,
      attempt: alerted,
    });
    return {
      blockedBy: state.attempt.version,
      outcome: "blocked-by-unsettled",
      version: input.version,
    };
  }
  return undefined;
};

/**
 * Called by the promoter while a newly cut public minor release tag waits: once its release run's prepare job
 * succeeded (the owner approved it) or it is published. Before then it records nothing ("not-ready").
 * Verifies the immutable tag, checks iOS changes against the last confirmed Pilots delivery
 * (bootstrapping from the previous audited public tag), and enqueues delivery without uploading inline.
 * A retry passes the failed attempt it `replaces`: whatever this decides, one write ends it, so a crash before leaves that
 * attempt and its retry count survives every outcome that keeps an attempt.
 */
const enqueuePilotsDelivery = async (
  io: DeliveryIo,
  input: {
    commit: string;
    isPrepareSucceeded: boolean;
    previous: string | undefined;
    published: string[];
    version: string;
  },
  replaces?: DeliveryAttempt
): Promise<EnqueueResult> => {
  if (io.platform !== "darwin") {
    return { outcome: "unsupported-platform", version: input.version };
  }
  if (!input.isPrepareSucceeded && !input.published.includes(input.version)) {
    return { outcome: "not-ready", version: input.version };
  }
  const stateDir = stateDirOf(io.common);
  const state = await readTestFlightState(stateDir);
  const existing = await existingEnqueueDecision(
    io,
    replaces === undefined ? state : { ...state, attempt: undefined },
    input
  );
  if (existing !== undefined) {
    return existing;
  }

  const nowIso = io.now().toISOString();
  const baseAttempt: DeliveryAttempt = {
    alertedAt: replaces?.alertedAt,
    commit: input.commit,
    enqueuedAt: nowIso,
    previous: input.previous,
    repair: replaces?.repair && {
      ...replaces.repair,
      retries: replaces.repair.retries + 1,
    },
    status: "queued",
    updatedAt: nowIso,
    version: input.version,
  };

  let verified: VerifiedReleaseTag;
  try {
    verified = verifyReleaseTag(io, {
      expectedCommit: input.commit,
      isPublicationRequired: false,
      published: input.published,
      version: input.version,
    });
  } catch (error: unknown) {
    const failed = await recordFailedAttempt(
      io,
      state,
      baseAttempt,
      error instanceof Error ? error.message : String(error)
    );
    return { error: failed.error, outcome: "failed", version: input.version };
  }

  const manualConfirmed = state.confirmed.find(
    (entry) => entry.commit === verified.commit
  );
  if (manualConfirmed !== undefined) {
    const adopted = await adoptManualConfirmation(
      stateDir,
      state,
      manualConfirmed,
      verified.version,
      io.now().toISOString()
    );
    return {
      buildNumber: adopted.buildNumber,
      outcome: "already-confirmed",
      version: verified.version,
    };
  }

  let baselineCommit: string | undefined;
  let bootstrapBaseline = state.bootstrapBaseline;
  let iosChanged = true;
  try {
    const resolved = resolveBaselineCommit(io.cwd, state, verified);
    baselineCommit = resolved.baselineCommit;
    bootstrapBaseline = resolved.bootstrapBaseline;
    if (baselineCommit !== undefined) {
      iosChanged =
        baselineCommit === verified.commit
          ? false
          : (await io.changedPlatforms(baselineCommit, verified.commit)).ios;
    }
  } catch (error: unknown) {
    const failed = await recordFailedAttempt(
      io,
      { ...state, bootstrapBaseline },
      { ...baseAttempt, previous: verified.previous },
      error instanceof Error ? error.message : String(error)
    );
    return {
      error: failed.error,
      outcome: "failed",
      version: verified.version,
    };
  }

  if (!iosChanged) {
    await writeTestFlightState(stateDir, {
      ...state,
      attempt: undefined,
      bootstrapBaseline,
      lastSkipped: {
        baselineCommit: baselineCommit ?? verified.commit,
        checkedAt: nowIso,
        commit: verified.commit,
        version: verified.version,
      },
    });
    return { outcome: "skipped", version: verified.version };
  }

  await writeTestFlightState(stateDir, {
    ...state,
    attempt: { ...baseAttempt, previous: verified.previous, status: "queued" },
    bootstrapBaseline,
  });
  return { outcome: "queued", version: verified.version };
};

const deliverQueuedAttempt = async (
  io: DeliveryIo,
  initialState: TestFlightState,
  initialAttempt: DeliveryAttempt
): Promise<RunDeliveryResult> => {
  const stateDir = stateDirOf(io.common);
  if (io.platform !== "darwin") {
    const failed = await recordFailedAttempt(
      io,
      initialState,
      initialAttempt,
      `TestFlight signing requires macOS (current platform: ${io.platform})`
    );
    return {
      error: failed.error,
      outcome: "failed",
      version: initialAttempt.version,
    };
  }

  await io.enterReleaseLane();

  const state = await readTestFlightState(stateDir);
  const attempt = state.attempt;
  if (attempt === undefined) {
    return { outcome: "idle" };
  }
  if (attempt.status === "uploading" || attempt.status === "uncertain") {
    return await reconcileActiveAttempt(io, state, attempt);
  }
  if (attempt.status !== "queued") {
    return {
      error: attempt.error ?? "Delivery already failed",
      outcome: "failed",
      version: attempt.version,
    };
  }
  if (
    attempt.error !== undefined &&
    io.now().getTime() - Date.parse(attempt.updatedAt) < LAUNCH_WAIT_MS
  ) {
    return {
      detail: attempt.error,
      outcome: "queued",
      version: attempt.version,
    };
  }

  const manualMatch = state.confirmed.find(
    (entry) => entry.commit === attempt.commit
  );
  if (manualMatch !== undefined) {
    try {
      verifyReleaseTag(io, {
        expectedCommit: attempt.commit,
        isPublicationRequired: false,
        published: io.readPublished(),
        version: attempt.version,
      });
    } catch (error: unknown) {
      const failed = await recordFailedAttempt(
        io,
        state,
        attempt,
        error instanceof Error ? error.message : String(error)
      );
      return {
        error: failed.error,
        outcome: "failed",
        version: attempt.version,
      };
    }
    const adopted = await adoptManualConfirmation(
      stateDir,
      state,
      manualMatch,
      attempt.version,
      io.now().toISOString()
    );
    return {
      buildNumber: adopted.buildNumber,
      outcome: "already-confirmed",
      version: attempt.version,
    };
  }

  // A manual command may have exited after sending the IPA. Resolve that
  // exact build before considering another upload from the same commit.
  const interrupted = state.manualAttempts.find(
    (entry) =>
      entry.commit === attempt.commit &&
      !entry.dirty &&
      (entry.status === "uncertain" || entry.status === "uploading")
  );
  if (interrupted !== undefined) {
    return await reconcileActiveAttempt(io, state, {
      ...attempt,
      appId: interrupted.appId,
      groupId: interrupted.groupId,
      notes: interrupted.notes,
      buildNumber: interrupted.buildNumber,
      status: "uncertain",
    });
  }

  let currentState = state;
  const uploaded: { attempt?: DeliveryAttempt } = {};
  try {
    await io.withPinnedWorktree(attempt.commit, async (worktreeDir) => {
      const verified = verifyReleaseTag(io, {
        expectedCommit: attempt.commit,
        isPublicationRequired: false,
        published: io.readPublished(),
        version: attempt.version,
        worktreeDir,
      });
      const projectConfig = await readIosProjectConfig(worktreeDir);
      const target = await resolvePilotsTarget(
        io.runAsc,
        projectConfig.bundleId
      );
      const ascBuilds = await listAscBuilds(io.runAsc, target.appId);
      const knownNumbers = knownBuildNumbersOf(currentState);
      const untracked = findUntrackedManualAscBuild(
        ascBuilds,
        knownNumbers,
        verified.tagCreatedAt
      );
      if (untracked !== undefined) {
        throw new Error(
          `Detected untracked manual ASC build ${untracked.version} (${untracked.id}, state ${untracked.processingState || "UNKNOWN"}, uploaded ${untracked.uploadedDate ?? "unknown"}) after ${attempt.version} was tagged; refusing automatic duplicate upload`
        );
      }

      const usedNumbers = new Set(knownNumbers);
      for (const existing of ascBuilds) {
        usedNumbers.add(existing.version);
      }
      const buildNumber = pickPinnedBuildNumber(io.now(), usedNumbers);

      await io.archiveAndPublish({
        beforeUpload: async (): Promise<void> => {
          uploaded.attempt = {
            ...attempt,
            alertedAt: undefined,
            appId: target.appId,
            buildNumber,
            groupId: target.groupId,
            groupName: PILOTS_GROUP_NAME,
            notes: verified.notesBody,
            status: "uploading",
            updatedAt: io.now().toISOString(),
          };
          currentState = { ...currentState, attempt: uploaded.attempt };
          await writeTestFlightState(stateDir, currentState);
        },
        buildNumber,
        commit: verified.commit,
        developmentTeam: projectConfig.developmentTeam,
        marketingVersion: releaseVersionOf(verified.version).full,
        notes: verified.notesBody,
        runAsc: io.runAsc,
        scriptRoot: io.root,
        sourceDir: worktreeDir,
        target,
      });
    });
  } catch (error: unknown) {
    const msg = maskCredentials(
      error instanceof Error ? error.message : String(error)
    );
    if (uploaded.attempt !== undefined) {
      const uncertainAttempt: DeliveryAttempt = {
        ...uploaded.attempt,
        error: msg,
        status: "uncertain",
        updatedAt: io.now().toISOString(),
      };
      currentState = { ...currentState, attempt: uncertainAttempt };
      await writeTestFlightState(stateDir, currentState);
      return await reconcileActiveAttempt(io, currentState, uncertainAttempt);
    }
    if (error instanceof LaunchCheckUnavailable) {
      const waitingAttempt = alertFailureOnce(
        io,
        {
          ...attempt,
          error: msg,
          status: "queued",
          updatedAt: io.now().toISOString(),
        },
        `Life ${attempt.version} TestFlight is waiting for its launch check`,
        [
          `Automatic TestFlight (${PILOTS_GROUP_NAME}) delivery for ${attempt.version} (${attempt.commit.slice(0, SHORT_SHA)}) is waiting because the 1 MB launch check could not run.`,
          `Reason: ${msg}`,
          "Life will retry automatically after 15 minutes. No action is needed unless the reason stays the same.",
        ].join("\n")
      );
      await writeTestFlightState(stateDir, {
        ...currentState,
        attempt: waitingAttempt,
      });
      return { detail: msg, outcome: "queued", version: attempt.version };
    }
    const failed = await recordFailedAttempt(io, currentState, attempt, msg);
    return { error: failed.error, outcome: "failed", version: attempt.version };
  }

  if (uploaded.attempt === undefined) {
    const failed = await recordFailedAttempt(
      io,
      currentState,
      attempt,
      "TestFlight archive/publish finished without recording a pinned build receipt"
    );
    return { error: failed.error, outcome: "failed", version: attempt.version };
  }

  // Never infer success from upload exit code alone: confirm VALID + Pilots membership against ASC.
  return await reconcileActiveAttempt(io, currentState, uploaded.attempt);
};

/** Executes one worker pass: reconciles uncertain uploads, retries unsent failure alerts, or delivers a queued build. */
const runTestFlightDelivery = async (
  io: DeliveryIo
): Promise<RunDeliveryResult> => {
  const state = await readTestFlightState(stateDirOf(io.common));
  const attempt = state.attempt;
  if (attempt === undefined) {
    return { outcome: "idle" };
  }
  if (attempt.status === "failed") {
    if (attempt.alertedAt === undefined) {
      const retried = await recordFailedAttempt(
        io,
        state,
        attempt,
        attempt.error ?? "Previous TestFlight delivery failed"
      );
      return {
        error: retried.error,
        outcome: "failed",
        version: attempt.version,
      };
    }
    return {
      error: attempt.error ?? "Previous TestFlight delivery failed",
      outcome: "failed",
      version: attempt.version,
    };
  }
  if (attempt.status === "uploading" || attempt.status === "uncertain") {
    return await reconcileActiveAttempt(io, state, attempt);
  }
  return await deliverQueuedAttempt(io, state, attempt);
};

const needsTestFlightWorker = async (
  common: string,
  now: Date = clock()
): Promise<boolean> => {
  const state = await readTestFlightState(stateDirOf(common));
  const attempt = state.attempt;
  if (attempt === undefined) {
    return owesExternalDelivery(state.lastConfirmed, now);
  }
  return attempt.status === "failed"
    ? attempt.alertedAt === undefined || needsRepairAgent(attempt)
    : true;
};

/** The repair agent's retry of `version`'s failed delivery: enqueued from the start again, then delivered at once. */
const retryFailedDelivery = async (
  io: DeliveryIo,
  version: string
): Promise<EnqueueResult | RunDeliveryResult> => {
  const state = await readTestFlightState(stateDirOf(io.common));
  const attempt = retryableAttemptOf(state.attempt, version);
  const enqueued = await enqueuePilotsDelivery(
    io,
    {
      commit: attempt.commit,
      // The failed attempt exists only because its release was approved or published.
      isPrepareSucceeded: true,
      previous: attempt.previous,
      published: io.readPublished(),
      version,
    },
    { ...attempt, repair: attempt.repair ?? { launches: 0, retries: 0 } }
  );
  return enqueued.outcome === "queued"
    ? await runTestFlightDelivery(io)
    : enqueued;
};

if (import.meta.main) {
  const { positionals } = parseScriptArgs({
    allowPositionals: true,
    usage:
      "usage: bun scripts/release/testflight-delivery.ts run | retry <version> | needs-worker | status",
  });
  const [action = "run", version = ""] = positionals;
  const io = realDeliveryIo(".");
  if (action === "needs-worker") {
    process.exitCode = (await needsTestFlightWorker(io.common)) ? 0 : 1;
  } else if (action === "status") {
    const state = await readTestFlightState(stateDirOf(io.common));
    process.stdout.write(
      `${JSON.stringify(
        {
          testflight: {
            attempt: state.attempt ?? null,
            bootstrapBaseline: state.bootstrapBaseline ?? null,
            lastConfirmed: state.lastConfirmed ?? null,
            lastSkipped: state.lastSkipped ?? null,
          },
        },
        undefined,
        JSON_INDENT
      )}\n`
    );
  } else if (action === "run") {
    // The scheduler may re-exec this script. Claim the receipt only in its child.
    await io.enterReleaseLane();
    using claim = await claimTestFlight(stateDirOf(io.common));
    if (claim !== null) {
      const result = await runTestFlightDelivery(io);
      await runExternalDelivery(io, result);
      await startRepairAgent(io);
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
  } else if (action === "retry") {
    await io.enterReleaseLane();
    using claim = await claimTestFlight(stateDirOf(io.common));
    if (claim === null) {
      throw new Error("Another TestFlight delivery is active; retry later");
    }
    const result = await retryFailedDelivery(io, version);
    if (result.outcome === "confirmed") {
      await runExternalDelivery(io, result);
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = result.outcome === "failed" ? 1 : 0;
  } else {
    throw new Error(
      `Unknown action ${action}: expected run, retry, needs-worker or status`
    );
  }
}

export type {
  ChangedPlatformsResult,
  DeliveryIo,
  EnqueueResult,
  RunDeliveryResult,
  VerifiedReleaseTag,
} from "./testflight-verify";
export { verifyReleaseTag } from "./testflight-verify";
export {
  realDeliveryIo,
  runExternalDelivery,
} from "./testflight-delivery-external";
export {
  enqueuePilotsDelivery,
  needsTestFlightWorker,
  retryFailedDelivery,
  runTestFlightDelivery,
};
