import process from "node:process";
import { isDesignOnly } from "./check-scope";
import { checkRetiringDiff, PIPE, runOrExit, unfencedLines } from "./retiring";

export interface PrMergeInput {
  body: string;
  files: string[];
  headRefOid: string;
  isOpenIssue: (id: string) => boolean;
  retiring?: { base: string | null; head: string | null };
}

const field = (name: string, value: string) =>
  new RegExp(
    `^(?:[-*]\\s+)?(?:\\*\\*)?${name}(?:\\*\\*)?:(?:\\*\\*)?\\s*${value}`,
    "im"
  );

const VERDICT_HEADING = /^##\s+Debt verdict\b[^\n]*$/im;
const NEXT_H2 = /^##\s+(?!(?:Fix now|Track as debt issue)\b)/im;
const VERDICT_LINE = field("Verdict", "(debt reduced|debt added)\\b");
const HEAD_LINE = field("Head", "([0-9a-f]{7,40})\\b");
const REVIEWED_BY_LINE = field("Reviewed-by", "(\\S+/\\S+)");
const PLAN_LINE = field("Plan", "\\S");
const TRACKED_ISSUES_LINE =
  /^(?:[-*]\s+)?(?:\*\*)?Tracked issues(?:\*\*)?:(?:\*\*)?/i;
const PARENT_EPIC = /\b(?:Part of|Refs|Epic):?\s+#(\d+)\b/gi;
const ISSUE_REF = /#(\d+)\b/g;
const HEADING = /^\s*#{1,6}\s/;
const INLINE_CODE = /`[^`]*`/g;
const DEFERRAL_LINE =
  /\b(?:follow-?ups?(?:\s*[:(]|\s+(?:pr|issue|task|work|ticket|cleanup|tracked|filed|needed|remaining|left)\b)|(?:in|as|for)\s+(?:a\s+)?(?:[\w-]+\s+)?follow-?up\b|deferred(?!\s+pins?\b)|out of (?:this )?(?:brief'?s )?scope|left undone|not done|leftovers?(?:\s*[:(]|\s+(?:to|for|work|items?|tasks?)\b)|next steps?|waits on|kept on purpose until)/i;

function checkVerdict(body: string, headRefOid: string): string[] {
  const match = VERDICT_HEADING.exec(body);
  if (!match) {
    return ["missing ## Debt verdict section in PR body"];
  }
  const rest = body.slice(match.index + match[0].length);
  const next = NEXT_H2.exec(rest);
  const section = next ? rest.slice(0, next.index) : rest;
  const errors: string[] = [];
  if (!VERDICT_LINE.test(section)) {
    errors.push(
      "## Debt verdict must contain `Verdict: debt reduced` or `Verdict: debt added`"
    );
  }
  if (!REVIEWED_BY_LINE.test(section)) {
    errors.push(
      "## Debt verdict must contain `Reviewed-by: <provider>/<model>`"
    );
  }
  if (!PLAN_LINE.test(section)) {
    errors.push("## Debt verdict must contain `Plan:`");
  }
  const head = HEAD_LINE.exec(section)?.[1];
  if (!head) {
    errors.push(
      "## Debt verdict must contain `Head: <sha>` for the PR's current head commit"
    );
  } else if (!headRefOid.toLowerCase().startsWith(head.toLowerCase())) {
    errors.push(
      `## Debt verdict Head (${head}) does not match PR head (${headRefOid.slice(0, 12)})`
    );
  }
  return errors;
}

