import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { readGhJson, runGh } from "./gh-gate";
import {
  type RetiringEntry,
  type RgResult,
  readRetiringList,
  runRgLine,
} from "./retiring";

export interface EpicCloseInput {
  body: string;
  issueNumber: number;
  retiringEntries: RetiringEntry[];
  search: (rgLine: string) => RgResult;
}

const CODE_FENCE_OPEN = /^\s*```/;
const CODE_FENCE_CLOSE = /^\s*```\s*$/;
const UNTICKED_BOX = /^\s*(?:[-*+]|\d+\.)\s+\[ \]\s*(.*)$/;
const MUST_BE_EMPTY_BLOCK =
  /^#{1,6}\s+[^\n]*\bmust be empty\b[^\n]*\n(?:[ \t]*\n)*```[^\n]*\n([\s\S]*?)^```[ \t]*$/gim;
const NON_DIGIT = /^\d+$/;
const LEADING_HASH = /^#/;

export function findUntickedCheckboxes(
  body: string
): { line: number; text: string }[] {
  const unticked: { line: number; text: string }[] = [];
  let inFence = false;
  for (const [index, line] of body
    .replaceAll("\r\n", "\n")
    .split("\n")
    .entries()) {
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
      unticked.push({ line: index + 1, text: (match[1] ?? "").trim() });
    }
  }
  return unticked;
}

export function parseMustBeEmptyLines(body: string): string[] {
  const normalized = body.replaceAll("\r\n", "\n");
  const lines: string[] = [];
  for (const match of normalized.matchAll(MUST_BE_EMPTY_BLOCK)) {
    for (const raw of (match[1] ?? "").split("\n")) {
      const trimmed = raw.trim();
      if (trimmed && !trimmed.startsWith("#")) {
        lines.push(trimmed);
      }
    }
  }
  return lines;
}

export function withOriginMainWorktree<T>(fn: (dir: string) => T): T {
  const tmp = mkdtempSync(join(tmpdir(), "life-close-epic-"));
  const add = Bun.spawnSync(
    ["git", "worktree", "add", "--detach", tmp, "origin/main"],
    { stderr: "pipe", stdout: "pipe" }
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
    Bun.spawnSync(["git", "worktree", "remove", "--force", tmp], {
      stderr: "pipe",
      stdout: "pipe",
    });
    rmSync(tmp, { force: true, recursive: true });
  }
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
  for (const rgLine of parseMustBeEmptyLines(body)) {
    const result = search(rgLine);
    if (result.error) {
      errors.push(
        `must-be-empty search \`${rgLine}\` errored: ${result.error}`
      );
    } else if (result.matches.length > 0) {
      errors.push(
        `must-be-empty search \`${rgLine}\` still has ${result.matches.length} hit(s)`
      );
    }
  }
  for (const entry of retiringEntries) {
    if (entry.issue === issueNumber && entry.max > 0) {
      errors.push(
        `retiring.json still has \`${entry.rg}\` at max ${entry.max} for #${issueNumber}`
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

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--check-only") {
      checkOnly = true;
    } else if (arg === "--no-fetch") {
      noFetch = true;
    } else if (arg === "--comment" && argv[i + 1]) {
      comment = argv[i + 1];
      i += 1;
    } else if (!(arg.startsWith("-") || issue)) {
      issue = arg.replace(LEADING_HASH, "");
    }
  }
  return { checkOnly, comment, issue, noFetch };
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
  const { checkOnly, comment, issue, noFetch } = parseCliArgs(
    process.argv.slice(2)
  );
  if (!(issue && NON_DIGIT.test(issue))) {
    console.error(
      "Usage: tools/close-epic.sh <issue-number> [--comment <text>] [--check-only] [--no-fetch]"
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
  const errors = withOriginMainWorktree((dir) =>
    checkEpicForClose({
      body: data.body ?? "",
      issueNumber: Number(issue),
      retiringEntries: readRetiringList(),
      search: (line) => runRgLine(line, dir),
    })
  );
  const label = data.url || `#${issue}`;
  if (errors.length > 0) {
    console.error(
      [`Refusing to close ${label}:`, ...errors.map((e) => `  - ${e}`)].join(
        "\n"
      )
    );
    process.exit(1);
  }
  if (checkOnly) {
    console.log(`OK: ${label} passes close checks`);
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
