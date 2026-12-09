import process from "node:process";
import { readGhJson, reportGateResult, runGh } from "./gh-gate";
import { labelOf, type RetiringEntry, readRetiringList } from "./retiring";

export interface MustBeEmptyQuery {
  paths: string[];
  pattern: string;
}

export interface SearchResult {
  error?: string;
  matches: string[];
}

export interface EpicCloseInput {
  body: string;
  issueNumber: number;
  retiringEntries: RetiringEntry[];
  search: (query: MustBeEmptyQuery) => SearchResult;
}

const CODE_FENCE_OPEN = /^\s*```([^\s`]*)/;
const CODE_FENCE_CLOSE = /^\s*```\s*$/;
const UNTICKED_BOX = /^\s*(?:[-*+]|\d+\.)\s+\[ \]\s*(.*)$/;
const MUST_BE_EMPTY_LABEL = /\bmust be empty\b/i;
const MUST_BE_EMPTY_FENCE = /^must-be-empty$/i;
const WHITESPACE = /\s+/;
const NON_DIGIT = /^\d+$/;
const LEADING_HASH = /^#/;

export function findUntickedCheckboxes(
  body: string
): { line: number; text: string }[] {
  const unticked: { line: number; text: string }[] = [];
  const lines = body.split("\n");
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (inFence) {
      inFence = !CODE_FENCE_CLOSE.test(line);
      continue;
    }
    if (CODE_FENCE_OPEN.test(line)) {
      inFence = true;
      continue;
    }
    const match = UNTICKED_BOX.exec(line);
    if (match) {
      unticked.push({ line: i + 1, text: (match[1] ?? "").trim() });
    }
  }
  return unticked;
}

function parseQueryLine(raw: string): MustBeEmptyQuery | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("#")) {
    return null;
  }
  const sep = trimmed.indexOf(" -- ");
  if (sep === -1) {
    return { paths: [], pattern: trimmed };
  }
  const pattern = trimmed.slice(0, sep).trim();
  const paths = trimmed
    .slice(sep + 4)
    .trim()
    .split(WHITESPACE)
    .filter(Boolean);
  return pattern ? { paths, pattern } : null;
}

interface FenceState {
  collect: boolean;
  expectFence: boolean;
  inFence: boolean;
}

function stepFenceLine(
  line: string,
  state: FenceState,
  queries: MustBeEmptyQuery[]
) {
  if (state.inFence) {
    if (CODE_FENCE_CLOSE.test(line)) {
      state.inFence = false;
      state.collect = false;
      state.expectFence = false;
      return;
    }
    const parsed = state.collect ? parseQueryLine(line) : null;
    if (parsed) {
      queries.push(parsed);
    }
    return;
  }
  const open = CODE_FENCE_OPEN.exec(line);
  if (open) {
    state.inFence = true;
    state.collect =
      state.expectFence || MUST_BE_EMPTY_FENCE.test(open[1] ?? "");
    return;
  }
  if (MUST_BE_EMPTY_LABEL.test(line)) {
    state.expectFence = true;
  } else if (line.trim() !== "") {
    state.expectFence = false;
  }
}

export function parseMustBeEmptyPatterns(body: string): MustBeEmptyQuery[] {
  const queries: MustBeEmptyQuery[] = [];
  const state: FenceState = {
    collect: false,
    expectFence: false,
    inFence: false,
  };
  for (const line of body.split("\n")) {
    stepFenceLine(line, state, queries);
  }
  return queries;
}

export function searchGitRef(
  query: MustBeEmptyQuery,
  ref = "origin/main",
  cwd?: string
): SearchResult {
  const args = ["grep", "-n", "-P", "-e", query.pattern, ref];
  if (query.paths.length > 0) {
    args.push("--", ...query.paths);
  }
  const proc = Bun.spawnSync(["git", ...args], {
    cwd,
    stderr: "pipe",
    stdout: "pipe",
  });
  if (proc.exitCode === 1) {
    return { matches: [] };
  }
  if (proc.exitCode !== 0) {
    return {
      error:
        proc.stderr.toString().trim() || `git grep failed (${proc.exitCode})`,
      matches: [],
    };
  }
  const matches = proc.stdout
    .toString()
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return { matches };
}

export function checkEpicForClose({
  body,
  issueNumber,
  retiringEntries,
  search,
}: EpicCloseInput): string[] {
  const errors: string[] = [];
  for (const box of findUntickedCheckboxes(body)) {
    errors.push(`unticked checkbox at line ${box.line}: ${box.text}`);
  }
  for (const query of parseMustBeEmptyPatterns(body)) {
    const result = search(query);
    if (result.error) {
      errors.push(
        `must-be-empty search "${query.pattern}" errored: ${result.error}`
      );
    } else if (result.matches.length > 0) {
      const sample = result.matches.slice(0, 5).join("; ");
      errors.push(
        `must-be-empty search "${query.pattern}" still has ${result.matches.length} match(es): ${sample}`
      );
    }
  }
  for (const entry of retiringEntries) {
    if (entry.issue === issueNumber && entry.max > 0) {
      errors.push(
        `retiring.json still has ${labelOf(entry)} at max ${entry.max} for #${issueNumber}`
      );
    }
  }
  return errors;
}

