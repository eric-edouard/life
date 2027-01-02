// The independent approval of verifier changes: a one-time token in the launched approver's brief, a hashed receipt.
import { appendFile } from "node:fs/promises";
import { join } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import { z } from "zod";

import policy from "../../.work-on-code.json" with { type: "json" };
import { focusedReviewSectionOf, parseMarkdown } from "./door-helpers";
import type { Io } from "./promotion-io";
import type { PromotionState } from "./promotion-state";
import { promoterCommandOf, readState, SHORT_SHA } from "./promotion-state";

const SHA = /^[0-9a-f]{40}$/u;
const GIT_LOG_TIMEOUT_MS = 5000;
const PR_LOOKUP_TIMEOUT_MS = 8000;
const TOTAL_LOOKUP_BUDGET_MS = 20_000;
const MERGE_COMMIT_SHA = "merge_commit_sha";
const LOG_FORMAT = `--format=${["%x1e%H", "%s"].join("%x1f")}`;
const PR_SUFFIX = /\(#(?<number>\d+)\)\s*$/u;
const LINE_BREAK = /\r?\n/u;
const WHITESPACE = /\s+/gu;
const REVIEWED_HEAD =
  /^\s*(?:[-*+]\s+)?(?:\*\*)?Reviewed head(?:\*\*)?:\s*`?(?<sha>[0-9a-f]{7,40})`?\s*$/iu;
const REVIEWER =
  /^\s*(?:[-*+]\s+)?(?:\*\*)?Reviewer(?:\*\*)?:\s*(?<who>.*?)\s*$/iu;

const pullRequestSchema = z.object({
  body: z.string().nullish(),
  head: z.object({ sha: z.string().min(1) }),
  [MERGE_COMMIT_SHA]: z.string().min(1),
});

type ApprovalContextIo = Pick<Io, "gh" | "git" | "now" | "repository">;

const approvalsPath = (common: string): string =>
  join(common, "life-promotion-approvals.jsonl");

const tokenHashOf = (token: string): string => sha256Hex(token);

// The verifier's own code: workflows, gates, proof selectors, hooks, publishers, packaging, signing and release.
// Every change to these files requires independent coverage before privileged execution.
const TRUST_BOUNDARY: Bun.Glob[] = [
  ".github/**",
  ".githooks/**",
  "scripts/gates/**",
  "scripts/doors/**",
  "scripts/release/**",
  "scripts/packaging/**",
  "apps/android/release/**",
  "tools/**",
  "package.json",
  "bunfig.toml",
  ".work-on-code.json",
  ...policy.strict.filter(
    (glob: string): boolean =>
      !(
        glob.startsWith("!") ||
        glob.startsWith("apps/") ||
        glob === "prompts/**"
      )
  ),
].map((glob: string): Bun.Glob => new Bun.Glob(glob));

const isTrustPath = (file: string): boolean =>
  TRUST_BOUNDARY.some((glob: Bun.Glob): boolean => glob.match(file));

/** The verifier files a range changes. Pure over the file list. */
const trustChangesOf = (files: string[]): string[] => files.filter(isTrustPath);

const ApprovalEntrySchema = z.object({
  candidate: z.string().optional(),
  receipt: z.string().optional(),
  reviewer: z.string().optional(),
});

/**
 * Approved: a receipt for C, the sha256 of the one-time token only the launched approver's brief held. The state keeps
 * only the receipt's own hash, so neither the token nor a receipt can be forged from it; the journal never holds the
 * token, and a token approves once.
 */
const isApproved = async (
  common: string,
  candidate: string | undefined,
  expected: PromotionState["approval"] | PromotionState["approved"]
): Promise<boolean> => {
  const file = Bun.file(approvalsPath(common));
  if (
    !(await file.exists()) ||
    expected === undefined ||
    expected.candidate !== candidate
  ) {
    return false;
  }
  return (await file.text())
    .split("\n")
    .filter(Boolean)
    .some((line: string): boolean => {
      const entry = ApprovalEntrySchema.parse(JSON.parse(line));
      return (
        entry.candidate === expected.candidate &&
        Boolean(entry.reviewer) &&
        tokenHashOf(entry.receipt ?? "") === expected.tokenHash
      );
    });
};

/**
 * Records the launched independent reviewer's approval of the requested verifier changes, bound to C by the one-time
 * token in its brief. A builder without that brief cannot approve its own candidate.
 */
const approve = async (
  common: string,
  args: { candidate: string; note: string; reviewer: string; token: string }
): Promise<string> => {
  const state = await readState(common);
  const { approval } = state;
  if (!(SHA.test(args.candidate) && args.reviewer !== "")) {
    throw new Error(
      "Usage: approve <full candidate sha> <reviewer> <token> [note]"
    );
  }
  if (
    approval?.candidate !== args.candidate ||
    tokenHashOf(tokenHashOf(args.token)) !== approval.tokenHash
  ) {
    throw new Error(
      "This approval's token was not issued for this candidate: only the launched approver can approve it"
    );
  }
  if (await isApproved(common, args.candidate, approval)) {
    throw new Error("This approval's token was already used");
  }
  if (
    approval.prior !== undefined &&
    !(await isApproved(common, approval.prior, state.approved))
  ) {
    throw new Error("Missing prior approval receipt");
  }
  const { token, ...fields } = args;
  await appendFile(
    approvalsPath(common),
    `${JSON.stringify({ at: clock().toISOString(), ...fields, receipt: tokenHashOf(token), thread: approval.thread })}\n`
  );
  return `Approved ${args.candidate}, receipt hash ${approval.tokenHash}\n`;
};

type ParsedCommitRecord =
  | { files: string[]; kind: "pr"; number: number; sha: string }
  | { kind: "no-pr"; sha: string };

const parseCommitRecord = (
  record: string,
  trustSet: ReadonlySet<string>
): ParsedCommitRecord | undefined => {
  const [header = "", ...rest] = record.split(LINE_BREAK);
  const [sha = "", ...subjectParts] = header.split("\x1f");
  const subject = subjectParts.join("\x1f").trim();
  const files = rest
    .map((line: string): string => line.trim())
    .filter((file: string): boolean => trustSet.has(file));
  if (files.length === 0) {
    return undefined;
  }
  const normalizedSha = sha.toLowerCase();
  const number = Number(PR_SUFFIX.exec(subject)?.groups?.number ?? "");
  if (Number.isInteger(number) && number > 0) {
    return { files, kind: "pr", number, sha: normalizedSha };
  }
  return normalizedSha === ""
    ? undefined
    : { kind: "no-pr", sha: normalizedSha };
};

interface VerifierPrCommits {
  commits: Set<string>;
  files: string[];
  number: number;
}

/** Maps first-parent commits touching listed verifier paths to PR numbers and non-PR short SHAs, preserving `trust` file order. */
const parseVerifierCommits = (
  logOutput: string,
  trust: readonly string[]
): { noPrCommits: string[]; prs: VerifierPrCommits[] } => {
  const trustSet = new Set(trust);
  const byPr = new Map<number, { commits: Set<string>; files: Set<string> }>();
  const noPrCommits = new Set<string>();
  const parsedRecords = logOutput
    .split("\x1e")
    .map((raw: string): string => raw.trim())
    .filter(Boolean)
    .flatMap((record: string): ParsedCommitRecord[] => {
      const parsed = parseCommitRecord(record, trustSet);
      return parsed === undefined ? [] : [parsed];
    });
  for (const parsed of parsedRecords) {
    if (parsed.kind === "no-pr") {
      noPrCommits.add(parsed.sha.slice(0, SHORT_SHA));
    } else {
      const entry = byPr.get(parsed.number) ?? {
        commits: new Set<string>(),
        files: new Set<string>(),
      };
      if (parsed.sha !== "") {
        entry.commits.add(parsed.sha);
      }
      for (const file of parsed.files) {
        entry.files.add(file);
      }
      byPr.set(parsed.number, entry);
    }
  }
  return {
    noPrCommits: [...noPrCommits],
    prs: [...byPr.entries()].map(([number, entry]): VerifierPrCommits => ({
      commits: entry.commits,
      files: trust.filter((file: string): boolean => entry.files.has(file)),
      number,
    })),
  };
};

const formatFieldValues = (values: string[], separator: string): string => {
  if (values.length === 0) {
    return "none";
  }
  if (values.length === 1) {
    return values[0] ?? "none";
  }
  return `multiple (${values.join(separator)})`;
};

/** Reads unfenced `Reviewer:` and `Reviewed head:` values inside `## Focused review`. */
const parseReviewFields = (
  body: string
): { reviewedHead: string; reviewer: string } => {
  const { lines } = parseMarkdown(body);
  const section = focusedReviewSectionOf(lines).review;
  const reviewers = section.flatMap((line): string[] => {
    const who = REVIEWER.exec(line.text)
      ?.groups?.who?.replaceAll(WHITESPACE, " ")
      .trim();
    return who !== undefined && who !== "" ? [who] : [];
  });
  const reviewedHeads = section.flatMap((line): string[] => {
    const sha = REVIEWED_HEAD.exec(line.text)?.groups?.sha?.toLowerCase();
    return sha === undefined ? [] : [sha];
  });
  return {
    reviewedHead: formatFieldValues(reviewedHeads, ", "),
    reviewer: formatFieldValues(reviewers, " | "),
  };
};

interface VerifierPrReview {
  files: string[];
  landedHead: string;
  number: number;
  reviewedHead: string;
  reviewer: string;
}

/** Queries one PR within the remaining budget; returns undefined on timeout, error, bad payload or merge-commit mismatch. */
const readPullRequestReview = (
  io: ApprovalContextIo,
  pr: VerifierPrCommits,
  timeoutMs: number
): VerifierPrReview | undefined => {
  let res: { code: number; stderr: string; stdout: string };
  try {
    res = io.gh(
      ["api", `repos/${io.repository}/pulls/${pr.number}`],
      timeoutMs
    );
  } catch {
    return undefined;
  }
  if (res.code !== 0) {
    return undefined;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(res.stdout);
  } catch {
    return undefined;
  }
  const parsed = pullRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return undefined;
  }
  const mergeSha = parsed.data[MERGE_COMMIT_SHA].toLowerCase();
  if (pr.commits.size > 0 && !pr.commits.has(mergeSha)) {
    return undefined;
  }
  const fields = parseReviewFields(parsed.data.body ?? "");
  return {
    files: pr.files,
    landedHead: parsed.data.head.sha.toLowerCase(),
    number: pr.number,
    reviewedHead: fields.reviewedHead,
    reviewer: fields.reviewer,
  };
};

