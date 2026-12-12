import process from "node:process";
import { git as runGitProc } from "@life/server/src/core/git";
import { checkBaselinesMerge } from "../gates/baselines";
import { isNonProductionOnly, isSwiftFile } from "../gates/check-scope";
import { hasPassedWhole } from "../gates/check-trees";
import {
  checkRetiringMerge,
  mergedTreeOf,
  readRetiringAt,
  runGitGrep,
} from "../gates/retiring";
import { execSyncResult, parseScriptArgs } from "../shared/script-cli";
import {
  BULLET,
  baseFetchOf,
  DEFERRAL_WORDS,
  execGhWithRetry,
  findUntickedCheckboxes,
  HEADING,
  isBaseInHead,
  isRateLimitError,
  labelledListOf,
  NONE,
  PREFIX,
  readPrFiles,
  readRepository,
  reportDoorResult,
  runGhOrExit,
  runOrExit,
  unfencedLines,
  verdictSectionOf,
} from "./door-helpers";
import { doorMergeMessageOf } from "./merge-trace";

export interface PrMergeInput {
  body: string;
  /** GitHub's own parse of what the PR closes (body forms and the sidebar). */
  closingIssues?: string[];
  /** Messages of the commits after a reviewed head, oldest first; null when it is not an ancestor of the PR head. */
  commitsAfter?: (head: string) => string[] | null;
  files: string[];
  headRefOid: string;
  isOpenIssue: (id: string) => boolean;
  issueBody?: (id: string) => string | null;
  retiringIssues?: Set<number>;
  /** Becomes the squash subject on main, so its closing keywords count too. */
  title?: string;
}

const field = (name: string, val: string): RegExp =>
  new RegExp(`${PREFIX}${name}(?:\\*\\*)?:(?:\\*\\*)?[ \\t]*${val}`, "im");

const VERDICT_LINE = field("Verdict", "(debt reduced|debt added)\\b");
const HEAD_LINE = field("Head", "([0-9a-f]{7,40})\\b");
const FIX_STEP = /^Agent-Step:\s*(?:fix-\d+|review-fix)\s*$/imu;
const BOARD_REF = /board\.madworks\.ai\/[\w.-]+\/issue\/[A-Z][A-Z0-9]*-\d+\b/gu;
const VERDICT_FIELDS: [RegExp, string][] = [
  [VERDICT_LINE, "`Verdict: debt reduced` or `Verdict: debt added`"],
  [field("Reviewed-by", "(\\S+/\\S+)"), "`Reviewed-by: <provider>/<model>`"],
  [field("Plan", "\\S"), "`Plan:`"],
];
const TRACKED = field("Tracked (?:debt )?issues", "");
const INLINE_CODE = /`[^`]*`/gu;
const ISSUE_REF = /#(?<capture1>\d+)\b/gu;
const PARENT_EPIC = /\b(?:Part of|Epic):?\s+#(?<capture1>\d+)\b/giu;
const CLOSING_REF =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+(?:[\w.-]+\/[\w.-]+#|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/|#)(?<capture1>\d+)\b/giu;
const DEFERRAL_LABEL = field(DEFERRAL_WORDS, "");
const DEFERRAL_HEADING = new RegExp(
  `${PREFIX}${DEFERRAL_WORDS}(?:\\*\\*)?[ \\t]*:?(?:\\*\\*)?[ \\t]*(.*)$`,
  "i"
);

interface TextLine {
  line: number;
  text: string;
}

const checkIssueRefs = (
  { line, text }: TextLine,
  parents: Set<string>,
  isOpenIssue: (id: string) => boolean,
  allowParent = false,
  required?: string
): string[] => {
  const errors: string[] = [];
  let valid = 0;
  for (const m of text.replace(INLINE_CODE, "").matchAll(ISSUE_REF)) {
    const id = m[1] ?? "";
    if (parents.has(id)) {
      if (!allowParent) {
        errors.push(`line ${line} cites parent epic #${id}: ${text.trim()}`);
      }
    } else if (isOpenIssue(id)) {
      valid += 1;
    } else {
      errors.push(
        `line ${line} cites #${id} (not an open issue): ${text.trim()}`
      );
    }
  }
  // A debt item filed on board.madworks.ai (negative-technical-debt's Filing debt) tracks like an open #N issue.
  valid += [...text.matchAll(BOARD_REF)].length;
  if (required && valid === 0 && errors.length === 0) {
    errors.push(`line ${line} ${required}: ${text.trim()}`);
  }
  return errors;
};

