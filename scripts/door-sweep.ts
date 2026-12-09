import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDesignOnly } from "./check-scope";
import { checkEpicForClose } from "./close-epic";
import { runOrExit } from "./door-helpers";
import {
  type GrepResult,
  parseRetiringList,
  type RetiringEntry,
  readRetiringAt,
  runGitGrep,
} from "./retiring";

const SECTION = /^##\s/;
const MUST_EMPTY = /^##\s+Must be empty\b/i;
const GREP_COMMAND = /^\s*`?git grep\s+(.+?)`?\s*$/;
const SHELL_WORD = /'[^']*'|"[^"\n]*"|[^\s]+/g;
const QUOTES = /^(['"])(.*)\1$/;
const VERDICT = /^##\s+Debt verdict\b/im;

export const sweepSince = (now = Date.now()) =>
  new Date(
    Math.max(Date.parse("2026-12-09T00:00:00Z"), now - 14 * 86_400_000)
  ).toISOString();

// Interpret only git-grep arguments, never execute shell content from an issue.
export function mustBeEmptyArgsOf(body: string): {
  args: string[][];
  errors: string[];
} {
  const args: string[][] = [];
  const errors: string[] = [];
  let inSection = false;
  for (const line of body.split("\n")) {
    if (SECTION.test(line)) {
      inSection = MUST_EMPTY.test(line);
    }
    if (!inSection) {
      continue;
    }
    const command = GREP_COMMAND.exec(line)?.[1];
    if (!command) {
      continue;
    }
    const tokens = command.match(SHELL_WORD) ?? [];
    const words = tokens.map((t) => t.replace(QUOTES, "$2"));
    const patternIndex = words.findIndex((w) => !w.startsWith("-"));
    const options = words.slice(0, patternIndex);
    if (
      patternIndex < 0 ||
      options.some((w) => !["-P", "-n", "-l", "-i", "-w", "-e"].includes(w)) ||
      words.some((w) => ["|", "||", "&&", ";"].includes(w))
    ) {
      errors.push(`unsupported Must be empty search: ${line.trim()}`);
      continue;
    }
    args.push([
      ...options.filter((w) => !["-P", "-n", "-e"].includes(w)),
      ...words
        .slice(patternIndex)
        .filter((w) => w !== "--" && w !== "origin/main"),
    ]);
  }
  return { args, errors };
}

export function inspectClosedIssue(input: {
  body: string;
  issueNumber: number;
  stateReason: string;
  retiringEntries: RetiringEntry[];
  search: (args: string[]) => GrepResult;
}): { errors: string[]; reopen: boolean } {
  const extra = mustBeEmptyArgsOf(input.body);
  const errors = [
    ...extra.errors,
    ...checkEpicForClose({
      ...input,
      retiringEntries: [
        ...input.retiringEntries,
        ...extra.args.map((args) => ({
          args,
          issue: input.issueNumber,
          max: 0,
        })),
      ],
    }),
  ];
  const hasIncompleteWork = errors.some(
    (e) => e.startsWith("unticked checkbox") || e.includes("still has ")
  );
  return {
    errors,
    reopen:
      input.stateReason.toUpperCase() === "COMPLETED" && hasIncompleteWork,
  };
}

export function shouldReportMergedPr(
  pr: { number: number; body: string; files: string[] },
  reported: Set<number>
): boolean {
  if (
    reported.has(pr.number) ||
    VERDICT.test(pr.body) ||
    isDesignOnly(pr.files)
  ) {
    return false;
  }
  reported.add(pr.number);
  return true;
}

interface SearchItem {
  body?: string;
  html_url: string;
  number: number;
  state_reason?: string;
}
function searchIssues(query: string): SearchItem[] {
  const pages = JSON.parse(
    runOrExit([
      "gh",
      "api",
      "--paginate",
      "--slurp",
      "search/issues",
      "--method",
      "GET",
      "-f",
      `q=${query}`,
      "-f",
      "per_page=100",
    ])
  ) as {
    total_count: number;
    incomplete_results: boolean;
    items: SearchItem[];
  }[];
  if (pages.some((p) => p.incomplete_results || p.total_count >= 1000)) {
    throw new Error(
      "door sweep search is incomplete; refusing to treat bounded results as complete"
    );
  }
  return pages.flatMap((p) => p.items);
}

function saveReportedPrs(path: string, reported: Set<number>) {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify([...reported]), { mode: 0o600 });
  renameSync(temporary, path);
}

function main() {
  runOrExit(["git", "fetch", "-q", "origin", "main:refs/remotes/origin/main"]);
  const entries = parseRetiringList(readRetiringAt("origin/main"));
  const repository = runOrExit([
    "gh",
    "repo",
    "view",
    "--json",
    "nameWithOwner",
    "--jq",
    ".nameWithOwner",
  ]).trim();
  const since = sweepSince();
  const cache = new Map<string, GrepResult>();
  const search = (args: string[]) => {
    const key = JSON.stringify(args);
    let result = cache.get(key);
    if (!result) {
      result = runGitGrep(args, { ref: "origin/main" });
      cache.set(key, result);
    }
    return result;
  };
  for (const issue of searchIssues(
    `repo:${repository} is:issue is:closed closed:>=${since}`
  )) {
    const stateReason =
      issue.state_reason ??
      JSON.parse(
        runOrExit([
          "gh",
          "issue",
          "view",
          String(issue.number),
          "--json",
          "stateReason",
        ])
      ).stateReason;
    const result = inspectClosedIssue({
      body: issue.body ?? "",
      issueNumber: issue.number,
      retiringEntries: entries,
      search,
      stateReason,
    });
    if (result.errors.length === 0) {
      continue;
    }
    console.log(
      `${result.reopen ? "Reopening" : "Closed issue needs review"}: ${issue.html_url}\n${result.errors.join("\n")}`
    );
    if (result.reopen) {
      runOrExit(["gh", "issue", "reopen", String(issue.number)]);
    }
  }
  const stateDir = process.env.LIFE_TOOLS_STATE || join(tmpdir(), "life-tools");
  mkdirSync(stateDir, { recursive: true });
  const stateFile = join(
    stateDir,
    `door-sweep-${repository.replaceAll("/", "-")}.json`
  );
  const reported = new Set<number>(
    existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : []
  );
  for (const pr of searchIssues(
    `repo:${repository} is:pr is:merged merged:>=${since}`
  )) {
    if (reported.has(pr.number) || VERDICT.test(pr.body ?? "")) {
      continue;
    }
    const files = runOrExit([
      "gh",
      "api",
      "--paginate",
      `repos/${repository}/pulls/${pr.number}/files`,
      "--jq",
      ".[] | .filename, (.previous_filename // empty)",
    ])
      .trim()
      .split("\n")
      .filter(Boolean);
    if (
      shouldReportMergedPr(
        { body: pr.body ?? "", files, number: pr.number },
        reported
      )
    ) {
      saveReportedPrs(stateFile, reported);
      console.log(`Merged without ## Debt verdict: ${pr.html_url}`);
    }
  }
}

if (import.meta.main) {
  main();
}