interface VerifierPrLookup {
  isLogFailed: boolean;
  missing: number[];
  noPrCommits: string[];
  reviews: VerifierPrReview[];
}

/** Best-effort bounded lookup of PR review metadata for verifier paths in `base..candidate`; never throws. */
const readVerifierPrReviews = (
  io: ApprovalContextIo,
  base: string,
  candidate: string,
  trust: readonly string[]
): VerifierPrLookup => {
  if (base === "" || candidate === "" || trust.length === 0) {
    return { isLogFailed: false, missing: [], noPrCommits: [], reviews: [] };
  }
  const deadline = io.now() + TOTAL_LOOKUP_BUDGET_MS;
  let logOutput: string;
  try {
    logOutput = io.git(
      [
        "-c",
        "core.quotePath=false",
        "log",
        "--first-parent",
        "-m",
        "--no-renames",
        "--name-only",
        LOG_FORMAT,
        `${base}..${candidate}`,
      ],
      undefined,
      GIT_LOG_TIMEOUT_MS
    );
  } catch {
    return { isLogFailed: true, missing: [], noPrCommits: [], reviews: [] };
  }
  const { noPrCommits, prs } = parseVerifierCommits(logOutput, trust);
  if (io.repository === "") {
    return {
      isLogFailed: false,
      missing: prs.map((pr: VerifierPrCommits): number => pr.number),
      noPrCommits,
      reviews: [],
    };
  }
  const missing: number[] = [];
  const reviews: VerifierPrReview[] = [];
  for (const pr of prs) {
    const remaining = deadline - io.now();
    if (remaining <= 0) {
      missing.push(pr.number);
    } else {
      const review = readPullRequestReview(
        io,
        pr,
        Math.min(PR_LOOKUP_TIMEOUT_MS, remaining)
      );
      if (review === undefined) {
        missing.push(pr.number);
      } else {
        reviews.push(review);
      }
    }
  }
  return { isLogFailed: false, missing, noPrCommits, reviews };
};

