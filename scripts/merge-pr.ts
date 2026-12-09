import process from "node:process";
import { isDesignFile } from "./check-scope";
import { ghEnv, readGhJson, reportGateResult } from "./gh-gate";

export interface PrMergeInput {
  body: string;
  files: string[];
  headRefOid: string;
}

const VERDICT_HEADING = /^##\s+Debt verdict\b[^\n]*$/im;
const NEXT_H2 = /^##\s+/m;
const VERDICT_LINE = /^Verdict:\s*(debt reduced|debt added)\b/im;
const HEAD_LINE = /^Head:\s*([0-9a-f]{7,40})\b/im;
const PARENT_EPIC = /\bPart of\s+#(\d+)\b/gi;
const ISSUE_REF = /#(\d+)\b/g;
const CODE_FENCE = /^\s*```/;
const DEFERRAL_LINE =
  /\b(?:follow-?ups?|deferred|later|out of (?:this )?(?:brief'?s )?scope|left undone|leftovers?)\b/i;

function extractVerdictSection(body: string): string | null {
  const match = VERDICT_HEADING.exec(body);
  if (!match) {
    return null;
  }
  const rest = body.slice(match.index + match[0].length);
  const next = NEXT_H2.exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

function checkVerdict(body: string, headRefOid: string): string[] {
  const section = extractVerdictSection(body);
  if (section === null) {
    return ["missing ## Debt verdict section in PR body"];
  }
  const errors: string[] = [];
  if (!VERDICT_LINE.test(section)) {
    errors.push(
      "## Debt verdict must contain `Verdict: debt reduced` or `Verdict: debt added`"
    );
  }
  const headMatch = HEAD_LINE.exec(section);
  if (!headMatch?.[1]) {
    errors.push(
      "## Debt verdict must contain `Head: <sha>` for the PR's current head commit"
    );
  } else if (!headRefOid.toLowerCase().startsWith(headMatch[1].toLowerCase())) {
    errors.push(
      `## Debt verdict Head (${headMatch[1]}) does not match PR head (${headRefOid.slice(0, 12)})`
    );
  }
  return errors;
}

function checkDeferrals(body: string): string[] {
  const parentEpics = new Set(
    [...body.matchAll(PARENT_EPIC)].map((m) => m[1] ?? "")
  );
  const errors: string[] = [];
  const lines = body.split("\n");
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (CODE_FENCE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !DEFERRAL_LINE.test(line)) {
      continue;
    }
    const refs = [...line.matchAll(ISSUE_REF)]
      .map((m) => m[1] ?? "")
      .filter((id) => id && !parentEpics.has(id));
    if (refs.length === 0) {
      errors.push(
        `line ${i + 1} defers work without a tracking issue (#N): ${line.trim()}`
      );
    }
  }
  return errors;
}

export function checkPrForMerge({
  body,
  files,
  headRefOid,
}: PrMergeInput): string[] {
  const isDesignOnly = files.length > 0 && files.every(isDesignFile);
  const errors = isDesignOnly ? [] : checkVerdict(body, headRefOid);
  errors.push(...checkDeferrals(body));
  return errors;
}

function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes("--check-only");
  const [pr, ...mergeArgs] = args.filter((a) => a !== "--check-only");
  if (!pr || pr.startsWith("-")) {
    console.error(
      "Usage: tools/merge-pr.sh <pr> [--check-only] [gh merge args...]"
    );
    process.exit(2);
  }
  const data = readGhJson<{
    body?: string;
    files?: { path: string }[];
    headRefOid?: string;
    url?: string;
  }>(
    ["pr", "view", pr, "--json", "body,headRefOid,files,state,url"],
    `pr view ${pr}`
  );
  const errors = checkPrForMerge({
    body: data.body ?? "",
    files: (data.files ?? []).map((f) => f.path),
    headRefOid: data.headRefOid ?? "",
  });
  if (!reportGateResult("merge", data.url || pr, errors, checkOnly)) {
    return;
  }
  const merge = Bun.spawnSync(["gh", "pr", "merge", pr, ...mergeArgs], {
    env: ghEnv(),
    stdio: ["inherit", "inherit", "inherit"],
  });
  process.exit(merge.exitCode);
}

if (import.meta.main) {
  main();
}
