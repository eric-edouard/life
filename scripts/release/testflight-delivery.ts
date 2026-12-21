// Automated signing-Mac TestFlight delivery for new public minor releases:
//   bun scripts/release/testflight-delivery.ts run | needs-worker | status
// Enqueues internal Pilots delivery once the tag's release run is approved (its prepare job succeeded) or the release is
// published; the external hop (`testflight-external.ts`) waits for publication. Delivers only when iOS inputs changed since the last confirmed Pilots delivery
// (bootstrapping from the previous audited public tag), signs from an isolated detached worktree pinned to the
// verified release tag commit on the trusted release lane, writes a durable attempted receipt before upload,
// reconciles uncertain uploads against ASC, detects duplicate manual deliveries, and alerts on failure while
// preserving the baseline.
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { clock, HOUR } from "@life/server/src/core/clock";
import { gitOut } from "@life/server/src/core/git";

import { inHeavyLane } from "../gates/heavy-lane";
import { maskCredentials } from "../gates/scrub-check";
import { execSyncResult, parseScriptArgs } from "../shared/script-cli";
import { releaseNotesBodyOf } from "./embed-release-notes";
import type { RemoteTagDetails } from "./release-notes";
import {
  readPublished,
  readRemoteTagDetailsIn,
  verifiedNotes,
} from "./release-notes";
import { changedPlatforms } from "./release-platforms";
import type { BuildAndPublishOptions } from "./testflight";
import { archiveExportAndPublish } from "./testflight";
import {
  deliverExternally,
  externalWindowEndOf,
  owesExternalDelivery,
} from "./testflight-external";
import type {
  AscBuildRecord,
  AscRunner,
  ConfirmedDelivery,
  DeliveryAttempt,
  TestFlightState,
} from "./testflight-state";
import {
  appendConfirmedDelivery,
  claimTestFlight,
  COMMIT_SHA_RE,
  defaultAscRunner,
  knownBuildNumbersOf,
  listAscBuilds,
  PILOTS_GROUP_NAME,
  pickPinnedBuildNumber,
  readIosProjectConfig,
  readTestFlightState,
  finishPilotsDelivery,
  RELEASE_DIR_NAME,
  resolvePilotsTarget,
  upsertManualAttempt,
  writeTestFlightState,
} from "./testflight-state";

const MINOR_TAG_RE = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.0$/u;
const PATCH_TAG_RE = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.[1-9]\d*$/u;
const BASELINE_TAG = "v0.9.0";
const VOICE_CONTRACT_PATH = "apps/voice-server/openapi.json";
const TESTFLIGHT_NOTES_MAX_CHARS = 4000;
const JSON_INDENT = 2;
const SHORT_SHA = 7;

type ChangedPlatformsResult = ReturnType<typeof changedPlatforms>;

interface DeliveryIo {
  archiveAndPublish: (options: BuildAndPublishOptions) => Promise<void>;
  changedPlatforms: (
    base: string,
    head: string
  ) => Promise<ChangedPlatformsResult>;
  common: string;
  cwd: string;
  enterReleaseLane: () => Promise<void>;
  fetchTag: (version: string) => void;
  mail: (subject: string, text: string) => boolean;
  now: () => Date;
  platform: NodeJS.Platform;
  readPublished: () => string[];
  readRemoteTagDetails: (version: string) => RemoteTagDetails | undefined;
  root: string;
  runAsc: AscRunner;
  withPinnedWorktree: <T>(
    commit: string,
    fn: (worktreeDir: string) => Promise<T>
  ) => Promise<T>;
}

interface VerifiedReleaseTag {
  commit: string;
  notesBody: string;
  previous: string | undefined;
  previousCommit: string | undefined;
  tagCreatedAt: string;
  version: string;
}

type EnqueueResult =
  | { buildNumber: string; outcome: "already-confirmed"; version: string }
  | {
      outcome: "already-tracked";
      status: DeliveryAttempt["status"];
      version: string;
    }
  | { blockedBy: string; outcome: "blocked-by-unsettled"; version: string }
  | { error: string; outcome: "failed"; version: string }
  | { outcome: "not-ready"; version: string }
  | { outcome: "queued"; version: string }
  | { outcome: "skipped"; version: string }
  | { outcome: "unsupported-platform"; version: string };

