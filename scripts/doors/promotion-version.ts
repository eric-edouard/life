// Production's versions (owner, 2026-12-17): every promotion is the next patch, tagged vX.Y.Z on the promoted commit;
// a minor tag vX.Y.0 is a public release, which only the owner asks for (tools/promote.sh release). A version names a
// promotion's branch and run, so a run reads "Promote v0.9.1 · 12 changes" instead of a commit id.
import type { Io } from "./promotion-io";
import type { PromotionState } from "./promotion-state";
import { shortOf } from "./promotion-state";

const VERSION_TAG =
  /^refs\/tags\/v(?<v>(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(?:\^\{\})?$/u;

interface TaggedCommit {
  sha: string;
  version: string;
}

/** The numeric version tags on origin, each with the commit it names (annotated tags read through their peel). */
const readVersionTags = (io: Io): TaggedCommit[] => {
  const refs = io
    .git(["ls-remote", "--tags", "origin", "refs/tags/v*"])
    .split("\n")
    .filter(Boolean)
    .map((line: string): [string, string] => {
      const [sha = "", ref = ""] = line.split("\t");
      return [ref, sha];
    })
    .filter(([ref]: [string, string]): boolean => VERSION_TAG.test(ref));
  const versionOf = (ref: string): string =>
    VERSION_TAG.exec(ref)?.groups?.v ?? "";
  // A peeled line (^{}) names an annotated tag's commit: it overrides the tag object's own id.
  const byVersion = new Map<string, string>([
    ...refs
      .filter(([ref]: [string, string]): boolean => !ref.endsWith("^{}"))
      .map(([ref, sha]: [string, string]): [string, string] => [
        versionOf(ref),
        sha,
      ]),
    ...refs
      .filter(([ref]: [string, string]): boolean => ref.endsWith("^{}"))
      .map(([ref, sha]: [string, string]): [string, string] => [
        versionOf(ref),
        sha,
      ]),
  ]);
  return [...byVersion].map(
    ([version, sha]: [string, string]): TaggedCommit => ({ sha, version })
  );
};

const latestVersionOf = (tags: TaggedCommit[]): string =>
  tags
    .map((t: TaggedCommit): string => t.version)
    .toSorted((a: string, b: string): number => Bun.semver.order(a, b))
    .at(-1) ?? "0.0.0";

const nextPatchOf = (version: string): string => {
  const [major = "0", minor = "0", patch = "0"] = version.split(".");
  return `${major}.${minor}.${Number(patch) + 1}`;
};

/** The newest version tag and the one the next promotion takes, one patch past it. */
const nextVersionsOf = (io: Io): { fromVersion: string; version: string } => {
  const fromVersion = latestVersionOf(readVersionTags(io));
  return { fromVersion, version: nextPatchOf(fromVersion) };
};

/** An agent thread's title: the promotion by its versions, never a commit id, then what the thread does for it. */
const promotionThreadTitleOf = (
  state: PromotionState,
  work: string
): string => {
  const from =
    state.fromVersion === undefined ? "" : `v${state.fromVersion} → `;
  const to =
    state.version === undefined ? "the next version" : `v${state.version}`;
  return `Promote ${from}${to}: ${work}`;
};

const promotionTitleOf = (version: string, changes: number): string =>
  `Promote v${version} · ${changes} ${changes === 1 ? "change" : "changes"}`;

/**
 * Tags production's tip with its version once (if it has none): the version its promotion ran under, else the next patch. Idempotent
 * and retried every step, so a tag lost to a failed request lands on the next one; a tag never moves. True once the
 * commit carries a version.
 */
const hasVersionTag = async (
  io: Io,
  production: string,
  version?: string
): Promise<boolean> => {
  const tags = readVersionTags(io);
  if (tags.some((t: TaggedCommit): boolean => t.sha === production)) {
    return true;
  }
  const latest = latestVersionOf(tags);
  const chosen =
    version !== undefined && Bun.semver.order(version, latest) > 0
      ? version
      : nextPatchOf(latest);
  const made = io.gh([
    "api",
    "-X",
    "POST",
    `repos/${io.repository}/git/refs`,
    "-f",
    `ref=refs/tags/v${chosen}`,
    "-f",
    `sha=${production}`,
  ]);
  await io.log(
    made.code === 0
      ? `tagged production ${shortOf(production)} v${chosen}`
      : `could not tag production v${chosen} (retried next step): ${made.stderr.trim()}`
  );
  return made.code === 0;
};

export {
  hasVersionTag,
  nextVersionsOf,
  promotionThreadTitleOf,
  promotionTitleOf,
};
