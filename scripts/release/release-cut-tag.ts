// Tag creation, push reconciliation, and release completion helpers.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { gitOut } from "@life/server/src/core/git";
import { sameSecret, sha256Hex } from "@life/server/src/core/hash";

import { withScratchDir } from "../shared/script-cli";
import type { PauseStatus, PendingRelease } from "./release-cut-state";
import {
  clearReleasePause,
  readReleasePauseMarker,
  writePending,
} from "./release-cut-state";
import type {
  CompleteInput,
  CompleteResult,
  ReleaseIo,
} from "./release-cut-types";
import { releaseRange, verifiedNotes } from "./release-notes";
import { onlySideOf } from "./release-only";

export const verifyPendingAuthorization = (
  pending: PendingRelease | undefined,
  input: CompleteInput
): PendingRelease => {
  if (pending === undefined) {
    throw new Error("No pending release; run tools/promote.sh release first");
  }
  if (pending.completedAt !== undefined) {
    throw new Error(`Release ${pending.version} was already tagged and pushed`);
  }
  if (pending.version !== input.version) {
    throw new Error(
      `Pending release is ${pending.version}, not ${input.version}`
    );
  }
  if (
    pending.tokenHash === undefined ||
    input.token === "" ||
    !sameSecret(sha256Hex(input.token), pending.tokenHash)
  ) {
    throw new Error(
      "Invalid release token: only the launched changelog agent can complete this release"
    );
  }
  if (input.audit !== "safe") {
    throw new Error(
      "Independent privacy audit must return safe before tagging"
    );
  }
  return pending;
};

/** Pushes the tag while promotion is already paused; lifts the release-owned pause only on a definite failure. */
export const pushAndReconcile = async (
  io: ReleaseIo,
  pending: PendingRelease,
  pauseStatus: PauseStatus
): Promise<void> => {
  const { version } = pending;
  const pushed = io.pushTag(version);
  if (pushed.code === 0) {
    return;
  }
  const remote = io.readRemoteTag(version);
  if (remote.status === "unreadable") {
    await writePending(io.common, { ...pending, pushUncertain: true });
    throw new Error(
      `Push outcome for ${version} is unknown (remote unreadable: ${remote.error}); kept local tag and promotion pause — retry release-notes to reconcile`
    );
  }
  if (remote.status === "present") {
    const localOid = gitOut(io.cwd, ["rev-parse", `refs/tags/${version}`]);
    if (remote.oid === localOid) {
      return;
    }
    io.deleteLocalTag(version);
    if (pauseStatus === "paused") {
      await clearReleasePause(io.common);
    }
    throw new Error(
      `Tag ${version} already exists on origin with a different object (${remote.oid})`
    );
  }
  io.deleteLocalTag(version);
  if (pauseStatus === "paused") {
    await clearReleasePause(io.common);
  }
  const detail = pushed.stderr.trim() || pushed.stdout.trim();
  throw new Error(`Failed to push tag ${version}: ${detail}`);
};

/** Reconciles a previous uncertain push: completes if origin holds the exact tag, else reports or resets to retry. */
export const reconcileUncertainPush = async (
  io: ReleaseIo,
  pending: PendingRelease,
  message: string
): Promise<"completed" | "retry"> => {
  const { version } = pending;
  const remote = io.readRemoteTag(version);
  if (remote.status === "unreadable") {
    throw new Error(
      `Push outcome for ${version} is still unknown (remote unreadable: ${remote.error}); retry release-notes once origin is reachable`
    );
  }
  if (remote.status === "absent") {
    io.deleteLocalTag(version);
    if ((await readReleasePauseMarker(io.common))?.version === version) {
      await clearReleasePause(io.common);
    }
    await writePending(io.common, { ...pending, pushUncertain: undefined });
    return "retry";
  }
  const details = io.readRemoteTagDetails(version);
  if (details === undefined) {
    throw new Error(
      `Remote tag ${version} exists on origin but could not be inspected`
    );
  }
  if (!details.isAnnotated) {
    throw new Error(
      `Remote tag ${version} exists on origin but is not an annotated tag`
    );
  }
  if (details.peeledCommit !== pending.commit) {
    throw new Error(
      `Remote tag ${version} points to ${details.peeledCommit}, expected ${pending.commit}`
    );
  }
  if (details.message.trim() !== message.trim()) {
    throw new Error(
      `Remote tag ${version} exists on origin with a different tag message`
    );
  }
  return "completed";
};

export const createAndVerifyLocalTag = async (
  io: ReleaseIo,
  pending: PendingRelease,
  message: string,
  published: string[]
): Promise<void> => {
  const current = releaseRange(
    io.cwd,
    pending.version,
    false,
    published,
    onlySideOf(pending.header)
  );
  if (current.commit !== pending.commit) {
    throw new Error(
      `Production moved since release started (${pending.commit} -> ${current.commit}); run tools/promote.sh release again`
    );
  }
  if (current.header !== pending.header) {
    throw new Error(
      "Release baseline or voice contract status changed since release started; run tools/promote.sh release again"
    );
  }
  await withScratchDir(
    "life-release-tag-",
    async (dir: string): Promise<void> => {
      const msgPath = join(dir, "tag-message.txt");
      await writeFile(msgPath, message);
      io.createTag(pending.version, pending.commit, msgPath);
    }
  );
  try {
    verifiedNotes(io.cwd, pending.version, pending.commit, published);
  } catch (error: unknown) {
    io.deleteLocalTag(pending.version);
    throw error;
  }
};

export const finishRelease = async (
  io: Pick<ReleaseIo, "common" | "now">,
  pending: PendingRelease,
  message: string,
  pauseStatus: PauseStatus,
  extra?: { awaitingApproval?: boolean; reusedSpeculative?: boolean }
): Promise<CompleteResult> => {
  await writePending(io.common, {
    ...(extra?.awaitingApproval === true ? { awaitingApproval: true } : {}),
    // The host alone never enters the phone's delivery: an earlier build still on its way there keeps its record.
    ...(onlySideOf(pending.header) === "host"
      ? {}
      : { awaitingTestFlight: true }),
    changesFile: pending.changesFile,
    commit: pending.commit,
    completedAt: io.now(),
    header: pending.header,
    launchedAt: pending.launchedAt,
    previous: pending.previous,
    ...(extra?.reusedSpeculative === true ? { reusedSpeculative: true } : {}),
    thread: pending.thread,
    version: pending.version,
  });
  return {
    commit: pending.commit,
    isPromotionPaused: pauseStatus === "paused",
    message,
    version: pending.version,
  };
};
