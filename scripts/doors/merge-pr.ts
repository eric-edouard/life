import { statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { git as runGitProc } from "@life/server/src/core/git";

import policy from "../../.work-on-code.json" with { type: "json" };
import { checkBaselinesMerge } from "../gates/baselines";
import { readChangedPaths } from "../gates/check-scope";
import { hasPublicationProof } from "../gates/check-trees";
import type { RetiringEntry } from "../gates/retiring";
import {
  checkRetiringMerge,
  mergedTreeOf,
  readRetiringAt,
  runGitGrep,
} from "../gates/retiring";
import { LINT_COMMAND, lintReportOf } from "../gates/ts-static";
import { execSyncResult } from "../shared/script-cli";
import {
  baseFetchOf,
  blockersOf,
  execGhWithRetry,
  findUntickedCheckboxes,
  focusedReviewSectionOf,
  isBaseInHead,
  isRateLimitError,
  parseMarkdown,
  parseMergeArgs,
  readPrFiles,
  readRepository,
  reportDoorResult,
  reviewStatusOf,
  runGhOrExit,
  runOrExit,
} from "./door-helpers";
import { doorMergeMessageOf, reviewedLandingMessageOf } from "./merge-trace";

export interface PrMergeInput {
  baseOid: string;
  baseRefName: string;
  body: string;
  /** GitHub's own parse of what the PR closes (body forms and the sidebar). */
  closingIssues?: string[];
  files: string[];
  headRefOid: string;
  isOpenIssue: (id: string) => boolean;
  issueBody?: (id: string) => string | null;
  mergeBaseOid: string;
  retiringIssues?: Set<number>;
  /** Becomes the squash subject on main, so its closing keywords count too. */
  title?: string;
}

const INLINE_CODE = /`[^`]*`/gu;
const CLOSING_REF =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+(?:[\w.-]+\/[\w.-]+#|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/|#)(?<capture1>\d+)\b/giu;
interface TextLine {
  line: number;
  text: string;
}

const checkClosingRefs = (refs: Set<string>, input: PrMergeInput): string[] =>
  [...refs].flatMap((id: string): string[] => {
    const body = input.issueBody?.(id);
    if (body === null) {
      return [`PR closes #${id}, which could not be read; refusing`];
    }
    const why = [
      ...(input.retiringIssues?.has(Number(id))
        ? ["has entries in scripts/gates/retiring.json"]
        : []),
      ...(findUntickedCheckboxes(body ?? "").length > 0
        ? ["has unticked checkboxes"]
        : []),
    ];
    return why.length > 0
      ? [
          `PR closes #${id} (${why.join(" and ")}); use \`Part of #${id}\` and tools/close-epic.sh`,
        ]
      : [];
  });

export const checkPrForMerge = (input: PrMergeInput): string[] => {
  const { lines, hasOpenFence } = parseMarkdown(input.body);
  if (hasOpenFence) {
    return ["Unclosed Markdown fence in PR body"];
  }
  const flat = lines
    .map((l: TextLine): string => l.text.replace(INLINE_CODE, ""))
    .join("\n");
  const closingRefs = new Set([
    ...[...`${input.title ?? ""}\n${flat}`.matchAll(CLOSING_REF)].map(
      (m: RegExpExecArray): string => m[1] ?? ""
    ),
    ...(input.closingIssues ?? []),
  ]);
  return [...blockersOf(lines), ...checkClosingRefs(closingRefs, input)];
};

const parseJson = (raw: string): Record<string, unknown> | undefined => {
  try {
    const v: unknown = JSON.parse(raw);
    return v instanceof Object && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v))
      : undefined;
  } catch {
    return undefined;
  }
};

interface IssueEntry {
  body: string | null;
  isOpen: boolean;
}

const parseIssueJson = (raw: string): IssueEntry => {
  const d = parseJson(raw);
  if (d === undefined) {
    return { body: null, isOpen: false };
  }
  const hasPull = (v: unknown): boolean =>
    typeof v === "string" && v.includes("/pull/");
  const isPr = Boolean(d.pull_request) || hasPull(d.url) || hasPull(d.html_url);
  const state = typeof d.state === "string" ? d.state.toLowerCase() : "";
  return {
    body: typeof d.body === "string" ? d.body : null,
    isOpen: state === "open" && !isPr,
  };
};

export const isOpenIssueJson = (raw: string): boolean =>
  parseIssueJson(raw).isOpen;

const gh = (...args: string[]): string => runGhOrExit(args);

