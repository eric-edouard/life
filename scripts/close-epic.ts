import process from "node:process";
import { closureEvidenceOf, evidenceReaderOf } from "./closure-evidence";
import {
  findUntickedCheckboxes,
  readRepository,
  reportDoorResult,
  runOrExit,
} from "./door-helpers";
import {
  type GrepResult,
  parseRetiringList,
  patternOf,
  type RetiringEntry,
  readRetiringAt,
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
  const commentIdx = argv.indexOf("--comment");
  const comment = commentIdx >= 0 ? argv[commentIdx + 1] : undefined;
  const raw = argv.find(
    (a, i) => !a.startsWith("-") && (commentIdx < 0 || i !== commentIdx + 1)
  );
  const issue = (raw ?? "").replace(LEADING_HASH, "");
  const allowed = argv.filter(
    (a, i) =>
      a !== "--check-only" &&
      a !== "--comment" &&
      (commentIdx < 0 || i !== commentIdx + 1) &&
      a !== raw
  );
  if (
    !(issue && DIGITS.test(issue)) ||
    allowed.length > 0 ||
    (commentIdx >= 0 && (!comment || comment.startsWith("--")))
  ) {
    console.error(
      "Usage: tools/close-epic.sh <issue-number> [--comment <text>] [--check-only]"
    );
    process.exit(2);
  }
  runOrExit(["git", "fetch", "-q", "origin", "main:refs/remotes/origin/main"]);
  const { body = "", url } = JSON.parse(
    runOrExit(["gh", "issue", "view", issue, "--json", "body,url"])
  ) as { body?: string; url?: string };
  let retiringEntries: RetiringEntry[];
  try {
    retiringEntries = parseRetiringList(readRetiringAt("origin/main"));
  } catch (error) {
    reportDoorResult(
      "close",
      url || `#${issue}`,
      [error instanceof Error ? error.message : String(error)],
      false
    );
    return;
  }
  const repository = readRepository();
  const evidence = closureEvidenceOf(body, evidenceReaderOf(repository, issue));
  const errors = [
    ...evidence.errors,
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
    "--comment",
    [evidence.comment, comment].filter(Boolean).join("\n\n"),
  ];
  console.log(runOrExit(closeArgs).trim() || `Closed #${issue}`);
}

if (import.meta.main) {
  main();
}