function parseCliArgs(argv: string[]) {
  let issue = "";
  let comment: string | undefined;
  let checkOnly = false;
  let noFetch = false;
  let ref = "origin/main";

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--check-only") {
      checkOnly = true;
    } else if (arg === "--no-fetch") {
      noFetch = true;
    } else if (arg === "--comment" && argv[i + 1]) {
      comment = argv[i + 1];
      i += 1;
    } else if (arg === "--ref" && argv[i + 1]) {
      ref = argv[i + 1] ?? ref;
      i += 1;
    } else if (!(arg.startsWith("-") || issue)) {
      issue = arg.replace(LEADING_HASH, "");
    }
  }
  return { checkOnly, comment, issue, noFetch, ref };
}

function fetchOriginMain() {
  const fetched = Bun.spawnSync(["git", "fetch", "-q", "origin", "main"], {
    stderr: "pipe",
    stdout: "pipe",
  });
  if (fetched.exitCode !== 0) {
    console.error(
      fetched.stderr.toString().trim() || "git fetch origin main failed"
    );
    process.exit(1);
  }
}

function main() {
  const { checkOnly, comment, issue, noFetch, ref } = parseCliArgs(
    process.argv.slice(2)
  );
  if (!(issue && NON_DIGIT.test(issue))) {
    console.error(
      "Usage: tools/close-epic.sh <issue-number> [--comment <text>] [--check-only] [--no-fetch] [--ref <ref>]"
    );
    process.exit(2);
  }
  if (!noFetch) {
    fetchOriginMain();
  }
  const data = readGhJson<{ body?: string; url?: string }>(
    ["issue", "view", issue, "--json", "body,state,title,url"],
    `issue view #${issue}`
  );
  const errors = checkEpicForClose({
    body: data.body ?? "",
    issueNumber: Number(issue),
    retiringEntries: readRetiringList(),
    search: (q) => searchGitRef(q, ref),
  });
  if (!reportGateResult("close", data.url || `#${issue}`, errors, checkOnly)) {
    return;
  }
  const closeArgs = ["issue", "close", issue];
  if (comment) {
    closeArgs.push("--comment", comment);
  }
  const closed = runGh(closeArgs);
  if (closed.exitCode !== 0) {
    console.error(
      closed.stderr.toString().trim() || `gh issue close #${issue} failed`
    );
    process.exit(closed.exitCode || 1);
  }
  console.log(closed.stdout.toString().trim() || `Closed #${issue}`);
}

if (import.meta.main) {
  main();
}
