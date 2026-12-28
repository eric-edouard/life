// Host compatibility check for the iOS OTA install page (`ota-server.ts`, `install-phone-ota.ts`).
// Standalone: imports only `node:` and `./` so `ota-server-folder.ts` copies it beside `serve.ts`.

import { existsSync, readFileSync } from "node:fs";

import type { HostCompatibility, OtaHostConfig } from "./ota-types";

/**
 * Oldest host PR that phone builds from this checkout require.
 * Raise this to the PR number in the same PR that makes the iPhone incompatible with older hosts
 * (#6222 moved phone `/voice/*` requests to paired Life sign-in).
 */
export const REQUIRED_HOST_PR = 6222;

const FULL_COMMIT_SHA = /^[0-9a-f]{40}$/u;
const RELEASE_VERSION = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?$/u;
const PUBLIC_RELEASE_TAG = /^v(?<version>\d+\.\d+\.0)$/u;
const SWAPPED_SHA = /^(?<sha>[0-9a-f]{7,40})\b/iu;
const REVERT_SUBJECT = /^Revert\b/iu;
const PLIST_SHORT_VERSION =
  /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/u;
const PLIST_BUNDLE_VERSION =
  /<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/u;
const PLIST_MAIN_UPDATER =
  /<key>LifeMainUpdater<\/key>\s*<string>([^<]*)<\/string>/u;
const GIT_TIMEOUT_MS = 3000;
const GIT_ERROR_EXIT = -1;
const SHORT_SHA_LEN = 7;

export interface InstalledHostInfo {
  isDevMain: boolean;
  version: string;
}

export interface GitResult {
  exitCode: number;
  stdout: string;
}

export type GitRunner = (repoDir: string, args: string[]) => GitResult;
export type HostReader = (
  requiredCommit: string | undefined
) => Promise<HostCompatibility | undefined>;

const runGitDefault: GitRunner = (
  repoDir: string,
  args: string[]
): GitResult => {
  try {
    const res = Bun.spawnSync(["git", "-C", repoDir, ...args], {
      stderr: "ignore",
      stdout: "pipe",
      timeout: GIT_TIMEOUT_MS,
    });
    if (res.exitCode === null || Boolean(res.signalCode)) {
      return { exitCode: GIT_ERROR_EXIT, stdout: "" };
    }
    return {
      exitCode: res.exitCode,
      stdout: new TextDecoder().decode(res.stdout),
    };
  } catch {
    return { exitCode: GIT_ERROR_EXIT, stdout: "" };
  }
};

/**
 * Resolves `prNumber` to the first-parent commit of `head` whose subject ends in ` (#<prNumber>)` (ignoring reverts).
 * Fails loudly when missing or in a shallow clone so a build never ships without a resolved host requirement.
 */
export const resolveRequiredHostCommit = (
  repoDir: string,
  head: string,
  prNumber: number,
  runGit: GitRunner = runGitDefault
): string => {
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error(`Invalid REQUIRED_HOST_PR: ${String(prNumber)}`);
  }
  const log = runGit(repoDir, [
    "log",
    "--first-parent",
    "--format=%H%x09%s",
    head,
  ]);
  if (log.exitCode !== 0) {
    throw new Error(
      `Cannot read first-parent history of ${head} to resolve REQUIRED_HOST_PR #${prNumber}`
    );
  }
  const suffix = ` (#${prNumber})`;
  for (const line of log.stdout.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab <= 0) {
      continue;
    }
    const sha = line.slice(0, tab);
    const subject = line.slice(tab + 1);
    if (
      FULL_COMMIT_SHA.test(sha) &&
      subject.endsWith(suffix) &&
      !REVERT_SUBJECT.test(subject)
    ) {
      return sha;
    }
  }
  const shallow =
    runGit(repoDir, ["rev-parse", "--is-shallow-repository"]).stdout.trim() ===
    "true";
  const hint = shallow ? " (repository is shallow; fetch full history)" : "";
  throw new Error(
    `Cannot resolve REQUIRED_HOST_PR #${prNumber} on first-parent history of ${head}${hint}`
  );
};

/** Parses Life.app's XML Info.plist without ever executing Life.app (works on Linux CI where `plutil` is absent). */
export const parseInfoPlistXml = (
  xml: string
): InstalledHostInfo | undefined => {
  const version = (
    PLIST_SHORT_VERSION.exec(xml)?.[1] ??
    PLIST_BUNDLE_VERSION.exec(xml)?.[1] ??
    ""
  ).trim();
  if (version === "") {
    return undefined;
  }
  const updater = (PLIST_MAIN_UPDATER.exec(xml)?.[1] ?? "").trim();
  return { isDevMain: updater !== "", version };
};

