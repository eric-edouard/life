import process from "node:process";

import { z } from "zod";

import type { GrepResult, RetiringEntry } from "../gates/retiring";
import {
  parseRetiringList,
  patternOf,
  readRetiringAt,
  runGitGrep,
} from "../gates/retiring";
import { parseScriptArgs } from "../shared/script-cli";
import { closureEvidenceOf, evidenceReaderOf } from "./closure-evidence";
import {
  baseFetchOf,
  findUntickedCheckboxes,
  readRepository,
  reportDoorResult,
  runOrExit,
} from "./door-helpers";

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
    if (error !== undefined && error !== "") {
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
  const usage =
    "Usage: tools/close-epic.sh <issue-number> [--comment <text>] [--check-only]";
  const parsed = parseScriptArgs({
    allowPositionals: true,
    options: {
      "check-only": { type: "boolean" },
      comment: { type: "string" },
    },
    usage,
  });
  const checkOnly = Boolean(parsed.values["check-only"]);
  const { comment } = parsed.values;
  const [raw, ...extra] = parsed.positionals;
  const issue = (raw ?? "").replace(LEADING_HASH, "");
  if (
    !(issue && DIGITS.test(issue)) ||
    extra.length > 0 ||
    (comment !== undefined && (!comment || comment.startsWith("--")))
  ) {
    process.stderr.write(`${usage}\n`);
    process.exit(2);
  }
  runOrExit(baseFetchOf("main"));
  const { body = "", url } = z
    .object({ body: z.string().optional(), url: z.string().optional() })
    .parse(
      JSON.parse(
        runOrExit(["gh", "issue", "view", issue, "--json", "body,url"])
      )
    );
  const issueLabel = url !== undefined && url !== "" ? url : `#${issue}`;
  let retiringEntries: RetiringEntry[];
  try {
    retiringEntries = parseRetiringList(readRetiringAt("origin/main"));
  } catch (error) {
    reportDoorResult(
      "close",
      issueLabel,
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
  if (reportDoorResult("close", issueLabel, errors, checkOnly)) {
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
  process.stdout.write(
    `${runOrExit(closeArgs).trim() || `Closed #${issue}`}\n`
  );
}

if (import.meta.main) {
  main();
}
