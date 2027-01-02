// Speculative RC release preparation, verification, and note reuse.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { gitOut } from "@life/server/src/core/git";
import { sameSecret, sha256Hex } from "@life/server/src/core/hash";

import { withScratchDir } from "../shared/script-cli";
import { UnsureLaunch } from "./private-agent";
import {
  assertNoOutstandingRelease,
  auditReceiptHashOf,
  speculativeChangelogBriefOf,
} from "./release-cut-helpers";
import type { PendingRelease, SpeculativeRelease } from "./release-cut-state";
import {
  clearSpeculative,
  pausePromotionForRelease,
  pendingPathOf,
  readSpeculative,
  releaseDirOf,
  writeSpeculative,
} from "./release-cut-state";
import {
  createAndVerifyLocalTag,
  finishRelease,
  pushAndReconcile,
  reconcileUncertainPush,
} from "./release-cut-tag";
import type {
  CompleteInput,
  ReleaseIo,
  SpeculativeStartResult,
  StartResult,
} from "./release-cut-types";
import type { ReleaseRangeInfo } from "./release-notes";
import {
  formatChangesDocument,
  formatSpeculativeTagMessage,
  formatTagMessage,
  gatherChanges,
  rcTagOf,
  releaseRange,
  speculativeRange,
  speculativeTagParts,
  verifiedSpeculativeNotes,
} from "./release-notes";

const MAX_RC_RECOVERY_SEQ = 10;

export const pickNextRcTag = (
  io: Pick<ReleaseIo, "readReleaseRun" | "readRemoteTag">,
  intendedVersion: string,
  candidate: string,
  startSeq = 1
): { existingActiveTag?: string; rcTag: string } => {
  for (let seq = startSeq; seq <= MAX_RC_RECOVERY_SEQ; seq += 1) {
    const tag = rcTagOf(intendedVersion, candidate, seq);
    const remote = io.readRemoteTag(tag);
    if (remote.status === "absent") {
      return { rcTag: tag };
    }
    if (remote.status === "present") {
      const run = io.readReleaseRun(tag);
      if (run === undefined || !run.isFailed) {
        return { existingActiveTag: tag, rcTag: tag };
      }
    }
  }
  throw new Error(
    `Too many speculative RC tags already exist for ${intendedVersion} on ${candidate.slice(0, 8)}`
  );
};

export const runWithProductionLock = async <T>(
  io: ReleaseIo,
  fn: () => Promise<T>
): Promise<T> =>
  io.withProductionLock !== undefined
    ? await io.withProductionLock(fn)
    : await fn();

export const matchesCompletedSpeculative = (
  spec: SpeculativeRelease,
  info: ReleaseRangeInfo
): boolean =>
  spec.completedAt !== undefined &&
  spec.tokenHash === undefined &&
  spec.candidate === info.commit &&
  spec.intendedVersion === info.version &&
  spec.previous === info.previous &&
  spec.header === info.header &&
  spec.notesSha256 !== "" &&
  spec.auditReceiptHash ===
    auditReceiptHashOf({
      candidate: spec.candidate,
      intendedVersion: spec.intendedVersion,
      notesSha256: spec.notesSha256,
    });

export const reconcileUncertainReusedStart = async (
  io: ReleaseIo,
  pending: PendingRelease,
  tag: string | undefined
): Promise<StartResult | undefined> => {
  if (tag !== undefined && tag !== pending.version) {
    throw new Error(
      `${pending.version} has an uncertain push; reconcile it before starting ${tag}`
    );
  }
  return await runWithProductionLock(io, async () => {
    const spec = await readSpeculative(io.common);
    let message = "";
    if (
      spec !== undefined &&
      spec.candidate === pending.commit &&
      spec.intendedVersion === pending.version &&
      spec.header === pending.header &&
      (await Bun.file(spec.notesPath).exists())
    ) {
      message = formatTagMessage(
        pending.header,
        await Bun.file(spec.notesPath).text()
      );
      if (sha256Hex(message) !== spec.notesSha256) {
        throw new Error(
          `Speculative notes digest changed for uncertain release ${pending.version}`
        );
      }
    }
    const outcome = await reconcileUncertainPush(io, pending, message);
    if (outcome === "completed") {
      const pauseStatus = await pausePromotionForRelease(
        io.common,
        pending.version
      );
      await finishRelease(io, pending, message, pauseStatus);
      await clearSpeculative(io.common);
      return {
        changesFile: pending.changesFile,
        commit: pending.commit,
        previous: pending.previous,
        reusedSpeculative: true,
        thread: pending.thread ?? "speculative-reused",
        version: pending.version,
      };
    }
    await rm(pendingPathOf(io.common), { force: true });
    return undefined;
  });
};

