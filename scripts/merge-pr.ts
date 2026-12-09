import process from "node:process";
import { isDesignOnly } from "./check-scope";
import { ghEnv, readGhJson, runGh } from "./gh-gate";

export interface PrMergeInput {
  body: string;
  files: string[];
  headRefOid: string;
  isOpenIssue: (id: string) => boolean;
}

const VERDICT_HEADING = /^##\s+Debt verdict\b[^\n]*$/im;
const NEXT_H2 = /^##\s+/m;
const VERDICT_LINE = /^Verdict:\s*(debt reduced|debt added)\b/im;
const HEAD_LINE = /^Head:\s*([0-9a-f]{7,40})\b/im;
const PARENT_EPIC = /\bPart of\s+#(\d+)\b/gi;
const ISSUE_REF = /#(\d+)\b/g;
const CODE_FENCE = /^\s*```/;
const HEADING = /^\s*#{1,6}\s/;
const INLINE_CODE = /`[^`]*`/g;
const DEFERRAL_LINE =
  /\b(?:follow-?ups?(?:\s*[:(]|\s+(?:pr|issue|task|work|ticket|cleanup|tracked|filed|needed|remaining|left)\b)|(?:in|as|for)\s+(?:a\s+)?(?:[\w-]+\s+)?follow-?up\b|deferred(?!\s+pins?\b)|out of (?:this )?(?:brief's )?scope|left undone|not done|leftovers?(?:\s*[:(]|\s+(?:to|for|work|items?|tasks?)\b))/i;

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

function checkDeferrals(
  body: string,
  isOpenIssue: (id: string) => boolean
): string[] {
  const parentEpics = new Set(
    [...body.matchAll(PARENT_EPIC)].map((m) => m[1] ?? "")
  );
  const errors: string[] = [];
  const lines = body.replaceAll("\r\n", "\n").split("\n");
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (CODE_FENCE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || HEADING.test(line)) {
      continue;
    }
    const stripped = line.replace(INLINE_CODE, "");
    if (!DEFERRAL_LINE.test(stripped)) {
      continue;
    }
    const refs = [...stripped.matchAll(ISSUE_REF)]
      .map((m) => m[1] ?? "")
      .filter((id) => id && !parentEpics.has(id));
    if (refs.length === 0) {
      errors.push(
        `line ${i + 1} defers work without a tracking issue (#N): ${line.trim()}`
      );
      continue;
    }
    for (const id of refs) {
      if (!isOpenIssue(id)) {
        errors.push(
          `line ${i + 1} cites #${id} which is not an open issue: ${line.trim()}`
        );
      }
    }
  }
  return errors;
}

export function checkPrForMerge({
  body,
  files,
  headRefOid,
  isOpenIssue,
}: PrMergeInput): string[] {
  const errors = isDesignOnly(files) ? [] : checkVerdict(body, headRefOid);
  errors.push(...checkDeferrals(body, isOpenIssue));
  return errors;
}

function readPrFiles(prNumber: number): string[] {
  const res = runGh([
    "api",
    "--paginate",
    `repos/{owner}/{repo}/pulls/${prNumber}/files`,
    "--jq",
    ".[].filename",
  ]);
  if (res.exitCode !== 0) {
    console.error(
      res.stderr.toString().trim() || `gh api pulls/${prNumber}/files failed`
    );
    process.exit(res.exitCode || 1);
  }
  return res.stdout
    .toString()
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

function makeIssueOpenChecker(): (id: string) => boolean {
  const cache = new Map<string, boolean>();
  return (id: string) => {
    const cached = cache.get(id);
    if (cached !== undefined) {
      return cached;
    }
    const res = runGh(["issue", "view", id, "--json", "state"]);
    let open = false;
    if (res.exitCode === 0) {
      try {
        const parsed = JSON.parse(res.stdout.toString()) as { state?: string };
        open = parsed.state === "OPEN";
      } catch {
        open = false;
      }
    }
    cache.set(id, open);
    return open;
  };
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
    headRefOid?: string;
    number?: number;
    url?: string;
  }>(
    ["pr", "view", pr, "--json", "body,headRefOid,number,state,url"],
    `pr view ${pr}`
  );
  if (!(data.number && data.headRefOid)) {
    console.error(`gh pr view ${pr} returned no PR number or headRefOid`);
    process.exit(1);
  }
  const errors = checkPrForMerge({
    body: data.body ?? "",
    files: readPrFiles(data.number),
    headRefOid: data.headRefOid,
    isOpenIssue: makeIssueOpenChecker(),
  });
  const label = data.url || pr;
  if (errors.length > 0) {
    console.error(`Refusing to merge ${label}:`);
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  if (checkOnly) {
    console.log(`OK: ${label} passes merge checks`);
    return;
  }
  const merge = Bun.spawnSync(
    [
      "gh",
      "pr",
      "merge",
      pr,
      "--match-head-commit",
      data.headRefOid,
      ...mergeArgs,
    ],
    {
      env: ghEnv(),
      stdio: ["inherit", "inherit", "inherit"],
    }
  );
  process.exit(merge.exitCode);
}

if (import.meta.main) {
  main();
}
