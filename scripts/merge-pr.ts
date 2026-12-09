import process from "node:process";
import { isDesignOnly } from "./check-scope";

export interface PrMergeInput {
  body: string;
  files: string[];
  headRefOid: string;
  isOpenIssue: (id: string) => boolean;
}

const PIPE = { stderr: "pipe", stdout: "pipe" } as const;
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

function checkDeferrals(
  body: string,
  isOpenIssue: (id: string) => boolean
): string[] {
  const parentEpics = new Set(
    [...body.matchAll(PARENT_EPIC)].map((m) => m[1] ?? "")
  );
  const errors: string[] = [];
  let inFence = false;
  for (const [i, line] of body.replaceAll("\r\n", "\n").split("\n").entries()) {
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

export const checkPrForMerge = ({
  body,
  files,
  headRefOid,
  isOpenIssue,
}: PrMergeInput): string[] => [
  ...(isDesignOnly(files) ? [] : checkVerdict(body, headRefOid)),
  ...checkDeferrals(body, isOpenIssue),
];

function runGhOrExit(args: string[]): string {
  const res = Bun.spawnSync(["gh", ...args], PIPE);
  if (res.exitCode !== 0) {
    console.error(
      res.stderr.toString().trim() || `gh ${args.slice(0, 2).join(" ")} failed`
    );
    process.exit(res.exitCode || 1);
  }
  return res.stdout.toString();
}

function makeIssueOpenChecker(): (id: string) => boolean {
  const cache = new Map<string, boolean>();
  return (id: string) => {
    const cached = cache.get(id);
    if (cached !== undefined) {
      return cached;
    }
    const res = Bun.spawnSync(
      ["gh", "issue", "view", id, "--json", "state"],
      PIPE
    );
    let open = false;
    if (res.exitCode === 0) {
      try {
        open =
          (JSON.parse(res.stdout.toString()) as { state?: string }).state ===
          "OPEN";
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
  const data = JSON.parse(
    runGhOrExit(["pr", "view", pr, "--json", "body,headRefOid,number,url"])
  ) as { body?: string; headRefOid?: string; number?: number; url?: string };
  if (!(data.number && data.headRefOid)) {
    console.error(`gh pr view ${pr} returned no PR number or headRefOid`);
    process.exit(1);
  }
  const files = runGhOrExit([
    "api",
    "--paginate",
    `repos/{owner}/{repo}/pulls/${data.number}/files`,
    "--jq",
    ".[].filename",
  ])
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const errors = checkPrForMerge({
    body: data.body ?? "",
    files,
    headRefOid: data.headRefOid,
    isOpenIssue: makeIssueOpenChecker(),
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