type RunDeliveryResult =
  | { buildNumber: string; outcome: "already-confirmed"; version: string }
  | {
      buildId: string;
      buildNumber: string;
      outcome: "confirmed";
      version: string;
    }
  | { error: string; outcome: "failed"; version: string }
  | { outcome: "idle" }
  | { detail: string; outcome: "uncertain"; version: string };

const compareVersionTags = (a: string, b: string): number =>
  Bun.semver.order(a.slice(1), b.slice(1));

const stateDirOf = (common: string): string => join(common, RELEASE_DIR_NAME);

const boundTestFlightNotes = (body: string): string => {
  if (body.length <= TESTFLIGHT_NOTES_MAX_CHARS) {
    return body;
  }
  const clipped = body.slice(0, TESTFLIGHT_NOTES_MAX_CHARS);
  const lastBreak = clipped.lastIndexOf("\n");
  return (lastBreak > 0 ? clipped.slice(0, lastBreak) : clipped).trimEnd();
};

const isPromotedCommitIn = (cwd: string, commit: string): boolean =>
  gitOut(cwd, ["tag", "--points-at", commit, "--list", "v*"])
    .split("\n")
    .filter(Boolean)
    .some((tag) => tag === BASELINE_TAG || PATCH_TAG_RE.test(tag));

const ensureLocalTag = (
  io: Pick<DeliveryIo, "fetchTag">,
  gitDir: string,
  version: string
): void => {
  const check = execSyncResult(
    ["git", "rev-parse", "--verify", "--quiet", `refs/tags/${version}`],
    { cwd: gitDir }
  );
  if (check.code !== 0) {
    io.fetchTag(version);
  }
};

const assertAncestorIn = (
  cwd: string,
  ancestor: string,
  descendant: string,
  errorMessage: string
): void => {
  const check = execSyncResult(
    ["git", "merge-base", "--is-ancestor", ancestor, descendant],
    { cwd }
  );
  if (check.code !== 0) {
    throw new Error(errorMessage);
  }
};

const assertRemoteReleaseTag = (
  io: Pick<DeliveryIo, "readRemoteTagDetails">,
  args: {
    expectedCommit: string;
    isPublicationRequired: boolean;
    published: string[];
    version: string;
  }
): RemoteTagDetails => {
  const { expectedCommit, isPublicationRequired, published, version } = args;
  if (!MINOR_TAG_RE.test(version)) {
    throw new Error(
      `Expected a public minor release tag vX.Y.0, got ${version}`
    );
  }
  if (!COMMIT_SHA_RE.test(expectedCommit)) {
    throw new Error(`Expected a 40-hex commit SHA for ${version}`);
  }
  if (isPublicationRequired && !published.includes(version)) {
    throw new Error(
      `Release ${version} is not a published public GitHub release`
    );
  }
  if (published.some((tag) => compareVersionTags(tag, version) > 0)) {
    throw new Error(
      `Release ${version} is superseded by a newer published release`
    );
  }
  const remote = io.readRemoteTagDetails(version);
  if (remote === undefined || !remote.isAnnotated) {
    throw new Error(
      `Release tag ${version} on origin is missing or not annotated`
    );
  }
  if (remote.peeledCommit !== expectedCommit) {
    throw new Error(
      `Release tag ${version} on origin points to ${remote.peeledCommit}, expected ${expectedCommit}`
    );
  }
  return remote;
};

const assertExpectedTagMessage = (
  gitDir: string,
  version: string,
  commit: string,
  previous: string | undefined,
  localMessage: string
): void => {
  const range =
    previous === undefined ? commit : `refs/tags/${previous}..${commit}`;
  const hasContractChange = Boolean(
    gitOut(gitDir, [
      "log",
      "-1",
      "--format=%H",
      range,
      "--",
      VOICE_CONTRACT_PATH,
    ])
  );
  const expectedPrefix = [
    `Life ${version}`,
    `Commit: ${commit}`,
    `Since: ${previous ?? "initial commit"}`,
    `Voice server contract: ${hasContractChange ? "changed" : "unchanged"}`,
    "Independent privacy audit: safe",
    "",
  ].join("\n");
  if (
    !(
      localMessage.startsWith(`${expectedPrefix}\n`) &&
      localMessage.slice(expectedPrefix.length + 1).trim() !== ""
    )
  ) {
    throw new Error(
      `Tag ${version} is missing verified release header, change range, contract status, safe audit or notes body`
    );
  }
};