const checkVerdict = (
  hasVerdict: boolean,
  verdict: TextLine[],
  lines: TextLine[],
  parents: Set<string>,
  input: PrMergeInput
): string[] => {
  if (!hasVerdict) {
    return ["missing ## Debt verdict section in PR body"];
  }
  const section = verdict.map((l: TextLine): string => l.text).join("\n");
  const errors = VERDICT_FIELDS.filter(
    ([re]: [RegExp, string]): boolean => !re.test(section)
  ).map(
    ([, msg]: [RegExp, string]): string => `## Debt verdict must contain ${msg}`
  );
  const fixes = field("Fixes after review", "(.+)").exec(section)?.[1]?.trim();
  const hasFixes = Boolean(fixes && !NONE.test(fixes));
  const head = HEAD_LINE.exec(section)?.[1];
  if (!head) {
    errors.push("## Debt verdict must contain `Head: <sha>`");
  } else if (!input.headRefOid.toLowerCase().startsWith(head.toLowerCase())) {
    // Fix commits pushed after the review need no re-review, once listed under `Fixes after review:`.
    const later = input.commitsAfter?.(head);
    // [] = the head is the reviewed head rebased onto the base, nothing after it.
    const onlyFixes =
      !!later &&
      later.every((m: string): boolean => FIX_STEP.test(m)) &&
      (later.length === 0 || hasFixes);
    if (!onlyFixes) {
      errors.push(
        `## Debt verdict Head (${head}) != PR head (${input.headRefOid.slice(0, 12)}); only fix commits (Agent-Step: fix-N or review-fix) listed under \`Fixes after review:\` may follow it`
      );
    }
  }
  const needsTracked =
    VERDICT_LINE.exec(section)?.[1]?.toLowerCase() === "debt added" ||
    labelledListOf(lines, "Track as debt issue").length > 0;
  if (labelledListOf(lines, "Fix now").length > 0 && !hasFixes) {
    errors.push(
      "non-empty Fix now requires a substantive `Fixes after review:` answer"
    );
  }
  const tracked = verdict.filter((l: TextLine): boolean =>
    TRACKED.test(l.text)
  );
  if (needsTracked && tracked.length === 0) {
    errors.push("## Debt verdict must contain `Tracked issues: #N`");
  }
  for (const tl of tracked) {
    errors.push(
      ...checkIssueRefs(
        tl,
        parents,
        input.isOpenIssue,
        false,
        needsTracked ? "must cite an open tracking issue (#N)" : undefined
      )
    );
  }
  return errors;
};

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

const checkDeferrals = (
  lines: TextLine[],
  parents: Set<string>,
  input: PrMergeInput
): string[] => {
  const errors: string[] = [];
  let deferralHeading = false;
  for (const entry of lines) {
    const heading = HEADING.test(entry.text)
      ? DEFERRAL_HEADING.exec(entry.text)
      : null;
    if (HEADING.test(entry.text)) {
      deferralHeading = Boolean(heading);
    }
    if (heading && !heading[1]?.trim()) {
      continue;
    }
    if (TRACKED.test(entry.text)) {
      errors.push(...checkIssueRefs(entry, parents, input.isOpenIssue));
    } else if (
      DEFERRAL_LABEL.test(entry.text) ||
      heading ||
      (deferralHeading && BULLET.test(entry.text))
    ) {
      errors.push(
        ...checkIssueRefs(
          entry,
          parents,
          input.isOpenIssue,
          true,
          "defers work without a tracking issue (#N)"
        )
      );
    }
  }
  return errors;
};