function checkTrackedIssuesLine(
  line: number,
  text: string,
  stripped: string,
  parentEpics: Set<string>,
  isOpenIssue: (id: string) => boolean
): string[] {
  const errors: string[] = [];
  for (const m of stripped.matchAll(ISSUE_REF)) {
    const id = m[1] ?? "";
    if (parentEpics.has(id)) {
      errors.push(
        `line ${line} cites parent epic #${id} as a tracking issue: ${text.trim()}`
      );
    } else if (id && !isOpenIssue(id)) {
      errors.push(
        `line ${line} cites #${id} which is not an open issue: ${text.trim()}`
      );
    }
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
  for (const { line, text } of unfencedLines(body)) {
    if (HEADING.test(text)) {
      continue;
    }
    const stripped = text.replace(INLINE_CODE, "");
    if (TRACKED_ISSUES_LINE.test(stripped)) {
      errors.push(
        ...checkTrackedIssuesLine(
          line,
          text,
          stripped,
          parentEpics,
          isOpenIssue
        )
      );
      continue;
    }
    if (!DEFERRAL_LINE.test(stripped)) {
      continue;
    }
    const refs = [...stripped.matchAll(ISSUE_REF)]
      .map((m) => m[1] ?? "")
      .filter((id) => id && !parentEpics.has(id));
    if (refs.length === 0) {
      errors.push(
        `line ${line} defers work without a tracking issue (#N): ${text.trim()}`
      );
      continue;
    }
    for (const id of refs) {
      if (!isOpenIssue(id)) {
        errors.push(
          `line ${line} cites #${id} which is not an open issue: ${text.trim()}`
        );
      }
    }
  }
  return errors;
}

export const checkPrForMerge = ({
  body,
  files,
  headRefOid,
  isOpenIssue,
  retiring,
}: PrMergeInput): string[] => [
  ...(isDesignOnly(files) ? [] : checkVerdict(body, headRefOid)),
  ...checkDeferrals(body, isOpenIssue),
  ...(retiring
    ? checkRetiringDiff(retiring.base, retiring.head, isOpenIssue)
    : []),
];

export function isOpenIssueJson(raw: string): boolean {
  try {
    const { state, url } = JSON.parse(raw) as { state?: string; url?: string };
    return (
      state === "OPEN" && typeof url === "string" && !url.includes("/pull/")
    );
  } catch {
    return false;
  }
}

function makeIssueOpenChecker(): (id: string) => boolean {
  const cache = new Map<string, boolean>();
  return (id: string) => {
    const cached = cache.get(id);
    if (cached !== undefined) {
      return cached;
    }
    const res = Bun.spawnSync(
      ["gh", "issue", "view", id, "--json", "state,url"],
      PIPE
    );
    const open = res.exitCode === 0 && isOpenIssueJson(res.stdout.toString());
    cache.set(id, open);
    return open;
  };
}

function fetchRetiringAt(ref: string): string | null {
  const res = Bun.spawnSync(
    [
      "gh",
      "api",
      `repos/{owner}/{repo}/contents/scripts/retiring.json?ref=${ref}`,
      "-H",
      "Accept: application/vnd.github.raw+json",
    ],
    PIPE
  );
  if (res.exitCode === 0) {
    return res.stdout.toString();
  }
  const err = res.stderr.toString().trim();
  if (err.includes("HTTP 404")) {
    return null;
  }
  console.error(err || `gh api retiring.json@${ref} failed`);
  process.exit(res.exitCode || 1);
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
  const data = JSON.parse(
    runOrExit([
      "gh",
      "pr",
      "view",
      pr,
      "--json",
      "baseRefName,body,headRefOid,number,url",
    ])
  ) as {
    baseRefName?: string;
    body?: string;
    headRefOid?: string;
    number?: number;
    url?: string;
  };
  if (!(data.number && data.headRefOid)) {
    console.error(`gh pr view ${pr} returned no PR number or headRefOid`);
    process.exit(1);
  }
  const files = runOrExit([
    "gh",
    "api",
    "--paginate",
    `repos/{owner}/{repo}/pulls/${data.number}/files`,
    "--jq",
    ".[].filename",
  ])
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const retiring = files.includes("scripts/retiring.json")
    ? {
        base: fetchRetiringAt(data.baseRefName || "main"),
        head: fetchRetiringAt(data.headRefOid),
      }
    : undefined;
  const errors = checkPrForMerge({
    body: data.body ?? "",
    files,
    headRefOid: data.headRefOid,
    isOpenIssue: makeIssueOpenChecker(),
    retiring,
  });
  const label = data.url || pr;
  if (errors.length > 0) {
    console.error(
      [`Refusing to merge ${label}:`, ...errors.map((e) => `  - ${e}`)].join(
        "\n"
      )
    );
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
    { stdio: ["inherit", "inherit", "inherit"] }
  );
  process.exit(merge.exitCode);
}

if (import.meta.main) {
  main();
}