/**
 * Verifies that `version` is an immutable minor release tag on `origin` and locally, not superseded by a newer
 * published release, pointing to exact promoted production commit `expectedCommit`, with safe audit and approved
 * notes. The external hop also requires its publication (`isPublicationRequired`); internal Pilots delivery does not,
 * since its trigger already required an approved run or publication. The previous tag is the newest published one
 * before it. When `worktreeDir` is supplied, also verifies clean detached HEAD equality and runs `verifiedNotes()`
 * directly against the pinned checkout.
 */
const verifyReleaseTag = (
  io: Pick<DeliveryIo, "cwd" | "fetchTag" | "readRemoteTagDetails">,
  args: {
    expectedCommit: string;
    isPublicationRequired: boolean;
    published: string[];
    version: string;
    worktreeDir?: string;
  }
): VerifiedReleaseTag => {
  const { expectedCommit, published, version, worktreeDir } = args;
  const remote = assertRemoteReleaseTag(io, args);
  const gitDir = worktreeDir ?? io.cwd;
  ensureLocalTag(io, gitDir, version);

  if (gitOut(gitDir, ["rev-parse", "--is-shallow-repository"]) !== "false") {
    throw new Error("TestFlight verification requires full git history");
  }
  const ref = `refs/tags/${version}`;
  if (
    gitOut(gitDir, ["cat-file", "-t", ref]) !== "tag" ||
    gitOut(gitDir, ["rev-parse", `${ref}^{commit}`]) !== expectedCommit
  ) {
    throw new Error(
      `Local tag ${version} is not an annotated tag pointing to ${expectedCommit}`
    );
  }
  assertAncestorIn(
    gitDir,
    expectedCommit,
    "refs/remotes/origin/production",
    `Commit ${expectedCommit.slice(0, SHORT_SHA)} for ${version} is not in origin/production history`
  );
  if (!isPromotedCommitIn(gitDir, expectedCommit)) {
    throw new Error(
      `Commit ${expectedCommit.slice(0, SHORT_SHA)} for ${version} is not a promoted commit`
    );
  }

  const localMessage = gitOut(gitDir, [
    "tag",
    "--list",
    "--format",
    "%(contents)",
    version,
  ]);
  if (localMessage.trim() !== remote.message.trim()) {
    throw new Error(
      `Local tag ${version} message does not match origin's immutable tag message`
    );
  }

  const publishedBefore = published
    .filter((tag) => compareVersionTags(tag, version) < 0)
    .toSorted(compareVersionTags);
  const previous = publishedBefore.at(-1);
  let previousCommit: string | undefined;
  if (previous !== undefined) {
    ensureLocalTag(io, gitDir, previous);
    previousCommit = gitOut(gitDir, [
      "rev-parse",
      `refs/tags/${previous}^{commit}`,
    ]);
    assertAncestorIn(
      gitDir,
      previousCommit,
      expectedCommit,
      `Previous published tag ${previous} (${previousCommit.slice(0, SHORT_SHA)}) is not an ancestor of ${version}`
    );
  }

  if (worktreeDir !== undefined) {
    if (
      gitOut(worktreeDir, ["rev-parse", "HEAD"]) !== expectedCommit ||
      gitOut(worktreeDir, ["status", "--porcelain"]) !== ""
    ) {
      throw new Error(
        `Pinned TestFlight worktree must be clean at exact release commit ${expectedCommit}`
      );
    }
    verifiedNotes(worktreeDir, version, expectedCommit, publishedBefore);
  } else {
    assertExpectedTagMessage(
      gitDir,
      version,
      expectedCommit,
      previous,
      localMessage
    );
  }

  const notesBody = boundTestFlightNotes(
    releaseNotesBodyOf(localMessage, version.slice(1))
  );
  const tagCreatedAt = gitOut(gitDir, [
    "for-each-ref",
    "--format=%(taggerdate:iso-strict)",
    ref,
  ]);
  if (tagCreatedAt === "" || Number.isNaN(Date.parse(tagCreatedAt))) {
    throw new Error(`Tag ${version} is missing a valid tagger timestamp`);
  }
  return {
    commit: expectedCommit,
    notesBody,
    previous,
    previousCommit,
    tagCreatedAt,
    version,
  };
};

