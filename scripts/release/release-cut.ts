// Public release orchestration: gathers public changes since the last published release, hands them to the private
// agent launcher (role "changelog"), and on callback scrubs, verifies, tags and pushes vX.Y.0 for release-tags approval.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { gitOut } from "@life/server/src/core/git";
import { sha256Hex } from "@life/server/src/core/hash";

import { execSyncResult, parseScriptArgs } from "../shared/script-cli";
import { launcherCommandOf, launchPrivateAgent } from "./private-agent";
import {
  assertNoOutstandingRelease,
  changelogBriefOf,
  launchForPending,
  resumePromotionIfPublished,
  scrubReleaseText,
} from "./release-cut-helpers";
import {
  reconcileUncertainReusedStart,
  startSpeculativeRelease,
  tryReuseSpeculativeNotes,
  completeSpeculativeRelease,
} from "./release-cut-speculative";
import type { PendingRelease } from "./release-cut-state";
import {
  assertReleaseReady,
  clearSpeculative,
  pausePromotionForRelease,
  readPending,
  readReleasePauseMarker,
  releaseDirOf,
} from "./release-cut-state";
import {
  createAndVerifyLocalTag,
  finishRelease,
  pushAndReconcile,
  reconcileUncertainPush,
  verifyPendingAuthorization,
} from "./release-cut-tag";
import type {
  CompleteInput,
  CompleteResult,
  ReleaseIo,
  ReleaseWorkflowRun,
  RemoteTagDetails,
  RemoteTagLookup,
  StartResult,
} from "./release-cut-types";
import {
  formatChangesDocument,
  formatTagMessage,
  gatherChanges,
  lastReleaseOf,
  readPrTitlesFromGitHub,
  readPublished,
  readReleaseRunFromGitHub,
  readRemoteTagDetailsIn,
  readRemoteTagIn,
  releaseRange,
} from "./release-notes";
import type { ReleaseSide } from "./release-only";
import { parseOnly } from "./release-only";
import { readIsPrepareSucceeded } from "./release-run";
import { enqueuePilotsDelivery, realDeliveryIo } from "./testflight-delivery";
import { claimTestFlight } from "./testflight-state";

/** Early signing covers every platform, so a release that reuses it can't become one side's. */
const assertShipsEverything = (
  pending: PendingRelease,
  only: ReleaseSide | undefined
): void => {
  if (only !== undefined) {
    throw new Error(
      `${pending.version} is already under way for every platform; finish it before a release of the ${only} alone`
    );
  }
};

const startRelease = async (
  io: ReleaseIo,
  tag?: string,
  only?: ReleaseSide
): Promise<StartResult> => {
  await assertReleaseReady(io);
  const published = io.readPublished();
  const existingPending = await readPending(io.common);
  if (
    existingPending?.pushUncertain === true &&
    existingPending.completedAt === undefined &&
    existingPending.reusedSpeculative === true
  ) {
    assertShipsEverything(existingPending, only);
    const reconciled = await reconcileUncertainReusedStart(
      io,
      existingPending,
      tag
    );
    if (reconciled !== undefined) {
      return reconciled;
    }
  }
  const activePause = await readReleasePauseMarker(io.common);
  if (
    existingPending?.awaitingApproval === true &&
    existingPending.completedAt !== undefined &&
    activePause?.version === existingPending.version &&
    !published.includes(existingPending.version)
  ) {
    if (tag !== undefined && tag !== existingPending.version) {
      throw new Error(
        `${existingPending.version} is still waiting for your approval in GitHub`
      );
    }
    assertShipsEverything(existingPending, only);
    return {
      changesFile: existingPending.changesFile,
      commit: existingPending.commit,
      previous: existingPending.previous,
      reusedSpeculative: true,
      thread: existingPending.thread ?? "speculative-reused",
      version: existingPending.version,
    };
  }
  await assertNoOutstandingRelease(io, published);
  if (only === undefined) {
    const reused = await tryReuseSpeculativeNotes(io, tag, published);
    if (reused !== undefined) {
      return reused;
    }
  } else {
    await clearSpeculative(io.common);
  }
  const info = releaseRange(io.cwd, tag, false, published, only);
  if (!io.hasLauncher()) {
    throw new Error(
      "No agent launcher configured (set LIFE_PROMOTION_AGENT first)"
    );
  }
  const changesDoc = formatChangesDocument(
    info,
    gatherChanges(io.cwd, info.range, io.readPrTitles)
  );
  const dir = releaseDirOf(io.common);
  await mkdir(dir, { recursive: true });
  const changesFile = join(dir, `${info.version}-changes.md`);
  const notesFile = join(dir, `${info.version}-notes.md`);
  await writeFile(changesFile, `${changesDoc}\n`);

  const token = crypto.randomUUID();
  const pending: PendingRelease = {
    changesFile,
    commit: info.commit,
    header: info.header,
    launchedAt: io.now(),
    previous: info.previous,
    tokenHash: sha256Hex(token),
    version: info.version,
  };
  const brief = changelogBriefOf({
    changesDoc,
    changesFile,
    info,
    notesFile,
    only: only && {
      other: lastReleaseOf(
        io.cwd,
        published,
        only === "host" ? "mobile" : "host"
      ),
      side: only,
    },
    root: io.root,
    token,
  });
  const thread = await launchForPending(io, pending, brief);
  return {
    changesFile,
    commit: info.commit,
    previous: info.previous,
    thread,
    version: info.version,
  };
};