export const checkPrForMerge = (input: PrMergeInput): string[] => {
  const lines = unfencedLines(input.body);
  const flat = lines
    .map((l: TextLine): string => l.text.replace(INLINE_CODE, ""))
    .join("\n");
  const closingRefs = new Set([
    ...[...`${input.title ?? ""}\n${flat}`.matchAll(CLOSING_REF)].map(
      (m: RegExpExecArray): string => m[1] ?? ""
    ),
    ...(input.closingIssues ?? []),
  ]);
  const parents = new Set([
    ...closingRefs,
    ...[...flat.matchAll(PARENT_EPIC)].map(
      (m: RegExpExecArray): string => m[1] ?? ""
    ),
  ]);
  const { hasVerdict, verdict, outside } = verdictSectionOf(lines);
  const errors = [
    ...(isNonProductionOnly(input.files)
      ? []
      : checkVerdict(hasVerdict, verdict, lines, parents, input)),
    ...checkClosingRefs(closingRefs, input),
  ];
  errors.push(...checkDeferrals(outside, parents, input));
  return errors;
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

/** The commit in base..head whose tree is `reviewed` merged onto `base`: the reviewed head after a clean rebase. */
export const rebasedReviewOf = (
  base: string,
  reviewed: string,
  head: string,
  cwd?: string
): string | null => {
  const git = (...args: string[]): string | null => {
    const res = runGitProc(cwd ?? ".", args);
    return res.exitCode === 0 ? res.stdout.toString().trim() : null;
  };
  if (git("merge-base", "--is-ancestor", reviewed, head) !== null) {
    return null;
  }
  let tree: string;
  try {
    tree = mergedTreeOf(base, reviewed, cwd);
  } catch {
    return null;
  }
  const commits = git(
    "rev-list",
    "--format=%H %T",
    "--no-commit-header",
    `${base}..${head}`
  );
  const line = commits
    ?.split("\n")
    .find((l: string): boolean => l.endsWith(` ${tree}`));
  return line ? (line.split(" ")[0] ?? null) : null;
};

/** Each commit's message after `from`, up to `to`. */
const messagesBetween = (from: string, to: string): string[] => {
  const res = runGitProc(".", ["log", "--format=%B%x00", `${from}..${to}`]);
  return res.stdout
    .toString()
    .split("\0")
    .map((m: string): string => m.trim())
    .filter(Boolean);
};

/**
 * Why a production head can't merge yet: it lacks the base, or its tree never passed the whole check. The pre-push gate
 * is the merge gate (owner: no CI); a non-production diff skips both (owner, 10 Dec 2026).
 */
const readHeadProblems = (
  files: string[],
  headRefOid: string,
  baseOid: string,
  baseRefName: string,
  ignoreBase: boolean
): string[] => {
  if (ignoreBase || isNonProductionOnly(files)) {
    return [];
  }
  const head = headRefOid.slice(0, 12);
  const problems: string[] = [];
  if (!isBaseInHead(baseOid, headRefOid)) {
    problems.push(
      `head ${head} lacks ${baseRefName} ${baseOid.slice(0, 12)}: rebase onto it and push the landing check again (a clean rebase keeps the verdict)`
    );
  }
  const repo = runOrExit(["git", "rev-parse", "--show-toplevel"]).trim();
  const tree = runOrExit(["git", "rev-parse", `${headRefOid}^{tree}`]).trim();
  const swift = files.some(isSwiftFile);
  if (!hasPassedWhole(repo, tree, { swift })) {
    problems.push(
      `head ${head} never passed the whole check${swift ? " with Swift on macOS" : ""}: push it from its worktree on the land lane (HEAVY_LANE=land)`
    );
  }
  return problems;
};

const FULL_SHA = /^[0-9a-f]{40}$/u;
const WHITESPACE = /\s+/u;
const TRAILER_LINE = /^Merged-through-door:[^\r\n]*/gmu;
const SHORT_SHA_LEN = 12;
const SQUASH_FMT = `--format=${["%H", "%T", "%P", "%s", "%b"].join("%x00")}`;
const isFullSha = (v: unknown): v is string =>
  typeof v === "string" && FULL_SHA.test(v.toLowerCase());
const shortSha = (sha: string): string => sha.slice(0, SHORT_SHA_LEN);
const doorTrailerOf = (head: string, tree?: string): string =>
  doorMergeMessageOf(head.toLowerCase(), tree?.toLowerCase() ?? null);
type ExecFn = (a: string[]) => { code: number; stderr: string; stdout: string };
const runGhOnce: ExecFn = (a: string[]) => execSyncResult(["gh", ...a]);
const runGhRead: ExecFn = (a: string[]) => execGhWithRetry(a);
interface RetiringRow {
  args: string[];
  issue: number;
  max: number;
}
export interface MergeTarget {
  admittedBaseOid: string;
  baseRefName: string;
  cwd?: string;
  expectedTree?: string;
  headRefOid: string;
  label: string;
  number: number;
  passedTree?: string;
  repository: string;
  title?: string;
}
export interface MergePullRequestDeps {
  execMerge?: ExecFn;
  execReadPr?: ExecFn;
  verifySquash?: (target: MergeTarget, squashSha: string) => string[];
}
export interface MergePullRequestOutcome {
  exitCode: number;
  isReconciled: boolean;
  squashSha?: string;
  stderr: string;
  stdout: string;
}

const failMerge = (
  t: MergeTarget,
  m: ReturnType<ExecFn>,
  detail: string | string[],
  opts: { exitCode?: number; isReconciled: boolean; squashSha?: string }
): MergePullRequestOutcome => {
  const tree = t.passedTree ?? t.expectedTree;
  const note =
    tree === undefined
      ? ""
      : ` (${t.passedTree === undefined ? "merged" : "tested"} tree ${shortSha(tree)})`;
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
  const wantTree = (t.passedTree ?? t.expectedTree)?.toLowerCase();
  const got = [...rest.join("\0").matchAll(TRAILER_LINE)].map(
    (x: RegExpExecArray): string => x[0].trimEnd()
  );
  const want = doorTrailerOf(t.headRefOid, t.passedTree);
  return [
    ...(c.trim().toLowerCase() === squash
      ? []
      : [`inspected commit ${shortSha(c.trim())} != reported squash ${s}`]),
    ...checkSquashParent(t.admittedBaseOid, s, p),
    ...(wantTree !== undefined && tr.trim().toLowerCase() !== wantTree
      ? [
          `squash ${s} tree ${shortSha(tr.trim())} != ${t.passedTree === undefined ? "expected merged tree" : "tested tree"} ${shortSha(wantTree)}`,
        ]
      : []),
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
): string | [string, string] => {
  const f = runGitProc(cwd, baseFetchOf(baseRef).slice(1));
  if (f.exitCode !== 0) {
    const err = f.stderr.toString().trim();
    return `failed to fetch origin/${baseRef} after merge: ${err.length > 0 ? err : String(f.exitCode)}`;
  }
  const ref = `refs/remotes/origin/${baseRef}`;
  const p = runGitProc(cwd, ["rev-parse", "--verify", "--quiet", ref]);
  const oid = p.exitCode === 0 ? p.stdout.toString().trim().toLowerCase() : "";
  return isFullSha(oid) ? [ref, oid] : `could not resolve ${ref} after merge`;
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
  const [ref, remoteBase] = base;
  const squash = sha.toLowerCase();
  const reach = isBaseInHead(squash, ref, t.cwd ?? ".")
    ? []
    : [
        `squash ${shortSha(squash)} is not reachable from origin/${t.baseRefName} (${shortSha(remoteBase)})`,
      ];
  const got = checkSquashCommit(t, t.cwd ?? ".", squash);
  return got === undefined
    ? reach.concat(
        reach.length > 0
          ? []
          : [`could not inspect remote squash ${shortSha(squash)}`]
      )
    : [...reach, ...got];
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

/** Single-shot REST squash merge (never blindly retried) with remote squash verification on normal and lost-response paths. */
export const mergeAndVerifyPullRequest = (
  t: MergeTarget,
  deps: MergePullRequestDeps = {}
): MergePullRequestOutcome => {
  const m = (deps.execMerge ?? runGhOnce)([
    "api",
    "-X",
    "PUT",
    `repos/${t.repository}/pulls/${t.number}/merge`,
    ...[
      "merge_method=squash",
      `sha=${t.headRefOid}`,
      `commit_title=${t.title ?? ""} (#${t.number})`,
      `commit_message=${doorTrailerOf(t.headRefOid, t.passedTree)}`,
    ].flatMap((x: string): string[] => ["-f", x]),
  ]);
  const res = resolveMergeSquash(t, m, deps);
  if (typeof res === "string") {
    return failMerge(t, m, res, { isReconciled: true });
  }
  const [isReconciled, squashSha] = res;
  const errs = (deps.verifySquash ?? verifyRemoteSquash)(t, squashSha);
  if (errs.length > 0) {
    return failMerge(t, m, errs, { exitCode: 1, isReconciled, squashSha });
  }
  const stdout =
    m.code === 0 && m.stdout.length > 0
      ? m.stdout
      : `Verified remote squash ${squashSha} on origin/${t.baseRefName} for ${t.label}\n`;
  return { exitCode: 0, isReconciled, squashSha, stderr: "", stdout };
};

const mergePullRequest = (target: MergeTarget): never => {
  const { exitCode, stderr, stdout } = mergeAndVerifyPullRequest(target);
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exit(exitCode);
};

const main = (): void => {
  const usage = "Usage: tools/merge-pr.sh <pr> [--check-only [--ignore-base]]";
  const parsed = parseScriptArgs({
    allowPositionals: true,
    options: {
      "check-only": { type: "boolean" },
      "ignore-base": { type: "boolean" },
    },
    usage,
  });
  const checkOnly = Boolean(parsed.values["check-only"]);
  const ignoreBase = Boolean(parsed.values["ignore-base"]);
  const [pr, ...extra] = parsed.positionals;
  // The door writes the squash commit itself: a caller's --body or a branch commit can't carry a closing keyword.
  if (!pr || pr.startsWith("-") || extra.length > 0) {
    console.error(usage);
    process.exit(2);
  }
  if (ignoreBase && !checkOnly) {
    console.error("--ignore-base is only allowed with --check-only");
    process.exit(2);
  }
  const prFields =
    "baseRefName,body,closingIssuesReferences,headRefOid,number,title,url";
  const data = JSON.parse(gh("pr", "view", pr, "--json", prFields)) as {
    baseRefName?: string;
    body?: string;
    closingIssuesReferences?: { number: number }[];
    headRefOid?: string;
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
  const baseOid = runOrExit(["git", "rev-parse", baseRef]).trim();
  const readIssue = issueReaderOf(repository);
  const { headRefOid } = data;
  const errors: string[] = [];
  // Its landing check ran on its head: only a head holding the current base proves what main becomes (10 Dec: two
  // PRs, each green on an older main, broke main together). Non-production PRs run no landing check.
  errors.push(
    ...readHeadProblems(files, headRefOid, baseOid, baseRefName, ignoreBase)
  );
  let retiringIssues = new Set<number>();
  let mergedTree: string | undefined;
  try {
    const tree = mergedTreeOf(baseOid, data.headRefOid);
    mergedTree = tree;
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
    errors.push(...retiring.errors);
    retiringIssues = retiring.issues;
    errors.push(...checkBaselinesMerge(baseOid, tree));
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  errors.push(
    ...checkPrForMerge({
      body,
      closingIssues,
      commitsAfter: (head: string): string[] | null => {
        // Rebased onto the base after review: the commit whose tree is the reviewed head merged onto the base stands
        // for it, so a clean rebase needs no re-review while any extra edit still does.
        const rebased = rebasedReviewOf(baseOid, head, headRefOid);
        if (rebased) {
          return messagesBetween(rebased, headRefOid);
        }
        const res = execSyncResult([
          "gh",
          "api",
          `repos/{owner}/{repo}/compare/${head}...${headRefOid}`,
        ]);
        if (res.code !== 0) {
          return null;
        }
        const cmp = JSON.parse(res.stdout) as {
          status?: string;
          commits?: { commit: { message: string } }[];
        };
        return cmp.status === "ahead"
          ? (cmp.commits ?? []).map(
              (c: { commit: { message: string } }): string => c.commit.message
            )
          : null;
      },
      files,
      headRefOid: data.headRefOid,
      isOpenIssue: (id: string): boolean => readIssue(id).isOpen,
      issueBody: (id: string): string | null => readIssue(id).body,
      retiringIssues,
      title: data.title,
    })
  );
  if (reportDoorResult("merge", data.url || pr, errors, checkOnly)) {
    return;
  }
  const refApi = `repos/${repository}/git/ref/heads/${baseRefName}`;
  const currentBase = gh("api", refApi, "--jq", ".object.sha").trim();
  const moved =
    "base moved after retirement checks; check the new merged tree before merging";
  reportDoorResult(
    "merge",
    data.url || pr,
    currentBase === baseOid ? [] : [moved],
    false
  );
  const passedTree = isNonProductionOnly(files)
    ? undefined
    : runOrExit(["git", "rev-parse", `${data.headRefOid}^{tree}`]).trim();
  mergePullRequest({
    admittedBaseOid: baseOid,
    baseRefName,
    expectedTree: passedTree ?? mergedTree,
    headRefOid: data.headRefOid,
    label: data.url ?? pr,
    number: data.number,
    passedTree,
    repository,
    title: data.title,
  });
};

if (import.meta.main) {
  main();
}