const missingLinesOf = (context: VerifierPrLookup): string[] => {
  if (context.isLogFailed) {
    return ["PR review metadata missing (commit log lookup failed)."];
  }
  if (context.missing.length === 0) {
    return [];
  }
  const ids = context.missing.map((n: number): string => `#${n}`).join(", ");
  return [`PR review metadata missing (lookup failed): ${ids}.`];
};

const noPrLinesOf = (context: VerifierPrLookup): string[] =>
  context.noPrCommits.length === 0
    ? []
    : [`Verifier changes with no PR: ${context.noPrCommits.join(", ")}.`];

interface ApprovalScope {
  covered?: string[];
  prior?: string;
  trust: string[];
}

const verifierDiff = (io: Io, from: string, to: string): string[] =>
  trustChangesOf(
    io
      .git(["diff", "--name-only", "--no-renames", "-z", from, to])
      .split("\0")
      .filter(Boolean)
  );

/** Only a consumed receipt for the same production base can narrow a later review. */
const approvalScopeOf = async (
  io: Io,
  state: PromotionState
): Promise<ApprovalScope> => {
  const { approved, base = "", candidate = "" } = state;
  const full = verifierDiff(io, base, candidate);
  if (
    !approved ||
    approved.base !== base ||
    !(await isApproved(io.common, approved.candidate, approved)) ||
    !io
      .git(["rev-list", "--first-parent", `${base}..${candidate}`])
      .split("\n")
      .includes(approved.candidate)
  ) {
    return { trust: full };
  }
  const prior = approved.candidate;
  const trust = verifierDiff(io, prior, candidate);
  return {
    prior,
    trust,
    covered: full.filter((file) => !trust.includes(file)),
  };
};