/** Reads Life.app's Info.plist (XML directly, or binary plist via read-only `plutil`) without launching Life.app. */
export const readInstalledHostInfo = (
  infoPlistPath: string
): InstalledHostInfo | undefined => {
  try {
    if (!existsSync(infoPlistPath)) {
      return undefined;
    }
    const bytes = readFileSync(infoPlistPath);
    if (bytes.subarray(0, 6).toString("ascii") === "bplist") {
      const res = Bun.spawnSync(
        ["/usr/bin/plutil", "-convert", "json", "-o", "-", infoPlistPath],
        { stderr: "ignore", stdout: "pipe", timeout: GIT_TIMEOUT_MS }
      );
      if (res.exitCode !== 0) {
        return undefined;
      }
      const parsed = JSON.parse(new TextDecoder().decode(res.stdout)) as Record<
        string,
        unknown
      >;
      const rawVersion =
        typeof parsed.CFBundleShortVersionString === "string"
          ? parsed.CFBundleShortVersionString
          : typeof parsed.CFBundleVersion === "string"
            ? parsed.CFBundleVersion
            : "";
      const version = rawVersion.trim();
      if (version === "") {
        return undefined;
      }
      const updater =
        typeof parsed.LifeMainUpdater === "string"
          ? parsed.LifeMainUpdater.trim()
          : "";
      return { isDevMain: updater !== "", version };
    }
    return parseInfoPlistXml(bytes.toString("utf-8"));
  } catch {
    return undefined;
  }
};

/** Reads the commit SHA recorded by `tools/build-and-swap.sh` in `mac.swapped`. */
export const readDevHostCommit = (swappedPath: string): string | undefined => {
  try {
    if (!existsSync(swappedPath)) {
      return undefined;
    }
    const content = readFileSync(swappedPath, "utf-8").trim();
    return SWAPPED_SHA.exec(content)?.groups?.sha;
  } catch {
    return undefined;
  }
};

const isRealCommit = (
  runGit: GitRunner,
  repoDir: string,
  ref: string
): boolean =>
  runGit(repoDir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])
    .exitCode === 0;

/** Oldest public minor release (`vX.Y.0`) containing `requiredCommit`, if one has been tagged yet. */
const oldestPublicReleaseContaining = (
  runGit: GitRunner,
  repoDir: string,
  requiredCommit: string
): string | undefined => {
  const tags = runGit(repoDir, [
    "tag",
    "--contains",
    requiredCommit,
    "--list",
    "v*",
    "--sort=v:refname",
  ]);
  if (tags.exitCode !== 0) {
    return undefined;
  }
  for (const raw of tags.stdout.split("\n")) {
    const match = PUBLIC_RELEASE_TAG.exec(raw.trim());
    if (match?.groups?.version !== undefined) {
      return match.groups.version;
    }
  }
  return undefined;
};

/**
 * Compares the running main Mac host against `requiredCommit` using only read-only files and local git.
 * Returns `undefined` when the build declares no host requirement.
 */
export const checkHostCompatibility = (
  config: OtaHostConfig | undefined,
  requiredCommit: string | undefined,
  runGit: GitRunner = runGitDefault
): HostCompatibility | undefined => {
  if (requiredCommit === undefined || requiredCommit === "") {
    return undefined;
  }
  if (!FULL_COMMIT_SHA.test(requiredCommit) || config === undefined) {
    return { state: "unknown" };
  }
  const info = readInstalledHostInfo(config.infoPlistPath);
  if (info === undefined) {
    return { state: "unknown" };
  }
  let hostRef: string;
  let currentVersion: string;
  if (info.isDevMain) {
    const devCommit =
      config.swappedPath === undefined
        ? undefined
        : readDevHostCommit(config.swappedPath);
    if (devCommit === undefined) {
      return { state: "unknown" };
    }
    hostRef = devCommit;
    currentVersion = `dev (${devCommit.slice(0, SHORT_SHA_LEN)})`;
  } else {
    if (!RELEASE_VERSION.test(info.version)) {
      return { state: "unknown" };
    }
    hostRef = `refs/tags/v${info.version}`;
    currentVersion = info.version;
  }
  if (
    !existsSync(config.repoDir) ||
    !isRealCommit(runGit, config.repoDir, requiredCommit) ||
    !isRealCommit(runGit, config.repoDir, hostRef)
  ) {
    return { currentVersion, state: "unknown" };
  }
  const ancestor = runGit(config.repoDir, [
    "merge-base",
    "--is-ancestor",
    requiredCommit,
    hostRef,
  ]);
  if (ancestor.exitCode === 0) {
    return { currentVersion, state: "compatible" };
  }
  if (ancestor.exitCode === 1) {
    const neededVersion = oldestPublicReleaseContaining(
      runGit,
      config.repoDir,
      requiredCommit
    );
    return {
      currentVersion,
      ...(neededVersion === undefined ? {} : { neededVersion }),
      state: "too_old",
    };
  }
  return { currentVersion, state: "unknown" };
};

export const hostReaderOf =
  (config: OtaHostConfig | undefined): HostReader =>
  (
    requiredCommit: string | undefined
  ): Promise<HostCompatibility | undefined> =>
    Promise.resolve(checkHostCompatibility(config, requiredCommit));