export const tryReuseSpeculativeNotes = async (
  io: ReleaseIo,
  tag: string | undefined,
  published: string[]
): Promise<StartResult | undefined> => {
  const spec = await readSpeculative(io.common);
  if (spec === undefined) {
    return undefined;
  }
  const initialInfo = releaseRange(io.cwd, tag, false, published);
  if (!matchesCompletedSpeculative(spec, initialInfo)) {
    await clearSpeculative(io.common);
    return undefined;
  }
  const notesHandle = Bun.file(spec.notesPath);
  if (!(await notesHandle.exists())) {
    await clearSpeculative(io.common);
    return undefined;
  }
  let message: string;
  try {
    message = formatTagMessage(initialInfo.header, await notesHandle.text());
  } catch {
    await clearSpeculative(io.common);
    return undefined;
  }
  if (sha256Hex(message) !== spec.notesSha256) {
    await clearSpeculative(io.common);
    return undefined;
  }
  await io.scrubNotes(message);
  return await runWithProductionLock(io, async () => {
    const refreshed = releaseRange(io.cwd, tag, false, published);
    if (!matchesCompletedSpeculative(spec, refreshed)) {
      await clearSpeculative(io.common);
      return undefined;
    }
    const pending: PendingRelease = {
      changesFile: spec.changesFile ?? spec.notesPath,
      commit: refreshed.commit,
      header: refreshed.header,
      launchedAt: spec.authorizedAt,
      previous: refreshed.previous,
      reusedSpeculative: true,
      thread: spec.thread ?? "speculative-reused",
      version: refreshed.version,
    };
    await createAndVerifyLocalTag(io, pending, message, published);
    const pauseStatus = await pausePromotionForRelease(
      io.common,
      refreshed.version
    );
    await pushAndReconcile(io, pending, pauseStatus);
    await finishRelease(io, pending, message, pauseStatus);
    await clearSpeculative(io.common);
    return {
      changesFile: pending.changesFile,
      commit: refreshed.commit,
      previous: refreshed.previous,
      reusedSpeculative: true,
      thread: pending.thread ?? "speculative-reused",
      version: refreshed.version,
    };
  });
};