interface ApprovalBriefParams extends ApprovalScope {
  base: string;
  candidate: string;
  token: string;
}

/** Builds the independent verifier-approval brief, including per-PR review context when available. */
const approvalBriefOf = (
  io: ApprovalContextIo,
  params: ApprovalBriefParams
): string => {
  const { base, candidate, token, trust, prior, covered = [] } = params;
  const context = readVerifierPrReviews(io, prior ?? base, candidate, trust);
  const prLines =
    context.reviews.length > 0
      ? [
          "PRs touching verifier paths:",
          ...context.reviews.map(
            (pr: VerifierPrReview): string =>
              `- #${pr.number} (landed head ${pr.landedHead}; files: ${pr.files.join(", ")}): PR body says: Reviewer: ${pr.reviewer}; Reviewed head: ${pr.reviewedHead}`
          ),
        ]
      : [];
  return [
    ...(prior === undefined
      ? [
          `Independently review the verifier changes in Life ${base}..${candidate} (production..main): ${trust.join(", ")}.`,
        ]
      : [
          `Production..candidate ${base}..${candidate}:`,
          ...covered.map((file) => `- ${file} (already approved at ${prior})`),
          `Independently review the verifier changes in Life ${prior}..${candidate} (including any reversions): ${trust.join(", ")}.`,
        ]),
    "Check that no change weakens its own acceptance (checks, proof selection, hooks, publishers, signing, release).",
    "An independent review whose Reviewed head equals that PR's landed head is evidence you may reuse: spend your time on verifier changes nobody reviewed, though you still own the verdict and may recheck anything.",
    ...prLines,
    ...noPrLinesOf(context),
    ...missingLinesOf(context),
    `If clear, record it: ${promoterCommandOf("approve")} ${candidate} <your model and thread> ${token} "<one line>". Otherwise fix it through a reviewed PR to main or report the finding. You did not write these changes. Never share the token.`,
  ].join("\n");
};

export type { ApprovalBriefParams, ApprovalContextIo, ApprovalScope };
export { approvalBriefOf, approvalScopeOf, approve, isApproved, tokenHashOf };
