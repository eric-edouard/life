import { join } from "node:path";

import { gitOut } from "@life/server/src/core/git";

import { execSyncResult } from "../shared/script-cli";
import { releaseNotesBodyOf } from "./embed-release-notes";
import type { RemoteTagDetails } from "./release-notes";
import { verifiedNotes } from "./release-notes";
import { onlySideOf, shipsLinesOf } from "./release-only";
import type { changedPlatforms } from "./release-platforms";
import type { BuildAndPublishOptions } from "./testflight";
import type {
  AscRunner,
  DeliveryAttempt,
  TestFlightState,
} from "./testflight-state";
import { COMMIT_SHA_RE, RELEASE_DIR_NAME } from "./testflight-state";

const MINOR_TAG_RE = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.0$/u;
const PATCH_TAG_RE = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.[1-9]\d*$/u;
const BASELINE_TAG = "v0.9.0";
const VOICE_CONTRACT_PATH = "apps/voice-server/openapi.json";
const TESTFLIGHT_NOTES_MAX_CHARS = 4000;
export const SHORT_SHA = 7;

export type ChangedPlatformsResult = ReturnType<typeof changedPlatforms>;

export interface DeliveryIo {
  archiveAndPublish: (options: BuildAndPublishOptions) => Promise<void>;
  changedPlatforms: (
    base: string,
    head: string
  ) => Promise<ChangedPlatformsResult>;
  common: string;
  cwd: string;
  enterReleaseLane: () => Promise<void>;
  fetchTag: (version: string) => void;
  /** Starts one agent through the private launcher; throws when there is none or it fails. */
  launchAgent: (brief: string, title: string) => void;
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

export interface VerifiedReleaseTag {
  commit: string;
  notesBody: string;
  previous: string | undefined;
  previousCommit: string | undefined;
  tagCreatedAt: string;
  version: string;
}

export type EnqueueResult =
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

export type RunDeliveryResult =
  | { buildNumber: string; outcome: "already-confirmed"; version: string }
  | {
      buildId: string;
      buildNumber: string;
      outcome: "confirmed";
      version: string;
    }
  | { error: string; outcome: "failed"; version: string }
  | { outcome: "idle" }
  | { detail: string; outcome: "queued"; version: string }
  | { detail: string; outcome: "uncertain"; version: string };

export const stateDirOf = (common: string): string =>
  join(common, RELEASE_DIR_NAME);

const compareVersionTags = (a: string, b: string): number =>
  Bun.semver.order(a.slice(1), b.slice(1));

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
    isSuperseded: boolean;
    published: string[];
    version: string;
  }
): RemoteTagDetails => {
  const {
    expectedCommit,
    isPublicationRequired,
    isSuperseded,
    published,
    version,
  } = args;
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
  if (isSuperseded) {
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
    ...shipsLinesOf(onlySideOf(localMessage)),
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
 * published release that ships mobile (one that ships the host alone leaves the phone's build due), pointing to exact
 * promoted production commit `expectedCommit`, with safe audit and approved notes. The external hop also requires its publication (`isPublicationRequired`); internal Pilots delivery does not,
 * since its trigger already required an approved run or publication. The previous tag is the newest published one
 * before it. When `worktreeDir` is supplied, also verifies clean detached HEAD equality and runs `verifiedNotes()`
 * directly against the pinned checkout.
 */
export const verifyReleaseTag = (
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
  const gitDir = worktreeDir ?? io.cwd;
  const newer = published.filter((tag) => compareVersionTags(tag, version) > 0);
  const laterHostReleases = newer.filter((tag) => {
    // origin's tag decides, never a local copy: a wrong one would let a superseded build through.
    const details = io.readRemoteTagDetails(tag);
    if (details === undefined) {
      throw new Error(
        `Could not read newer release tag ${tag} on origin to tell whether it supersedes ${version}`
      );
    }
    return details.isAnnotated && onlySideOf(details.message) === "host";
  });
  const remote = assertRemoteReleaseTag(io, {
    ...args,
    isSuperseded: laterHostReleases.length < newer.length,
  });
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
    verifiedNotes(
      worktreeDir,
      version,
      expectedCommit,
      publishedBefore,
      laterHostReleases
    );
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

export const resolveBaselineCommit = (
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
