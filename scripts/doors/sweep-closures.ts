import { DAY, iso, realTime } from "@life/server/src/core/clock";
import { git } from "@life/server/src/core/git";
import { isNonProductionOnly } from "../gates/check-scope";
import type { GrepResult, RetiringEntry } from "../gates/retiring";
import {
  parseRetiringList,
  readRetiringAt,
  runGitGrep,
} from "../gates/retiring";
import { checkEpicForClose } from "./close-epic";
import {
  baseFetchOf,
  readPrFiles,
  readRepository,
  runGhOrExit,
  runOrExit,
  unfencedLines,
  verdictSectionOf,
} from "./door-helpers";

interface Closed {
  body: string;
  mergeCommit?: { oid: string };
  number: number;
}

const closureWarnings = (
  { issues, merged }: { issues: Closed[]; merged: Closed[] },
  retiringEntries: RetiringEntry[],
  search: (args: string[]) => GrepResult,
  files: (pr: number, oid?: string) => string[]
): string[] => {
  const warnings = issues.flatMap(({ body, number }: Closed): string[] => {
    const errors = checkEpicForClose({
      body,
      issueNumber: number,
      retiringEntries,
      search,
    });
    return errors.map((error: string): string => `Issue #${number} · ${error}`);
  });
  for (const pr of merged) {
    const { verdict } = verdictSectionOf(unfencedLines(pr.body));
    if (
      !(
        verdict.some(
          ({ text }: { text: string }): boolean => text.trim() !== ""
        ) || isNonProductionOnly(files(pr.number, pr.mergeCommit?.oid))
      )
    ) {
      warnings.push(`PR #${pr.number} · missing debt verdict`);
    }
  }
  return warnings;
};

const DAYS = 14;
const LIMIT = 1000;
const readClosed = (kind: "issue" | "pr", since: string): Closed[] => {
  const state = kind === "issue" ? "closed" : "merged";
  const rows: Closed[] = JSON.parse(
    runGhOrExit([
      kind,
      "list",
      "--state",
      state,
      "--search",
      `${state}:>=${since}`,
      "--limit",
      String(LIMIT),
      "--json",
      kind === "issue" ? "number,body" : "number,body,mergeCommit",
    ])
  );
  if (rows.length >= LIMIT) {
    throw new Error(`Incomplete ${kind} history at the GitHub search limit`);
  }
  return rows;
};

// A local production path is sufficient evidence. For an apparent tooling-only
// merge, verify the whole PR (including renames and rebased commits) with GitHub.
const readPaths = (repo: string, pr: number, oid?: string): string[] => {
  if (oid !== undefined) {
    const diff = git(".", [
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      `${oid}^1`,
      oid,
      "--",
    ]);
    if (diff.exitCode === 0) {
      const paths = diff.stdout.toString().split("\0").filter(Boolean);
      if (paths.length > 0 && !isNonProductionOnly(paths)) {
        return paths;
      }
    }
  }
  return readPrFiles(pr, repo);
};

if (import.meta.main) {
  runOrExit(baseFetchOf("main"));
  const repo = readRepository();
  const since = iso(realTime() - DAYS * DAY);
  const warnings = closureWarnings(
    { issues: readClosed("issue", since), merged: readClosed("pr", since) },
    parseRetiringList(readRetiringAt("origin/main")),
    (args: string[]): GrepResult => runGitGrep(args, { ref: "origin/main" }),
    (pr: number, oid?: string): string[] => readPaths(repo, pr, oid)
  );
  await Bun.write(
    Bun.stdout,
    [
      `Closure checks since ${since} · ${warnings.length} warnings`,
      ...warnings,
      "",
    ].join("\n")
  );
}

export { closureWarnings };