const issueReaderOf = (repository: string): ((id: string) => IssueEntry) => {
  const cache = new Map<string, IssueEntry>();
  return (id: string): IssueEntry => {
    const hit = cache.get(id);
    if (hit) {
      return hit;
    }
    const res = execGhWithRetry(["api", `repos/${repository}/issues/${id}`]);
    if (res.code !== 0 && isRateLimitError(res.stderr)) {
      console.error(
        `GitHub rate-limited while reading issue #${id}: ${res.stderr.trim()}`
      );
      process.exit(1);
    }
    const entry =
      res.code === 0
        ? parseIssueJson(res.stdout)
        : { body: null, isOpen: false };
    cache.set(id, entry);
    return entry;
  };
};

const FULL_SHA = /^[0-9a-f]{40}$/u;
const WHITESPACE = /\s+/u;
const TRAILER_LINE = /^(?:Merged-through-door|Reviewed-landing):[^\r\n]*/gmu;
const REVIEWED_HEAD =
  /^\s*(?:[-*+]\s+)?(?:\*\*)?Reviewed head(?:\*\*)?:\s*`?(?<sha>[0-9a-f]{12,40})`?\s*$/iu;
const PROOF_START =
  /^\s*(?:[-*+]\s+)?(?:\*\*)?Proof(?:\*\*)?:(?<rest>.*)$|^\s*#{3,6}\s+Proof\s*$/iu;