const alertFailureOnce = (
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

const recordFailedAttempt = async (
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
      alertedAt: attempt.status === "failed" ? attempt.alertedAt : undefined,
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

const adoptManualConfirmation = async (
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

const resolveBaselineCommit = (
  cwd: string,
  state: TestFlightState,
  verified: VerifiedReleaseTag
): {
  baselineCommit: string | undefined;
  bootstrapBaseline: TestFlightState["bootstrapBaseline"];
} => {
  if (state.lastConfirmed !== undefined) {
    assertAncestorIn(
      cwd,
      state.lastConfirmed.commit,
      verified.commit,
      `Last confirmed Pilots commit ${state.lastConfirmed.commit.slice(0, SHORT_SHA)} is not an ancestor of ${verified.version}`
    );
    return {
      baselineCommit: state.lastConfirmed.commit,
      bootstrapBaseline: state.bootstrapBaseline,
    };
  }
  if (state.bootstrapBaseline !== undefined) {
    assertAncestorIn(
      cwd,
      state.bootstrapBaseline.commit,
      verified.commit,
      `Bootstrap Pilots baseline ${state.bootstrapBaseline.version} is not an ancestor of ${verified.version}`
    );
    return {
      baselineCommit: state.bootstrapBaseline.commit,
      bootstrapBaseline: state.bootstrapBaseline,
    };
  }
  if (
    verified.previous !== undefined &&
    verified.previousCommit !== undefined
  ) {
    return {
      baselineCommit: verified.previousCommit,
      bootstrapBaseline: {
        commit: verified.previousCommit,
        version: verified.previous,
      },
    };
  }
  return { baselineCommit: undefined, bootstrapBaseline: undefined };
};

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
 */
const enqueuePilotsDelivery = async (
  io: DeliveryIo,
  input: {
    commit: string;
    isPrepareSucceeded: boolean;
    previous: string | undefined;
    published: string[];
    version: string;
  }
): Promise<EnqueueResult> => {
  if (io.platform !== "darwin") {
    return { outcome: "unsupported-platform", version: input.version };
  }
  if (!input.isPrepareSucceeded && !input.published.includes(input.version)) {
    return { outcome: "not-ready", version: input.version };
  }
  const stateDir = stateDirOf(io.common);
  const state = await readTestFlightState(stateDir);
  const existing = await existingEnqueueDecision(io, state, input);
  if (existing !== undefined) {
    return existing;
  }

  const nowIso = io.now().toISOString();
  const baseAttempt: DeliveryAttempt = {
    commit: input.commit,
    enqueuedAt: nowIso,
    previous: input.previous,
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

const findUntrackedManualAscBuild = (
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

const reconcileActiveAttempt = async (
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
      "Uncertain TestFlight receipt is missing pinned app, group or build number"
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
              updatedAt: nowIso,
              status: "confirmed",
              buildId: reconciled.buildId,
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
  return attempt.status === "failed" ? attempt.alertedAt === undefined : true;
};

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
const runExternalDelivery = async (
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

const realDeliveryIo = (cwd = "."): DeliveryIo => {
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
    enterReleaseLane: (): Promise<void> => inHeavyLane("release"),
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

if (import.meta.main) {
  const { positionals } = parseScriptArgs({
    allowPositionals: true,
    usage:
      "usage: bun scripts/release/testflight-delivery.ts run | needs-worker | status",
  });
  const [action = "run"] = positionals;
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
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
  } else {
    throw new Error(
      `Unknown action ${action}: expected run, needs-worker or status`
    );
  }
}

export type {
  ChangedPlatformsResult,
  DeliveryIo,
  EnqueueResult,
  RunDeliveryResult,
  VerifiedReleaseTag,
};
export {
  enqueuePilotsDelivery,
  needsTestFlightWorker,
  realDeliveryIo,
  runExternalDelivery,
  runTestFlightDelivery,
  verifyReleaseTag,
};
