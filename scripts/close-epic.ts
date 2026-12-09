import process from "node:process";
import {
  findUntickedCheckboxes,
  PIPE,
  reportDoorResult,
  runOrExit,
} from "./door-helpers";
import {
  type GrepResult,
  parseRetiringList,
  patternOf,
  type RetiringEntry,
  runGitGrep,
} from "./retiring";

export interface EpicCloseInput {
  body: string;
  issueNumber: number;
  retiringEntries: RetiringEntry[];
  search: (args: string[]) => GrepResult;
}

const DIGITS = /^\d+$/;
const LEADING_HASH = /^#/;

export function checkEpicForClose({
  body,
  issueNumber,
  retiringEntries,
  search,
}: EpicCloseInput): string[] {
  const errors = findUntickedCheckboxes(body).map(
    (b) => `unticked checkbox at line ${b.line}: ${b.text}`
  );
  for (const e of retiringEntries) {
    if (e.issue !== issueNumber) {
      continue;
    }
    const pat = patternOf(e.args);
    const { error, matches } = search(e.args);
    if (error) {
      errors.push(`retiring search \`${pat}\` errored: ${error}`);
    } else if (matches.length > 0) {
      errors.push(
        `retiring search \`${pat}\` still has ${matches.length} hit(s)`
      );
    }
  }
  return errors;
}

function main() {
  const argv = process.argv.slice(2);
  const checkOnly = argv.includes("--check-only");
  const noFetch = argv.includes("--no-fetch");
  const commentIdx = argv.indexOf("--comment");
  const comment = commentIdx >= 0 ? argv[commentIdx + 1] : undefined;
  const raw = argv.find(
    (a, i) => !a.startsWith("-") && (commentIdx < 0 || i !== commentIdx + 1)
  );
  const issue = (raw ?? "").replace(LEADING_HASH, "");
  if (!(issue && DIGITS.test(issue))) {
    console.error(
      "Usage: tools/close-epic.sh <issue-number> [--comment <text>] [--check-only] [--no-fetch]"
    );
    process.exit(2);
  }
  if (noFetch && !checkOnly) {
    console.error("--no-fetch is only allowed with --check-only");
    process.exit(2);
  }
  if (!noFetch) {
    runOrExit(["git", "fetch", "-q", "origin", "main"]);
  }
  const { body = "", url } = JSON.parse(
    runOrExit(["gh", "issue", "view", issue, "--json", "body,url"])
  ) as { body?: string; url?: string };
  const shown = Bun.spawnSync(
    ["git", "show", "origin/main:scripts/retiring.json"],
    PIPE
  );
  const retiringEntries =
    shown.exitCode === 0
      ? parseRetiringList(
          shown.stdout.toString(),
          "origin/main:scripts/retiring.json"
        )
      : [];
  const errors = [
    ...(shown.exitCode === 0
      ? []
      : ["scripts/retiring.json is not on origin/main yet"]),
    ...checkEpicForClose({
      body,
      issueNumber: Number(issue),
      retiringEntries,
      search: (args) => runGitGrep(args, { ref: "origin/main" }),
    }),
  ];
  if (reportDoorResult("close", url || `#${issue}`, errors, checkOnly)) {
    return;
  }
  const closeArgs = [
    "gh",
    "issue",
    "close",
    issue,
    ...(comment ? ["--comment", comment] : []),
  ];
  console.log(runOrExit(closeArgs).trim() || `Closed #${issue}`);
}

if (import.meta.main) {
  main();
}
