// Single deterministic version parser shared across release paths (iOS, Android, macOS, Windows).
import { gitOut } from "@life/server/src/core/git";

const SEMVER_RE =
  /^v?(?<major>0|[1-9]\d*)\.(?<minor>0|[1-9]\d*)\.(?<patch>0|[1-9]\d*)$/u;

interface ReleaseVersion {
  full: string;
  major: number;
  majorMinor: string;
  minor: number;
  patch: number;
}

/** Parses `vX.Y.Z` or `X.Y.Z` into its deterministic numeric parts and `major.minor` pair. */
const releaseVersionOf = (tagOrVersion: string): ReleaseVersion => {
  const match = SEMVER_RE.exec(tagOrVersion.trim());
  if (match?.groups === undefined) {
    throw new Error(
      `Expected a numeric version tag vX.Y.Z or X.Y.Z, got "${tagOrVersion}"`
    );
  }
  const major = Number(match.groups.major);
  const minor = Number(match.groups.minor);
  const patch = Number(match.groups.patch);
  return {
    full: `${major}.${minor}.${patch}`,
    major,
    majorMinor: `${major}.${minor}`,
    minor,
    patch,
  };
};

/** Newest numeric `vX.Y.Z` tag reachable from HEAD (same rule as `android-release.yml`), or `0.0.0` if untagged. */
const latestMergedVersionTagOf = (cwd: string): string => {
  const newest = gitOut(cwd, [
    "tag",
    "--merged",
    "HEAD",
    "--list",
    "v*",
    "--sort=-v:refname",
  ])
    .split("\n")
    .map((line) => line.trim())
    .find((tag) => SEMVER_RE.test(tag));
  return newest === undefined ? "0.0.0" : releaseVersionOf(newest).full;
};

export type { ReleaseVersion };
export { latestMergedVersionTagOf, releaseVersionOf };