const HEADING = /^\s*(?<hashes>#{1,6})\s+/u;
const LINE_BREAK = /\r?\n/u;
const FENCE_DELIMITER = /^\s*(?:`{3,}|~{3,})/u;
const REVIEW_FIELD =
  /^\s*(?:[-*+]\s+)?(?:\*\*)?(?:Reviewed head|Reviewed target|Reviewed base|Target ref|Reviewer|Result|Checks|Coverage(?:\s*\/\s*Gaps)?)(?:\*\*)?\s*:/iu;

/**
 * The proof, verbatim from the body: from `Proof:` (or a `### Proof` heading) up to its next sibling or higher heading,
 * at any length and in any order with the review's fields. Unfenced review field lines (`Result:`, `Reviewer:`…) are
 * left out, so metadata never counts as proof; fenced content (a mermaid diagram, HTML, a log) stays verbatim, and a
 * fenced fake heading or field changes nothing.
 */
const proofOf = (
  body: string,
  lines: { line: number; text: string }[],
  section: { line: number; text: string }[]
): string => {
  const first = section.find((line) => PROOF_START.test(line.text));
  if (first === undefined) {
    return "";
  }
  const level = HEADING.exec(first.text)?.groups?.hashes?.length;
  const after = lines.filter((line) => line.line > first.line);
  const end = after.find((line) => {
    const heading = HEADING.exec(line.text)?.groups?.hashes?.length;
    return heading !== undefined && (level === undefined || heading <= level);
  })?.line;
  const fields = new Set(
    after
      .filter((line) => REVIEW_FIELD.test(line.text))
      .map((line) => line.line)
  );
  const raw = body
    .split(LINE_BREAK)
    .slice(first.line, end === undefined ? undefined : end - 1)
    .filter((_, index) => !fields.has(first.line + 1 + index));
  const rest = PROOF_START.exec(first.text)?.groups?.rest ?? "";
  return [rest, ...raw].join("\n").trim();
};

const REVIEWER =
  /^\s*(?:[-*+]\s+)?(?:\*\*)?Reviewer(?:\*\*)?:\s*(?<who>.*?)\s*$/iu;
// Every commit comes from an agent, so neither the agent that built a change nor the coordinator that directed it reviews strict work.
const SELF_REVIEWER =
  /\b(?:self|myself|me|i|builder|author|implementer|coordinator|orchestrator|worker|this session|same (?:session|thread|agent|model)|none|no one|nobody|n\/?a|not applicable|not reviewed|not yet|tbd|pending|skipped|unreviewed)\b/iu;
const IDENTITY_END = /[,(]/u;
const LETTER = /\p{L}/u;
// Anywhere on the line, a builder's or coordinator's own check counts as theirs: "Opus (primary), coordinator delta check".
const SELF_CHECK =
  /\b(?:(?:self|builder|author|implementer|coordinator|orchestrator|worker)(?:'s)?[\s-]+(?:[\w-]+\s+)?(?:re-?)?(?:check|review|pass|verif|clear)\w*|(?:re-?)?(?:checked|reviewed|cleared|verified)\s+by\s+(?:the\s+|its\s+|a\s+)?(?:self|builder|author|implementer|coordinator|orchestrator|worker))\b/iu;
/** The reviewer's identity, before any comma or bracket, names no self or placeholder; the rest names no self check. */
const selfWordOf = (reviewer: string): string | undefined => {
  const [identity = ""] = reviewer.split(IDENTITY_END);
  if (!LETTER.test(identity)) {
    return identity.trim() || reviewer;
  }
  return SELF_REVIEWER.exec(identity)?.[0] ?? SELF_CHECK.exec(reviewer)?.[0];
};
const EXCLUSION = /^!/u;
const SHOWN_STRICT_PATHS = 3;
const strictGlobs = policy.strict.map((pattern: string) => ({
  glob: new Bun.Glob(pattern.replace(EXCLUSION, "")),
  isExclusion: EXCLUSION.test(pattern),
}));

/** A path `.work-on-code.json` marks strict; the last matching pattern wins, so a later `!pattern` excludes it. */
export const isStrictPath = (file: string): boolean => {
  const last = strictGlobs.findLast(({ glob }) => glob.match(file));
  return last !== undefined && !last.isExclusion;
};

const acceptedReviewShapeOf = (head: string, isStrict: boolean): string =>
  [
    "    Accepted shape (use either Proof: or ### Proof, never both):",
    "    ## Focused review",
    `    Reviewed head: ${shortSha(head)}`,
    "    Result: clear",
    ...(isStrict ? ["    Reviewer: <independent reviewer>"] : []),
    "    Proof: <shown outcome>",
  ].join("\n");

/** Strict work needs one named reviewer other than the agent that built it. */
const reviewerProblemsOf = (
  section: { text: string }[],
  files: string[],
  shape: string
): string[] => {
  const strict = files.filter(isStrictPath);
  if (strict.length === 0) {
    return [];
  }
  const reviewers = section.flatMap((line): string[] => {
    const named = REVIEWER.exec(line.text)?.groups?.who;
    return named === undefined ? [] : [named];
  });
  const [reviewer = ""] = reviewers;
  const selfWord = selfWordOf(reviewer);
  if (reviewers.length === 1 && reviewer !== "" && selfWord === undefined) {
    return [];
  }
  const shown = strict.slice(0, SHOWN_STRICT_PATHS).join(", ");
  const more = strict.length > SHOWN_STRICT_PATHS ? ", …" : "";
  const named = selfWord === undefined ? "" : `, which names "${selfWord}"`;
  const found =
    reviewers.length === 1
      ? `found "${reviewer}"${named}`
      : `found ${reviewers.length}`;
  return [
    `Strict paths (${shown}${more}) need one Reviewer: line naming an independent reviewer, never the builder itself (${found})\n${shape}`,
  ];
};

/**
 * Main admits a PR on its review, never on a check: a clear `## Focused review` of this exact head and its proof of the
 * shown outcome, as rich as useful (Markdown, screenshots, video, diagrams, HTML links), never empty. Returns the
 * problems and the proof.
 */
export const reviewEvidenceOf = (
  body: string,
  head: string,
  files: string[] = []
): { problems: string[]; proof: string } => {
  const { lines } = parseMarkdown(body);
  const section = focusedReviewSectionOf(lines).review;
  const reviewed = section
    .map((line) => REVIEWED_HEAD.exec(line.text)?.groups?.sha?.toLowerCase())
    .filter((sha): sha is string => sha !== undefined);
  const proof = proofOf(body, lines, section);
  const status = reviewStatusOf(body);
  const shape = acceptedReviewShapeOf(head, files.some(isStrictPath));
  return {
    problems: [
      ...(status === "review: clear"
        ? []
        : [
            `Main needs a clear ## Focused review (found: ${status})\n${shape}`,
          ]),
      ...(reviewed.length === 1 &&
      head.toLowerCase().startsWith(reviewed[0] ?? "-")
        ? []
        : [
            `Focused review must name one Reviewed head matching ${shortSha(head)}; review the current head\n${shape}`,
          ]),
      ...(proof
        .split(LINE_BREAK)
        .some((line) => line.trim() !== "" && !FENCE_DELIMITER.test(line))
        ? []
        : [
            `Focused review needs its proof: a Proof: line or ### Proof section showing the outcome (a Proof: line immediately followed by a ### Proof heading yields an empty proof)\n${shape}`,
          ]),
      ...reviewerProblemsOf(section, files, shape),
    ],
    proof,
  };
};
const SHORT_SHA_LEN = 12;
const SQUASH_FMT = `--format=${["%H", "%T", "%P", "%s", "%b"].join("%x00")}`;
const isFullSha = (v: unknown): v is string =>
  typeof v === "string" && FULL_SHA.test(v.toLowerCase());
const shortSha = (sha: string): string => sha.slice(0, SHORT_SHA_LEN);
const doorTrailerOf = (head: string, tree?: string, base = "main"): string =>
  base === "main" && tree !== undefined && tree !== ""
    ? reviewedLandingMessageOf(head.toLowerCase(), tree.toLowerCase())
    : doorMergeMessageOf(head.toLowerCase(), tree?.toLowerCase() ?? null);
type ExecFn = (a: string[]) => { code: number; stderr: string; stdout: string };
const runGhOnce: ExecFn = (a: string[]) => execSyncResult(["gh", ...a]);
const runGhRead: ExecFn = (a: string[]) => execGhWithRetry(a);
type RetiringRow = Pick<RetiringEntry, "args" | "issue" | "max">;
export interface MergeTarget extends Pick<
  PrMergeInput,
  "baseRefName" | "headRefOid" | "title"
> {
  admittedBaseOid: string;
  cwd?: string;
  expectedTree: string;
  label: string;
  number: number;
  passedTree?: string;
  /** Main only: whether the review carried proof; the squash references it on the PR, never copies it. */
  proof?: string;
  repository: string;
}

const failMerge = (
  t: MergeTarget,
  m: ReturnType<ExecFn>,
  detail: string | string[],
  opts: { exitCode?: number; isReconciled: boolean; squashSha?: string }
): MergePullRequestOutcome => {
  const note = ` (${t.passedTree === undefined ? "merged" : "tested"} tree ${shortSha(t.expectedTree)})`;
  const stop = `Stop publication. Do not blindly retry tools/merge-pr.sh.\nReconcile ${t.label} against origin/${t.baseRefName}: check live PR state, squash SHA, first parent (expected ${shortSha(t.admittedBaseOid)}), tree${note}, and door trailer.`;
  const { isReconciled, squashSha } = opts;
  const head = `Post-merge verification failed for ${t.label} (squash ${shortSha(squashSha ?? "")}):`;
  const body = Array.isArray(detail)
    ? [head, ...detail.map((e: string): string => `  - ${e}`)].join("\n")
    : detail;
  const stderr = `${[m.stderr.trim(), m.code === 0 ? "" : m.stdout.trim(), body, stop].filter(Boolean).join("\n")}\n`;
  const failOut = opts.exitCode ?? (m.code === 0 ? 1 : m.code);
  return { exitCode: failOut, isReconciled, squashSha, stderr, stdout: "" };
};

const checkSquashParent = (base: string, s: string, raw: string): string[] => {
  const ps = raw.toLowerCase().trim().split(WHITESPACE).filter(Boolean);
  const want = base.toLowerCase();
  const [first = ""] = ps;
  if (ps.length !== 1) {
    const listed = ps.length > 0 ? ps.map(shortSha).join(", ") : "none";
    return [
      `squash ${s} has ${ps.length} parents (${listed}); expected single first parent ${shortSha(want)}`,
    ];
  }
  return first === want
    ? []
    : [
        `squash ${s} first parent ${shortSha(first)} != admitted base ${shortSha(want)}`,
      ];
};

const checkSquashCommit = (
  t: MergeTarget,
  cwd: string,
  squash: string
): string[] | undefined => {
  const r = runGitProc(cwd, ["show", "-s", SQUASH_FMT, `${squash}^{commit}`]);
  if (r.exitCode !== 0) {
    return undefined;
  }
  const [c = "", tr = "", p = "", subj = "", ...rest] = r.stdout
    .toString()
    .split("\0");
  const s = shortSha(squash);
  const wantTree = t.expectedTree.toLowerCase();
  const got = [...rest.join("\0").matchAll(TRAILER_LINE)].map(
    (x: RegExpExecArray): string => x[0].trimEnd()
  );
  const want = doorTrailerOf(t.headRefOid, t.passedTree, t.baseRefName);
  return [
    ...(c.trim().toLowerCase() === squash
      ? []
      : [`inspected commit ${shortSha(c.trim())} != reported squash ${s}`]),
    ...checkSquashParent(t.admittedBaseOid, s, p),
    ...(tr.trim().toLowerCase() === wantTree
      ? []
      : [
          `squash ${s} tree ${shortSha(tr.trim())} != ${t.passedTree === undefined ? "expected merged tree" : "tested tree"} ${shortSha(wantTree)}`,
        ]),
    ...(subj.trim().endsWith(`(#${t.number})`)
      ? []
      : [`squash ${s} subject "${subj.trim()}" lacks (#${t.number})`]),
    ...(got.length === 1 && got[0] === want
      ? []
      : [
          `squash ${s} trace trailer mismatch: expected "${want}", found ${got.length === 0 ? "none" : JSON.stringify(got.join("; "))}`,
        ]),
  ];
};

const fetchRemoteBase = (
  cwd: string,
  baseRef: string
): string | { oid: string } => {
  const f = runGitProc(cwd, baseFetchOf(baseRef).slice(1));
  if (f.exitCode !== 0) {
    const err = f.stderr.toString().trim();
    return `failed to fetch origin/${baseRef} after merge: ${err.length > 0 ? err : String(f.exitCode)}`;
  }
  const ref = `refs/remotes/origin/${baseRef}`;
  const p = runGitProc(cwd, ["rev-parse", "--verify", "--quiet", ref]);
  const oid = p.exitCode === 0 ? p.stdout.toString().trim().toLowerCase() : "";
  return isFullSha(oid) ? { oid } : `could not resolve ${ref} after merge`;
};

/** Fetches `origin/<baseRefName>` and verifies remote squash reachability, first parent, tree, subject and trace. */
export const verifyRemoteSquash = (t: MergeTarget, sha: string): string[] => {
  if (!isFullSha(sha)) {
    return [`remote squash SHA "${sha}" is not a 40-hex SHA`];
  }
  const base = fetchRemoteBase(t.cwd ?? ".", t.baseRefName);
  if (typeof base === "string") {
    return [base];
  }
  const squash = sha.toLowerCase();
  const reach = isBaseInHead(squash, base.oid, t.cwd ?? ".")
    ? []
    : [
        `squash ${shortSha(squash)} is not reachable from origin/${t.baseRefName} (${shortSha(base.oid)})`,
      ];
  const got = checkSquashCommit(t, t.cwd ?? ".", squash);
  return [
    ...reach,
    ...(got ?? [`could not inspect remote squash ${shortSha(squash)}`]),
  ];
};

const resolveMergeSquash = (
  t: MergeTarget,
  m: ReturnType<ExecFn>,
  deps: MergePullRequestDeps
): [boolean, string] | string => {
  const put = m.code === 0 ? parseJson(m.stdout) : undefined;
  if (m.code === 0 && put?.merged === true && isFullSha(put.sha)) {
    return [false, put.sha];
  }
  const pr = (deps.execReadPr ?? runGhRead)([
    "api",
    `repos/${t.repository}/pulls/${t.number}`,
  ]);
  const obj = pr.code === 0 ? parseJson(pr.stdout) : undefined;
  if (typeof obj?.merged !== "boolean") {
    return `Unresolved post-merge state for ${t.label}: merge exit ${m.code} and PR state unreadable (${pr.stderr.trim().length > 0 ? pr.stderr.trim() : String(pr.code)}).`;
  }
  if (!obj.merged) {
    return `Merge of ${t.label} did not land (PR state: ${typeof obj.state === "string" ? obj.state : "unknown"}, merged: false).`;
  }
  return isFullSha(obj.merge_commit_sha)
    ? [true, obj.merge_commit_sha]
    : `Post-merge verification failed for ${t.label}: PR reports merged=true without valid merge_commit_sha.`;
};

export const mergeArgs = (t: MergeTarget): string[] => {
  if (!isFullSha(t.expectedTree)) {
    throw new Error("Missing merged tree before publication");
  }
  return [
    "api",
    "-X",
    "PUT",
    `repos/${t.repository}/pulls/${t.number}/merge`,
    ...[
      "merge_method=squash",
      `sha=${t.headRefOid}`,
      `commit_title=${t.title ?? ""} (#${t.number})`,
      `commit_message=${[
        doorTrailerOf(t.headRefOid, t.passedTree, t.baseRefName),
        ...(t.proof === undefined || t.proof === ""
          ? []
          : [`Shown-outcome: #${t.number} Focused review`]),
      ].join("\n")}`,
    ].flatMap((x: string): string[] => ["-f", x]),
  ];
};

export interface MergePullRequestDeps {
  execMerge?: ExecFn;
  execReadPr?: ExecFn;
}
export interface MergePullRequestOutcome {
  exitCode: number;
  isReconciled: boolean;
  squashSha?: string;
  stderr: string;
  stdout: string;
}

/** Single-shot REST squash merge (never blindly retried) with remote squash verification on normal and lost-response paths. */
export const mergeAndVerifyPullRequest = (
  t: MergeTarget,
  deps: MergePullRequestDeps = {}
): MergePullRequestOutcome => {
  const m = (deps.execMerge ?? runGhOnce)(mergeArgs(t));
  const res = resolveMergeSquash(t, m, deps);
  if (typeof res === "string") {
    return failMerge(t, m, res, { isReconciled: true });
  }
  const [isReconciled, squashSha] = res;
  const errs = verifyRemoteSquash(t, squashSha);
  if (errs.length > 0) {
    return failMerge(t, m, errs, { exitCode: 1, isReconciled, squashSha });
  }
  const verified = `Verified remote squash ${squashSha} on origin/${t.baseRefName} for ${t.label}\n`;
  const sep = m.stdout.endsWith("\n") ? "" : "\n";
  const stdout =
    m.code === 0 && m.stdout.length > 0
      ? `${m.stdout}${sep}${verified}`
      : verified;
  return { exitCode: 0, isReconciled, squashSha, stderr: "", stdout };
};

const mergePullRequest = (target: MergeTarget): never => {
  runOrExit([
    "python3",
    `${import.meta.dir}/publication.py`,
    "mark",
    String(target.number),
    target.baseRefName,
    target.admittedBaseOid,
    target.headRefOid,
    target.expectedTree,
  ]);
  const { exitCode, stderr, stdout } = mergeAndVerifyPullRequest(target);
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exit(exitCode);
};

/** Main admits on its review; another base on the merged tree's check evidence (unless the base is ignored). */
const admissionOf = (o: {
  baseOid: string;
  baseRefName: string;
  body: string;
  files: string[];
  headRefOid: string;
  isBaseIgnored: boolean;
  mergeBaseOid: string;
  pr: string;
  tree: string;
}): { problems: string[]; proof: string } => {
  if (o.baseRefName === "main") {
    return reviewEvidenceOf(o.body, o.headRefOid, o.files);
  }
  if (o.isBaseIgnored) {
    return { problems: [], proof: "" };
  }
  const repo = runOrExit(["git", "rev-parse", "--show-toplevel"]).trim();
  const candidateFiles =
    o.mergeBaseOid === o.baseOid
      ? o.files
      : readChangedPaths(repo, o.baseOid, o.tree);
  return {
    problems: hasPublicationProof(repo, o.tree, o.baseOid, candidateFiles)
      ? []
      : [
          `Merged tree ${shortSha(o.tree)} lacks matching check evidence. Run tools/merge-pr.sh ${o.pr} from the current branch.`,
        ],
    proof: "",
  };
};

const TOUCHED_LINT_FILE = /\.(?:[cm]?[jt]sx?)$/u;
const TOUCHED_LINT_MAX_FILES = 40;
const TOUCHED_LINT_TIMEOUT_MS = 90_000;
const MS_PER_SECOND = 1000;
const STALE_SUPPRESSIONS = /do not occur anymore/iu;
const PROBLEM_SUMMARY = /^\d+ problems?$/u;
const ERROR_PREFIX = /^error:/iu;
const SAFE_SHELL_ARG = /^[\w./:@=-]+$/u;

const shellArgOf = (value: string): string =>
  SAFE_SHELL_ARG.test(value) ? value : JSON.stringify(value);

const pruneLintCommandOf = (files: string[]): string =>
  [
    ...LINT_COMMAND,
    "--prune-suppressions",
    ...(files.some((file) => file.startsWith("-")) ? ["--"] : []),
    ...files.map(shellArgOf),
  ].join(" ");

const checkCleanPrHead = (cwd: string, headOid: string): string | undefined => {
  const head = runGitProc(cwd, ["rev-parse", "HEAD"]);
  const current =
    head.exitCode === 0 ? head.stdout.toString().trim().toLowerCase() : "";
  if (current !== headOid.toLowerCase()) {
    return `working tree is not PR head ${shortSha(headOid)}`;
  }
  const dirty = runGitProc(cwd, [
    "status",
    "--porcelain",
    "--untracked-files=no",
  ]);
  return dirty.exitCode === 0 && dirty.stdout.toString().trim() === ""
    ? undefined
    : "working tree has uncommitted changes";
};

interface LintExecResult {
  code: number;
  killed?: NodeJS.Signals | number;
  stderr: string;
  stdout: string;
}

const parseTouchedLint = (
  res: LintExecResult,
  targets: string[],
  timeoutMs: number
): string[] => {
  if (res.killed !== undefined) {
    const secs = String(Math.round(timeoutMs / MS_PER_SECOND));
    const why =
      res.killed === "SIGTERM" || res.killed === "SIGKILL"
        ? `exceeded ${secs}s`
        : `killed by ${String(res.killed)}`;
    return [`touched-file lint skipped (${why})`];
  }
  if (res.code === 0) {
    return [];
  }
  if (
    res.code === 1 &&
    res.stdout.includes("No files found to lint") &&
    res.stderr.trim() === ""
  ) {
    return [];
  }
  const stdoutBlocking = lintReportOf(res.stdout)
    .blocking.map((line) => line.trimEnd())
    .filter((line) => !PROBLEM_SUMMARY.test(line));
  const stderrStale = res.stderr
    .split(LINE_BREAK)
    .map((line) => line.trimEnd())
    .filter((line) => STALE_SUPPRESSIONS.test(line));
  const findings = [...stdoutBlocking, ...stderrStale];
  if (findings.length > 0) {
    return [
      ...findings,
      ...(findings.some((line) => STALE_SUPPRESSIONS.test(line))
        ? [`prune stale suppressions: ${pruneLintCommandOf(targets)}`]
        : []),
    ];
  }
  const stderrLines = res.stderr
    .split(LINE_BREAK)
    .map((line) => line.trim())
    .filter(Boolean);
  const [firstStdout = ""] = res.stdout.trim().split(LINE_BREAK);
  const detail =
    stderrLines.find((line) => ERROR_PREFIX.test(line)) ??
    stderrLines[0] ??
    firstStdout;
  return [
    `touched-file lint skipped (lint exited ${String(res.code)}${detail === "" ? "" : `: ${detail}`})`,
  ];
};

export interface TouchedLintDeps {
  checkCheckout?: () => string | undefined;
  cwd?: string;
  fileExists?: (file: string) => boolean;
  headOid?: string;
  maxFiles?: number;
  runLint?: (
    cmd: string[],
    opts: { cwd: string; timeout: number }
  ) => LintExecResult;
  timeoutMs?: number;
}

/**
 * Advisory blocking-lint and stale-suppression summary on the PR's touched JS/TS files.
 * Returns `listed:` line bodies only; never throws and never blocks a merge.
 */
export const touchedLintLinesOf = (
  files: string[],
  deps: TouchedLintDeps = {}
): string[] => {
  try {
    const candidates = [...new Set(files)].filter((file) =>
      TOUCHED_LINT_FILE.test(file)
    );
    if (candidates.length === 0) {
      return [];
    }
    const cwd = deps.cwd ?? ".";
    let checkoutSkip: string | undefined;
    if (deps.checkCheckout !== undefined) {
      checkoutSkip = deps.checkCheckout();
    } else if (deps.headOid !== undefined) {
      checkoutSkip = checkCleanPrHead(cwd, deps.headOid);
    }
    if (checkoutSkip !== undefined) {
      return [`touched-file lint skipped (${checkoutSkip})`];
    }
    const fileExists =
      deps.fileExists ??
      ((file: string): boolean =>
        statSync(path.resolve(cwd, file), {
          throwIfNoEntry: false,
        })?.isFile() === true);
    const targets = candidates.filter(fileExists);
    if (targets.length === 0) {
      return [];
    }
    const maxFiles = deps.maxFiles ?? TOUCHED_LINT_MAX_FILES;
    if (targets.length > maxFiles) {
      return [
        `touched-file lint skipped (${String(targets.length)} files, limit ${String(maxFiles)})`,
      ];
    }
    const timeoutMs = deps.timeoutMs ?? TOUCHED_LINT_TIMEOUT_MS;
    const res = (deps.runLint ?? execSyncResult)(
      [...LINT_COMMAND, "--", ...targets],
      { cwd, timeout: timeoutMs }
    );
    return parseTouchedLint(res, targets, timeoutMs);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const [firstLine = ""] = message.split(LINE_BREAK);
    return [
      `touched-file lint skipped (${firstLine === "" ? "lint failed" : firstLine})`,
    ];
  }
};

export const reportTouchedLint = (
  files: string[],
  headOid: string,
  deps: TouchedLintDeps = {},
  write: (chunk: string) => void = (chunk) => {
    process.stdout.write(chunk);
  }
): void => {
  // Run once outside the publication lock (prepare / --check-only), never a second time while holding it.
  if (process.env.LIFE_PUBLICATION_RECORD !== undefined) {
    return;
  }
  for (const item of touchedLintLinesOf(files, { headOid, ...deps })) {
    write(`listed: ${item}\n`);
  }
};

const main = (): void => {
  const { checkOnly, ignoreBase, pr } = parseMergeArgs();
  const prFields =
    "baseRefName,body,closingIssuesReferences,headRefOid,mergeable,number,title,url";
  const data = JSON.parse(gh("pr", "view", pr, "--json", prFields)) as {
    baseRefName?: string;
    body?: string;
    closingIssuesReferences?: { number: number }[];
    headRefOid?: string;
    mergeable?: string;
    number?: number;
    title?: string;
    url?: string;
  };
  const closingIssues = (data.closingIssuesReferences ?? []).map(
    (i: { number: number }): string => String(i.number)
  );
  if (!(data.number && data.headRefOid)) {
    console.error(`gh pr view ${pr} returned no PR number or headRefOid`);
    process.exit(1);
  }
  const repository = readRepository();
  const files = readPrFiles(data.number, repository);
  const body = data.body ?? "";
  const baseRefName = data.baseRefName || "main";
  runOrExit(baseFetchOf(baseRefName, `refs/pull/${data.number}/head`));
  // FETCH_HEAD has one line per fetch: resolve the base explicitly, never depend on its order.
  const baseRef = `origin/${baseRefName}`;
  const baseOid = runOrExit(["git", "rev-parse", baseRef]).trim().toLowerCase();
  const readIssue = issueReaderOf(repository);
  const headRefOid = data.headRefOid.toLowerCase();
  const mergeBaseOid = runOrExit([
    "git",
    "merge-base",
    baseOid,
    headRefOid,
  ]).trim();
  const errors: string[] = [];
  let retiringIssues = new Set<number>();
  let mergedTree = "";
  let reviewProof = "";
  try {
    const tree = mergedTreeOf(baseOid, data.headRefOid);
    mergedTree = tree;
    const admission = admissionOf({
      baseOid,
      baseRefName,
      body,
      files,
      headRefOid,
      isBaseIgnored: ignoreBase,
      mergeBaseOid,
      pr,
      tree,
    });
    errors.push(...admission.problems);
    reviewProof = admission.proof;
    const readRetiringSide = (ref: string): string => {
      const moved = runGitProc(".", [
        "show",
        `${ref}:scripts/gates/retiring.json`,
      ]);
      return moved.exitCode === 0
        ? moved.stdout.toString()
        : readRetiringAt(ref);
    };
    const baseRaw = readRetiringSide(baseOid);
    const headRaw = readRetiringSide(tree);
    let normBaseRaw = baseRaw;
    try {
      const headList = JSON.parse(headRaw) as RetiringRow[];
      const baseList = JSON.parse(baseRaw) as RetiringRow[];
      const headKeys = new Set(
        headList.map((e: RetiringRow): string =>
          JSON.stringify([e.issue, e.args])
        )
      );
      const headByPat = new Map(
        headList.map((e: RetiringRow): [string, RetiringRow] => [
          `${e.issue}\0${e.args[0]}`,
          e,
        ])
      );
      normBaseRaw = JSON.stringify(
        baseList.map((e: RetiringRow): RetiringRow => {
          if (headKeys.has(JSON.stringify([e.issue, e.args]))) {
            return e;
          }
          const moved = headByPat.get(`${e.issue}\0${e.args[0]}`);
          return moved && moved.max === e.max ? { ...e, args: moved.args } : e;
        })
      );
    } catch {
      normBaseRaw = baseRaw;
    }
    const retiring = checkRetiringMerge(
      (side: "base" | "head"): string =>
        side === "base" ? normBaseRaw : headRaw,
      (grepArgs: string[], side: "base" | "head") =>
        runGitGrep([...grepArgs, ":!scripts/gates/retiring.json"], {
          ref: side === "base" ? baseOid : tree,
        }),
      (id: string): boolean => readIssue(id).isOpen
    );
    for (const item of retiring.listed) {
      process.stdout.write(`listed: ${item}\n`);
    }
    errors.push(...retiring.errors);
    retiringIssues = retiring.issues;
    if (
      files.some(
        (f) => f.startsWith("scripts/gates/") || f.includes("baseline")
      )
    ) {
      errors.push(...checkBaselinesMerge(baseOid, tree));
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  errors.push(
    ...checkPrForMerge({
      baseOid,
      baseRefName,
      body,
      closingIssues,
      files,
      headRefOid,
      isOpenIssue: (id: string): boolean => readIssue(id).isOpen,
      issueBody: (id: string): string | null => readIssue(id).body,
      mergeBaseOid,
      retiringIssues,
      title: data.title,
    })
  );
  reportTouchedLint(files, headRefOid);
  if (reportDoorResult("merge", data.url || pr, errors, checkOnly)) {
    if (
      baseRefName === "main" &&
      !ignoreBase &&
      process.env.LIFE_STANDALONE_CHECK === "1"
    ) {
      const advice = execSyncResult(
        [
          "python3",
          `${import.meta.dir}/publication.py`,
          "advise",
          String(data.number),
          headRefOid,
          baseOid,
        ],
        { stdin: body, timeout: 8000 }
      );
      if (advice.code === 0 && advice.stdout) {
        process.stdout.write(advice.stdout);
      }
    }
    return;
  }
  const refApi = `repos/${repository}/git/ref/heads/${baseRefName}`;
  const currentBase = gh("api", refApi, "--jq", ".object.sha")
    .trim()
    .toLowerCase();
  const moved =
    "base moved after retirement checks; check the new merged tree before merging";
  reportDoorResult(
    "merge",
    data.url || pr,
    currentBase === baseOid ? [] : [moved],
    false
  );
  mergePullRequest({
    admittedBaseOid: baseOid,
    baseRefName,
    expectedTree: mergedTree,
    headRefOid: data.headRefOid,
    label: data.url ?? pr,
    number: data.number,
    passedTree: mergedTree,
    proof: reviewProof || undefined,
    repository,
    title: data.title,
  });
};

if (import.meta.main) {
  main();
}