const completeRelease = async (
  io: ReleaseIo,
  input: CompleteInput
): Promise<CompleteResult> => {
  await assertReleaseReady(io);
  const pending = verifyPendingAuthorization(
    await readPending(io.common),
    input
  );
  const notesHandle = Bun.file(input.notesFile);
  if (!(await notesHandle.exists())) {
    throw new Error(`Release notes file not found: ${input.notesFile}`);
  }
  const message = formatTagMessage(pending.header, await notesHandle.text());
  await io.scrubNotes(message);

  if (
    pending.pushUncertain === true &&
    (await reconcileUncertainPush(io, pending, message)) === "completed"
  ) {
    const pauseStatus = await pausePromotionForRelease(
      io.common,
      pending.version
    );
    return await finishRelease(io, pending, message, pauseStatus);
  }

  await createAndVerifyLocalTag(io, pending, message, io.readPublished());
  const pauseStatus = await pausePromotionForRelease(
    io.common,
    pending.version
  );
  await pushAndReconcile(io, pending, pauseStatus);
  return await finishRelease(io, pending, message, pauseStatus);
};

const realReleaseIo = (cwd = "."): ReleaseIo => {
  const root = join(import.meta.dir, "../..");
  const common = gitOut(cwd, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  return {
    common,
    createTag: (version: string, commit: string, messageFile: string): void => {
      gitOut(cwd, [
        "tag",
        "-a",
        "--cleanup=verbatim",
        version,
        commit,
        "-F",
        messageFile,
      ]);
    },
    cwd,
    deleteLocalTag: (version: string): void => {
      execSyncResult(["git", "tag", "-d", version], { cwd });
    },
    hasLauncher: (): boolean => launcherCommandOf() !== "",
    launchAgent: (brief, title, role): string =>
      launchPrivateAgent({ brief, cwd, role, title }),
    mail: (subject: string, text: string): boolean =>
      execSyncResult(
        ["zsh", join(root, "tools/promote.sh"), "mail", subject, text],
        { cwd }
      ).code === 0,
    now: (): string => clock().toISOString(),
    enqueuePilots: async (release) => {
      const io = realDeliveryIo(cwd);
      using claim = await claimTestFlight(releaseDirOf(io.common));
      if (claim === null) return "pending";
      const result = await enqueuePilotsDelivery(io, release);
      return result.outcome === "blocked-by-unsettled" ||
        result.outcome === "not-ready"
        ? "pending"
        : undefined;
    },
    pushTag: (
      version: string
    ): { code: number; stderr: string; stdout: string } =>
      execSyncResult(["git", "push", "origin", `refs/tags/${version}`], {
        cwd,
      }),
    readPrTitles: readPrTitlesFromGitHub,
    readIsPrepareSucceeded: (tag): boolean => readIsPrepareSucceeded(cwd, tag),
    readPublished: (): string[] => readPublished(cwd),
    readReleaseRun: (version: string): ReleaseWorkflowRun | undefined =>
      readReleaseRunFromGitHub(cwd, version),
    readRemoteTag: (version: string): RemoteTagLookup =>
      readRemoteTagIn(cwd, version),
    readRemoteTagDetails: (version: string): RemoteTagDetails | undefined =>
      readRemoteTagDetailsIn(cwd, version),
    root,
    scrubNotes: (text: string): Promise<void> => scrubReleaseText(text, root),
    withProductionLock: async <T>(fn: () => Promise<T>): Promise<T> => {
      if (process.env.LIFE_PRODUCTION_LOCK_HELD !== "1") {
        throw new Error(
          "Reused numeric release requires life-publication-production.lock; run via tools/promote.sh release"
        );
      }
      const fetched = execSyncResult(
        [
          "git",
          "fetch",
          "-q",
          "origin",
          "+refs/heads/production:refs/remotes/origin/production",
        ],
        { cwd }
      );
      if (fetched.code !== 0) {
        throw new Error(
          `Could not refresh origin/production under lock: ${fetched.stderr.trim() || fetched.stdout.trim()}`
        );
      }
      return await fn();
    },
  };
};

const printLine = (text: string): void => {
  process.stdout.write(`${text}\n`);
};

if (import.meta.main) {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: {
      audit: { type: "string" },
      candidate: { type: "string" },
      only: { type: "string" },
      token: { type: "string" },
      "verifier-receipt": { type: "string" },
    },
  });
  const [action, first, second] = positionals;
  const io = realReleaseIo(".");
  if (action === "start") {
    const result = await startRelease(io, first, parseOnly(values.only));
    if (result.reusedSpeculative === true) {
      printLine(
        `Tagged and pushed ${result.version} on ${result.commit} reusing verified speculative notes (since ${result.previous ?? "initial commit"}).`
      );
    } else {
      printLine(
        `Started release ${result.version} on ${result.commit} (since ${result.previous ?? "initial commit"}): changelog agent ${result.thread}`
      );
      printLine(`Changes gathered at ${result.changesFile}`);
      printLine(
        "Once the changelog agent tags and pushes, tools/promote.sh release approves that tag's release-tags jobs."
      );
    }
  } else if (action === "start-speculative") {
    if (values.candidate === undefined || values.candidate === "") {
      throw new Error(
        "Usage: release-cut.ts start-speculative --candidate <sha> [--verifier-receipt <hash>] [vX.Y.0]"
      );
    }
    const result = await startSpeculativeRelease(io, {
      candidate: values.candidate,
      tag: first,
      verifierReceiptHash: values["verifier-receipt"],
    });
    printLine(
      JSON.stringify({
        candidate: result.candidate,
        intendedVersion: result.intendedVersion,
        rcTag: result.rcTag,
        reusedExisting: result.reusedExisting,
      })
    );
  } else if (action === "complete") {
    if (first === undefined || second === undefined) {
      throw new Error(
        "Usage: release-notes <version> <file> --audit safe --token <token>"
      );
    }
    const result = await completeRelease(io, {
      audit: values.audit ?? "",
      notesFile: second,
      token: values.token ?? "",
      version: first,
    });
    printLine(`Tagged and pushed ${result.version} on ${result.commit}.`);
    printLine(
      "The agent the owner asked for this release approves its release-tags jobs; nothing more to do here."
    );
    printLine(
      result.isPromotionPaused
        ? `Promotion is paused until ${result.version} is published (resumes automatically on the next promotion step, or run tools/promote.sh resume promotion if abandoned).`
        : "Promotion was already paused; it will stay paused until you run tools/promote.sh resume promotion."
    );
  } else if (action === "complete-speculative") {
    if (first === undefined || second === undefined) {
      throw new Error(
        "Usage: release-notes <rcTag> <file> --audit safe --token <token>"
      );
    }
    const result = await completeSpeculativeRelease(io, {
      audit: values.audit ?? "",
      notesFile: second,
      token: values.token ?? "",
      version: first,
    });
    printLine(
      `Tagged and pushed speculative RC ${result.rcTag} for ${result.version} on ${result.candidate} (notesSha256: ${result.notesSha256}).`
    );
  } else if (action === "resume-if-published") {
    const resumed = await resumePromotionIfPublished(io);
    if (resumed !== undefined) {
      printLine(
        resumed.outcome === "published"
          ? `Resumed promotion: Life ${resumed.version} is published.`
          : `Resumed promotion: Life ${resumed.version} did not publish.`
      );
    }
  } else {
    throw new Error(
      "Expected start [vX.Y.0] [--only host|mobile], start-speculative --candidate <sha> [vX.Y.0], complete <version> <file>, complete-speculative <rcTag> <file>, or resume-if-published"
    );
  }
}

export {
  resumePromotionIfPublished,
  scrubReleaseText,
} from "./release-cut-helpers";
export {
  completeSpeculativeRelease,
  startSpeculativeRelease,
} from "./release-cut-speculative";
export type {
  ReleaseIo,
  SpeculativeStartResult,
  StartResult,
} from "./release-cut-types";
export { completeRelease, startRelease };
