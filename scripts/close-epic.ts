import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import {
  PIPE,
  parseRetiringList,
  patternOf,
  type RetiringEntry,
  type RgResult,
  runOrExit,
  runRg,
  trackedFilesOf,
  unfencedLines,
} from "./retiring";

export interface EpicCloseInput {
  body: string;
  issueNumber: number;
  retiringEntries: RetiringEntry[];
  search: (args: string[]) => RgResult;
}

const UNTICKED_BOX = /^\s*(?:[-*+]|\d+\.)\s+\[ \]\s*(.*)$/;
const DIGITS = /^\d+$/;
const LEADING_HASH = /^#/;

export function findUntickedCheckboxes(body: string) {
  const unticked: { line: number; text: string }[] = [];
  for (const { line, text } of unfencedLines(body)) {
    const match = UNTICKED_BOX.exec(text);
    if (match) {
      unticked.push({ line, text: (match[1] ?? "").trim() });
    }
  }
  return unticked;
}

export function checkEpicForClose({
  body,
  issueNumber,
  retiringEntries,
  search,
}: EpicCloseInput): string[] {
  const errors = findUntickedCheckboxes(body).map(
    (box) => `unticked checkbox at line ${box.line}: ${box.text}`
  );
  for (const entry of retiringEntries) {
    if (entry.issue !== issueNumber) {
      continue;
    }
    const pattern = patternOf(entry.args);
    const { error, matches } = search(entry.args);
    if (error) {
      errors.push(`retiring search \`${pattern}\` errored: ${error}`);
    } else if (matches.length > 0) {
      errors.push(
        `retiring search \`${pattern}\` still has ${matches.length} hit(s)`
      );
    }
  }
  return errors;
}

function withOriginMainWorktree<T>(fn: (dir: string) => T): T {
  const tmp = mkdtempSync(join(tmpdir(), "life-close-epic-"));
  const add = Bun.spawnSync(
    ["git", "worktree", "add", "--detach", tmp, "origin/main"],
    PIPE
  );
  if (add.exitCode !== 0) {
    rmSync(tmp, { force: true, recursive: true });
    throw new Error(
      add.stderr.toString().trim() || "git worktree add origin/main failed"
    );
  }
  try {
    return fn(tmp);
  } finally {
    Bun.spawnSync(["git", "worktree", "remove", "--force", tmp], PIPE);
    rmSync(tmp, { force: true, recursive: true });
  }
}

function main() {
  const argv = process.argv.slice(2);
  const checkOnly = argv.includes("--check-only");
  const noFetch = argv.includes("--no-fetch");
  const commentIdx = argv.indexOf("--comment");
  const comment = commentIdx >= 0 ? argv[commentIdx + 1] : undefined;
  const rawIssue = argv.find(
    (a, i) => !a.startsWith("-") && (commentIdx < 0 || i !== commentIdx + 1)
  );
  const issue = (rawIssue ?? "").replace(LEADING_HASH, "");
  if (!(issue && DIGITS.test(issue))) {
    console.error(
      "Usage: tools/close-epic.sh <issue-number> [--comment <text>] [--check-only] [--no-fetch]"
    );
    process.exit(2);
  }
  if (!noFetch) {
    runOrExit(["git", "fetch", "-q", "origin", "main"]);
  }
  const data = JSON.parse(
    runOrExit(["gh", "issue", "view", issue, "--json", "body,url"])
  ) as { body?: string; url?: string };
  const retiringEntries = parseRetiringList(
    runOrExit(["git", "show", "origin/main:scripts/retiring.json"]),
    "origin/main:scripts/retiring.json"
  );
  const errors = withOriginMainWorktree((dir) => {
    const tracked = trackedFilesOf(dir);
    return checkEpicForClose({
      body: data.body ?? "",
      issueNumber: Number(issue),
      retiringEntries,
      search: (args) => runRg(args, dir, tracked),
    });
  });
  const label = data.url || `#${issue}`;
  if (errors.length > 0) {
    console.error(`Refusing to close ${label}:`);
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  if (checkOnly) {
    console.log(`OK: ${label} passes close checks`);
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