export const startSpeculativeRelease = async (
  io: ReleaseIo,
  args: { candidate: string; tag?: string; verifierReceiptHash?: string }
): Promise<SpeculativeStartResult> => {
  const published = io.readPublished();
  await assertNoOutstandingRelease(io, published);
  const info = speculativeRange(io.cwd, args.candidate, args.tag, published);
  const short8 = info.commit.slice(0, 8);
  const dir = releaseDirOf(io.common);
  await mkdir(dir, { recursive: true });
  const changesFile = join(
    dir,
    `${info.version}-speculative-${short8}-changes.md`
  );
  const notesPath = join(dir, `${info.version}-speculative-${short8}-notes.md`);

  const existing = await readSpeculative(io.common);
  if (
    existing !== undefined &&
    existing.candidate === info.commit &&
    existing.intendedVersion === info.version &&
    existing.previous === info.previous &&
    existing.header === info.header
  ) {
    if (
      existing.completedAt === undefined &&
      existing.tokenHash !== undefined
    ) {
      return {
        candidate: existing.candidate,
        changesFile: existing.changesFile ?? changesFile,
        intendedVersion: existing.intendedVersion,
        notesPath: existing.notesPath,
        previous: existing.previous,
        rcTag: existing.rcTag,
        reusedExisting: true,
        thread: existing.thread ?? "speculative-in-progress",
      };
    }
    if (existing.completedAt !== undefined) {
      const remote = io.readRemoteTag(existing.rcTag);
      const run =
        remote.status === "present"
          ? io.readReleaseRun(existing.rcTag)
          : undefined;
      if (remote.status === "present" && (run === undefined || !run.isFailed)) {
        return {
          candidate: existing.candidate,
          changesFile: existing.changesFile ?? changesFile,
          intendedVersion: existing.intendedVersion,
          notesPath: existing.notesPath,
          previous: existing.previous,
          rcTag: existing.rcTag,
          reusedExisting: true,
          thread: existing.thread ?? "speculative-reused",
        };
      }
      // Previous RC tag failed: allocate monotonically numbered suffix (-2, -3, ...) and push verified notes.
      const prevSeq = speculativeTagParts(existing.rcTag)?.seq ?? 1;
      const picked = pickNextRcTag(io, info.version, info.commit, prevSeq + 1);
      if (
        picked.existingActiveTag === undefined &&
        (await Bun.file(existing.notesPath).exists())
      ) {
        const body = await Bun.file(existing.notesPath).text();
        const canonical = formatTagMessage(info.header, body);
        if (sha256Hex(canonical) === existing.notesSha256) {
          const specMsg = formatSpeculativeTagMessage(info, body);
          await io.scrubNotes(specMsg);
          await withScratchDir("life-speculative-tag-", async (tmp) => {
            const msgPath = join(tmp, "tag-message.txt");
            await writeFile(msgPath, specMsg);
            io.createTag(picked.rcTag, info.commit, msgPath);
          });
          try {
            verifiedSpeculativeNotes(
              io.cwd,
              picked.rcTag,
              info.commit,
              published
            );
          } catch (error: unknown) {
            io.deleteLocalTag(picked.rcTag);
            throw error;
          }
          const pushed = io.pushTag(picked.rcTag);
          if (pushed.code !== 0) {
            io.deleteLocalTag(picked.rcTag);
            throw new Error(
              `Failed to push speculative tag ${picked.rcTag}: ${pushed.stderr.trim() || pushed.stdout.trim()}`
            );
          }
          const updated: SpeculativeRelease = {
            ...existing,
            authorizedAt: io.now(),
            rcTag: picked.rcTag,
          };
          await writeSpeculative(io.common, updated);
          return {
            candidate: updated.candidate,
            changesFile: updated.changesFile ?? changesFile,
            intendedVersion: updated.intendedVersion,
            notesPath: updated.notesPath,
            previous: updated.previous,
            rcTag: updated.rcTag,
            reusedExisting: false,
            thread: updated.thread ?? "speculative-retagged",
          };
        }
      }
    }
  }

  // Deduplicate against an existing remote RC tag without manufacturing local audit state or authorization.
  // Without durable local authorization and completed audit evidence from the one-time token flow,
  // a remote RC tag never qualifies for speculative approval or numeric release reuse.
  const picked = pickNextRcTag(io, info.version, info.commit, 1);
  if (picked.existingActiveTag !== undefined) {
    return {
      candidate: info.commit,
      changesFile,
      intendedVersion: info.version,
      notesPath,
      previous: info.previous,
      rcTag: picked.existingActiveTag,
      reusedExisting: true,
      thread: "speculative-remote-dedup",
    };
  }

  if (!io.hasLauncher()) {
    throw new Error(
      "No agent launcher configured (set LIFE_PROMOTION_AGENT first)"
    );
  }
  const changesDoc = formatChangesDocument(
    info,
    gatherChanges(io.cwd, info.range, io.readPrTitles)
  );
  await writeFile(changesFile, `${changesDoc}\n`);

  const token = crypto.randomUUID();
  const state: SpeculativeRelease = {
    auditReceiptHash: "",
    authorizedAt: io.now(),
    candidate: info.commit,
    changesFile,
    header: info.header,
    intendedVersion: info.version,
    notesPath,
    notesSha256: "",
    previous: info.previous,
    rcTag: picked.rcTag,
    tokenHash: sha256Hex(token),
    verifierReceiptHash: args.verifierReceiptHash ?? "none",
  };
  await writeSpeculative(io.common, state);
  const brief = speculativeChangelogBriefOf({
    changesDoc,
    changesFile,
    info,
    notesPath,
    rcTag: picked.rcTag,
    root: io.root,
    token,
  });
  try {
    const thread = io.launchAgent(
      brief,
      `Speculative release notes for Life ${info.version} (${short8})`,
      "changelog"
    );
    await writeSpeculative(io.common, { ...state, thread });
    return {
      candidate: info.commit,
      changesFile,
      intendedVersion: info.version,
      notesPath,
      previous: info.previous,
      rcTag: picked.rcTag,
      reusedExisting: false,
      thread,
    };
  } catch (error: unknown) {
    if (!(error instanceof UnsureLaunch)) {
      await clearSpeculative(io.common);
    }
    throw error;
  }
};

