// The merge trace (`repo.gating.merge-gate`): every commit on main's first-parent line came in through the merge door
// (a `(#N)` squash carrying `Merged-through-door:`) or a push whose check passed (the pre-push hook records its range
// `<remote sha>..<local sha>` in `<git common dir>/life-pushed-main`). Anything else skipped both: `--no-verify`,
// GitHub's merge button, a push from another clone. Listed, never blocking: the trace is the point. Read by
// `tools/sweep.sh`. Counted from the commit that added this file.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { git, gitOut } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import { parseScriptArgs } from "../shared/script-cli";

export interface MainCommit {
  body: string;
  sha: string;
  subject: string;
}

const SHA = "[0-9a-f]{40}";
const DOOR_TRAILER = new RegExp(
  `^Merged-through-door: ${SHA} (?:${SHA}|none)$`,
  "m"
);
const PR_SUBJECT = /\(#\d+\)$/;
const REVIEWED_TRAILER = new RegExp(
  `^Reviewed-landing: ${SHA} ${SHA} clear$`,
  "mu"
);
const SYNC_TRAILER = new RegExp(`^Synced-production: ${SHA}$`, "mu");
const SHORT_SHA = 12;
const SUBJECT_WIDTH = 90;

/** A main squash admitted on review: the reviewed PR head, the merged tree and the verdict. Grants nothing on production. */
export const reviewedLandingMessageOf = (
  head: string,
  tree: string
): string => {
  const message = `Reviewed-landing: ${head} ${tree} clear`;
  if (!REVIEWED_TRAILER.test(message)) {
    throw new Error(`not a review trailer: ${message}`);
  }
  return message;
};

/** The squash message's trailer the door writes: the PR head it checked and the tree that passed (`none`: no check). */
export const doorMergeMessageOf = (head: string, tree: string | null) => {
  const message = `Merged-through-door: ${head} ${tree ?? "none"}`;
  if (!DOOR_TRAILER.test(message)) {
    throw new Error(`not a door trailer: ${message}`);
  }
  return message;
};

const isDoorSquash = (c: MainCommit) =>
  PR_SUBJECT.test(c.subject) && DOOR_TRAILER.test(c.body);

const isReviewedSquash = (c: MainCommit): boolean =>
  PR_SUBJECT.test(c.subject) && REVIEWED_TRAILER.test(c.body);
const isProductionFold = (c: MainCommit): boolean => SYNC_TRAILER.test(c.body);

/**
 * The commits neither door nor a recorded push brought in, oldest first. Pure. A checked squash, a reviewed squash, the
 * promoter's fold of production and a checked direct push are traced; on production, so is a promoted range.
 */
export const untracedOf = (
  commits: MainCommit[],
  isPushed: (sha: string) => boolean
): MainCommit[] =>
  commits.filter(
    (c: MainCommit): boolean =>
      !(
        isDoorSquash(c) ||
        isReviewedSquash(c) ||
        isProductionFold(c) ||
        isPushed(c.sha)
      )
  );

/** A pushed range line: `<remote sha>..<local sha> <iso>`. */
const RANGE = new RegExp(`^(${SHA})\\.\\.(${SHA})\\b`);

export const pushedFileOf = (cwd: string) =>
  join(
    gitOut(cwd, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]).trim(),
    "life-pushed-main"
  );

/** Every commit inside a recorded range (never a range's ancestors: a later push can't launder an earlier skip). */
export function readPushed(
  cwd: string,
  name = "life-pushed-main"
): Set<string> {
  const file = join(dirname(pushedFileOf(cwd)), name);
  const shas = new Set<string>();
  if (!existsSync(file)) {
    return shas;
  }
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const range = RANGE.exec(line);
    const listed = range && git(cwd, ["rev-list", `${range[1]}..${range[2]}`]);
    for (const sha of listed?.exitCode === 0
      ? listed.stdout.toString().split("\n")
      : []) {
      if (sha) {
        shas.add(sha);
      }
    }
  }
  return shas;
}

/** `ref`'s first-parent commits after the one that added this file. */
export function readMainCommits(cwd: string, ref: string): MainCommit[] {
  const added = gitOut(cwd, [
    "log",
    "--first-parent",
    "--diff-filter=A",
    "--format=%H",
    ref,
    "--",
    "scripts/doors/merge-trace.ts",
  ])
    .trim()
    .split("\n")
    .at(-1);
  if (added === undefined || added === "") {
    return [];
  }
  return gitOut(cwd, [
    "log",
    "--first-parent",
    "--reverse",
    "--format=%H%x1f%s%x1f%b%x1e",
    `${added}..${ref}`,
  ])
    .split("\u001E")
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const [sha = "", subject = "", body = ""] = record.split("\u001F");
      return { body, sha, subject };
    });
}

if (import.meta.main) {
  const { values } = parseScriptArgs({
    options: { ref: { type: "string" } },
    usage: "Usage: bun scripts/doors/merge-trace.ts [--ref origin/main]",
  });
  const ref = values.ref ?? "origin/main";
  const pushed = new Set([
    ...readPushed(LIFE_CODE_DIR),
    ...(ref.endsWith("production")
      ? readPushed(LIFE_CODE_DIR, "life-promoted")
      : []),
  ]);
  for (const c of untracedOf(readMainCommits(LIFE_CODE_DIR, ref), (sha) =>
    pushed.has(sha)
  )) {
    process.stdout.write(
      `  untraced on main: ${c.sha.slice(0, SHORT_SHA)} ${c.subject.slice(0, SUBJECT_WIDTH)}\n`
    );
  }
}