export const completeSpeculativeRelease = async (
  io: ReleaseIo,
  input: CompleteInput
): Promise<{
  candidate: string;
  notesSha256: string;
  rcTag: string;
  version: string;
}> => {
  const spec = await readSpeculative(io.common);
  if (spec === undefined) {
    throw new Error("No pending speculative release");
  }
  if (spec.completedAt !== undefined) {
    throw new Error(
      `Speculative release ${spec.rcTag} was already tagged and pushed`
    );
  }
  if (spec.rcTag !== input.version) {
    throw new Error(
      `Pending speculative release is ${spec.rcTag}, not ${input.version}`
    );
  }
  if (
    spec.tokenHash === undefined ||
    input.token === "" ||
    !sameSecret(sha256Hex(input.token), spec.tokenHash)
  ) {
    throw new Error(
      "Invalid release token: only the launched changelog agent can complete this speculative release"
    );
  }
  if (input.audit !== "safe") {
    throw new Error(
      "Independent privacy audit must return safe before tagging"
    );
  }
  const notesHandle = Bun.file(input.notesFile);
  if (!(await notesHandle.exists())) {
    throw new Error(`Release notes file not found: ${input.notesFile}`);
  }
  const rawBody = await notesHandle.text();
  const published = io.readPublished();
  const info = speculativeRange(
    io.cwd,
    spec.candidate,
    spec.intendedVersion,
    published
  );
  if (info.header !== spec.header) {
    throw new Error(
      "Release baseline or voice contract status changed since speculative release started"
    );
  }
  const canonicalMessage = formatTagMessage(spec.header, rawBody);
  const specTagMessage = formatSpeculativeTagMessage(info, rawBody);
  await io.scrubNotes(canonicalMessage);
  await io.scrubNotes(specTagMessage);
  await mkdir(releaseDirOf(io.common), { recursive: true });
  await writeFile(spec.notesPath, rawBody);

  await withScratchDir("life-speculative-tag-", async (dir) => {
    const msgPath = join(dir, "tag-message.txt");
    await writeFile(msgPath, specTagMessage);
    io.createTag(spec.rcTag, spec.candidate, msgPath);
  });
  try {
    verifiedSpeculativeNotes(io.cwd, spec.rcTag, spec.candidate, published);
  } catch (error: unknown) {
    io.deleteLocalTag(spec.rcTag);
    throw error;
  }
  const pushed = io.pushTag(spec.rcTag);
  if (pushed.code !== 0) {
    const remote = io.readRemoteTag(spec.rcTag);
    const localOid = gitOut(io.cwd, ["rev-parse", `refs/tags/${spec.rcTag}`]);
    if (!(remote.status === "present" && remote.oid === localOid)) {
      io.deleteLocalTag(spec.rcTag);
      const detail = pushed.stderr.trim() || pushed.stdout.trim();
      throw new Error(
        `Failed to push speculative tag ${spec.rcTag}: ${detail}`
      );
    }
  }
  const notesSha256 = sha256Hex(canonicalMessage);
  const { tokenHash: _consumed, ...rest } = spec;
  await writeSpeculative(io.common, {
    ...rest,
    auditReceiptHash: auditReceiptHashOf({
      candidate: spec.candidate,
      intendedVersion: spec.intendedVersion,
      notesSha256,
    }),
    completedAt: io.now(),
    notesSha256,
  });
  return {
    candidate: spec.candidate,
    notesSha256,
    rcTag: spec.rcTag,
    version: spec.intendedVersion,
  };
};
