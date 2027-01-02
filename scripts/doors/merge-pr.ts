import { readFileSync } from "node:fs";
import process from "node:process";

import { git as runGitProc } from "@life/server/src/core/git";
import { z } from "zod";

import { checkBaselinesMerge } from "../gates/baselines";
import { canRaiseBaselines, readChangedPaths } from "../gates/check-scope";
import { hasPublicationProof } from "../gates/check-trees";
import type { RetiringEntry } from "../gates/retiring";
import {
  checkRetiringMerge,
  mergedTreeOf,
  readRetiringAt,
  runGitGrep,
} from "../gates/retiring";
import { execSyncResult } from "../shared/script-cli";
import { creditLinesOf, readCommitAuthors } from "./commit-credits";
import {
  baseFetchOf,
  execGhWithRetry,
  fetchPastRefRace,
  isBaseInHead,
  parseMergeArgs,
  readPrFiles,
  readRepository,
  reportDoorResult,
  runOrExit,
} from "./door-helpers";
import type { PrMergeInput } from "./merge-pr-checks";
import {
  checkPrForMerge,
  gh,
  issueReaderOf,
  parseJson,
} from "./merge-pr-checks";
import { FULL_SHA, reviewEvidenceOf } from "./merge-pr-review";
import { doorMergeMessageOf, reviewedLandingMessageOf } from "./merge-trace";
import {
  createGitHubStaticGateReader,
  ensureStaticCheckForMerge,
} from "./static-gate";

export type { PrMergeInput } from "./merge-pr-checks";
export { checkPrForMerge, isOpenIssueJson } from "./merge-pr-checks";
export { isStrictPath, reviewEvidenceOf } from "./merge-pr-review";

const SHORT_SHA_LEN = 12;
const WHITESPACE = /\s+/u;
const TRAILER_LINE = /^(?:Merged-through-door|Reviewed-landing):[^\r\n]*/gmu;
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
  /** A line for each commit author but the PR's opener (`creditLinesOf`). */
  credits?: string[];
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

/** What a commit changes, exactly: each path with its old and new mode and blob. Undefined when Git can't say. */
const deltaOf = (cwd: string, from: string, to: string): string | undefined => {
  const r = runGitProc(cwd, [
    "diff-tree",
    "-r",
    "-z",
    "--raw",
    "--no-abbrev",
    "--no-renames",
    "--ignore-submodules=none",
    from,
    to,
  ]);
  // One character per byte: UTF-8 would read two different odd path names as the same one.
  return r.exitCode === 0 ? r.stdout.toString("latin1") : undefined;
};

/**
 * Main only: another computer landed first, and GitHub put this squash on top of that newer main. It is this PR exactly
 * when it has one parent, that parent descends from the admitted base, and it changes the same blobs as the admitted
 * tree: a path the newer main also changed has another old blob, so it never matches.
 */
const isOnNewerMain = (
  t: MergeTarget,
  cwd: string,
  tree: string,
  parent: string
): boolean => {
  if (
    t.baseRefName !== "main" ||
    !isFullSha(parent) ||
    parent === t.admittedBaseOid.toLowerCase() ||
    !isBaseInHead(t.admittedBaseOid, parent, cwd)
  ) {
    return false;
  }
  const admitted = deltaOf(cwd, t.admittedBaseOid, t.expectedTree);
  return admitted !== undefined && admitted === deltaOf(cwd, parent, tree);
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
  const isMoved = isOnNewerMain(t, cwd, tr.trim(), p.trim().toLowerCase());
  return [
    ...(c.trim().toLowerCase() === squash
      ? []
      : [`inspected commit ${shortSha(c.trim())} != reported squash ${s}`]),
    ...(isMoved ? [] : checkSquashParent(t.admittedBaseOid, s, p)),
    ...(isMoved || tr.trim().toLowerCase() === wantTree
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
  const f = fetchPastRefRace(() =>
    runGitProc(cwd, baseFetchOf(baseRef).slice(1))
  );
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
    return [`remote squash SHA "${String(sha)}" is not a 40-hex SHA`];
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

/** The exit code for a merge GitHub refused with nothing landed: publication.py then clears its own record. */
export const MERGE_REFUSED_EXIT = 86;
const REFUSED_STATUS = new Set(["405", "409"]);
const STATUS_LINE = /^HTTP\/[\d.]+ (?<status>\d{3})\b/u;
const HEADERS_END = /\r?\n\r?\n/u;

/** `gh api --include` prints the status line and headers first, so the status is read, never guessed from error text. */
const splitResponse = (raw: string): { body: string; status: string } => {
  const status = STATUS_LINE.exec(raw)?.groups?.status ?? "";
  const end = status === "" ? null : HEADERS_END.exec(raw);
  return {
    body: end === null ? raw : raw.slice(end.index + end[0].length),
    status,
  };
};

const resolveMergeSquash = (
  t: MergeTarget,
  m: ReturnType<ExecFn>,
  status: string,
  deps: MergePullRequestDeps
): [boolean, string] | string | { refused: string } => {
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
  if (!obj.merged && m.code !== 0 && REFUSED_STATUS.has(status)) {
    return {
      refused: `GitHub refused the merge of ${t.label} (HTTP ${status}) and nothing landed, most often because ${t.baseRefName} just moved. Run tools/merge-pr.sh ${t.number} again.`,
    };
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
        ...(t.credits ?? []),
      ].join("\n")}`,
    ].flatMap((x: string): string[] => ["-f", x]),
    "--include",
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

const isOnAdmittedBase = (t: MergeTarget, squash: string): boolean =>
  runGitProc(t.cwd ?? ".", ["rev-parse", `${squash}^`])
    .stdout.toString()
    .trim() === t.admittedBaseOid.toLowerCase();

/** Single-shot REST squash merge (never blindly retried) with remote squash verification on normal and lost-response paths. */
export const mergeAndVerifyPullRequest = (
  t: MergeTarget,
  deps: MergePullRequestDeps = {}
): MergePullRequestOutcome => {
  const raw = (deps.execMerge ?? runGhOnce)(mergeArgs(t));
  const { body, status } = splitResponse(raw.stdout);
  // Only a refusal read here may use its code, whatever gh itself exits with.
  const code = raw.code === MERGE_REFUSED_EXIT ? 1 : raw.code;
  const m = { ...raw, code, stdout: body };
  const res = resolveMergeSquash(t, m, status, deps);
  if (typeof res === "object" && "refused" in res) {
    const stderr = `${[m.stderr.trim(), res.refused].filter(Boolean).join("\n")}\n`;
    const exitCode = MERGE_REFUSED_EXIT;
    return { exitCode, isReconciled: true, stderr, stdout: "" };
  }
  if (typeof res === "string") {
    return failMerge(t, m, res, { isReconciled: true });
  }
  const [isReconciled, squashSha] = res;
  const errs = verifyRemoteSquash(t, squashSha);
  if (errs.length > 0) {
    return failMerge(t, m, errs, { exitCode: 1, isReconciled, squashSha });
  }
  const isOnBase = isOnAdmittedBase(t, squashSha);
  const verified = `Verified remote squash ${squashSha} on origin/${t.baseRefName} for ${t.label}${isOnBase ? "" : ` (on a newer main than ${shortSha(t.admittedBaseOid)}: another landing came first)`}\n`;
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

const RetiringRowSchema = z
  .object({
    args: z.array(z.string()),
    issue: z.number().optional(),
    max: z.number(),
  })
  .loose();

const normalizeRetiringBase = (baseRaw: string, headRaw: string): string => {
  try {
    const headList = RetiringRowSchema.array().parse(JSON.parse(headRaw));
    const baseList = RetiringRowSchema.array().parse(JSON.parse(baseRaw));
    const headKeys = new Set(
      headList.map((e: RetiringRow): string =>
        JSON.stringify([e.issue ?? null, e.args])
      )
    );
    const headByPat = new Map(
      headList.map((e: RetiringRow): [string, RetiringRow] => [
        `${e.issue ?? ""}\0${e.args[0]}`,
        e,
      ])
    );
    return JSON.stringify(
      baseList.map((e: RetiringRow): RetiringRow => {
        if (headKeys.has(JSON.stringify([e.issue ?? null, e.args]))) {
          return e;
        }
        const moved = headByPat.get(`${e.issue ?? ""}\0${e.args[0]}`);
        return moved && moved.max === e.max ? { ...e, args: moved.args } : e;
      })
    );
  } catch {
    return baseRaw;
  }
};

const checkRetiringForMerge = (baseOid: string, tree: string) => {
  const readRetiringSide = (ref: string): string => {
    const moved = runGitProc(".", [
      "show",
      `${ref}:scripts/gates/retiring.json`,
    ]);
    return moved.exitCode === 0 ? moved.stdout.toString() : readRetiringAt(ref);
  };
  const baseRaw = readRetiringSide(baseOid);
  const headRaw = readRetiringSide(tree);
  const normBaseRaw = normalizeRetiringBase(baseRaw, headRaw);
  const retiring = checkRetiringMerge(
    (side: "base" | "head"): string =>
      side === "base" ? normBaseRaw : headRaw,
    (grepArgs: string[], side: "base" | "head") =>
      runGitGrep([...grepArgs, ":!scripts/gates/retiring.json"], {
        ref: side === "base" ? baseOid : tree,
      })
  );
  for (const item of retiring.listed) {
    process.stdout.write(`listed: ${item}\n`);
  }
  return retiring;
};

export interface PrSnapshot {
  baseRefName: string;
  body: string;
  headRefOid: string;
  mergeable: string;
  state: string;
  title: string;
}

/** Re-verifies mutable PR preconditions after waiting on CI so stale evidence can never land a newer or altered head. */
export const checkPostWaitPrPreconditions = (
  before: PrSnapshot,
  after: PrSnapshot | undefined
): string[] => {
  if (after === undefined) {
    return [
      "Could not re-fetch PR state after waiting for static checks; refusing to merge",
    ];
  }
  const problems: string[] = [];
  if (after.headRefOid.toLowerCase() !== before.headRefOid.toLowerCase()) {
    problems.push(
      `PR head moved while waiting for static checks (${shortSha(before.headRefOid)} -> ${shortSha(after.headRefOid)}); re-run tools/merge-pr.sh to review and verify the new head`
    );
  }
  if (after.state.toUpperCase() !== "OPEN") {
    problems.push(
      `PR is no longer OPEN after waiting for static checks (state: ${after.state || "unknown"})`
    );
  }
  if (after.baseRefName !== before.baseRefName) {
    problems.push(
      `PR base branch changed while waiting for static checks (${before.baseRefName} -> ${after.baseRefName})`
    );
  }
  if (after.mergeable.toUpperCase() === "CONFLICTING") {
    problems.push(
      "PR became CONFLICTING while waiting for static checks; resolve conflicts and re-run"
    );
  }
  if (after.body !== before.body || after.title !== before.title) {
    problems.push(
      "PR title or body changed while waiting for static checks; re-run tools/merge-pr.sh to re-verify admission"
    );
  }
  return problems;
};

const RestPrSchema = z.object({
  base: z
    .object({
      ref: z.string().optional(),
      repo: z
        .object({ full_name: z.string().nullable().optional() })
        .nullable()
        .optional(),
      sha: z.string().optional(),
    })
    .optional(),
  body: z.string().nullable().optional(),
  draft: z.boolean().optional(),
  head: z
    .object({
      ref: z.string().optional(),
      repo: z
        .object({ full_name: z.string().nullable().optional() })
        .nullable()
        .optional(),
      sha: z.string().optional(),
    })
    .optional(),
  html_url: z.string().optional(),
  mergeable: z.boolean().nullable().optional(),
  merged: z.boolean().optional(),
  number: z.number().optional(),
  state: z.string().optional(),
  title: z.string().nullable().optional(),
  user: z
    .object({ login: z.string().nullable().optional() })
    .nullable()
    .optional(),
});

export interface PrRestData {
  author: { login?: string };
  baseRefName: string;
  body: string;
  headRefName: string;
  headRefOid: string;
  headRepository?: { nameWithOwner?: string };
  isCrossRepository: boolean;
  isDraft: boolean;
  mergeable: "CONFLICTING" | "MERGEABLE" | "UNKNOWN";
  number?: number;
  state: string;
  title: string;
  url?: string;
}

const mapRestState = (state: string | undefined, merged?: boolean): string => {
  const lower = (state ?? "").toLowerCase();
  if (lower === "open") {
    return "OPEN";
  }
  if (lower === "closed") {
    return merged === true ? "MERGED" : "CLOSED";
  }
  return lower.toUpperCase();
};

const mapRestMergeable = (
  mergeable: boolean | null | undefined
): "CONFLICTING" | "MERGEABLE" | "UNKNOWN" => {
  if (mergeable === true) {
    return "MERGEABLE";
  }
  if (mergeable === false) {
    return "CONFLICTING";
  }
  return "UNKNOWN";
};

export const parseRestPrJson = (raw: string): PrRestData | undefined => {
  try {
    const parsed = RestPrSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      return undefined;
    }
    const d = parsed.data;
    const headRepo = d.head?.repo?.full_name ?? undefined;
    const baseRepo = d.base?.repo?.full_name ?? undefined;
    const isCrossRepository =
      headRepo === undefined ||
      headRepo === "" ||
      baseRepo === undefined ||
      baseRepo === "" ||
      headRepo.toLowerCase() !== baseRepo.toLowerCase();
    return {
      author: { login: d.user?.login ?? undefined },
      baseRefName: d.base?.ref ?? "",
      body: d.body ?? "",
      headRefName: d.head?.ref ?? "",
      headRefOid: d.head?.sha ?? "",
      headRepository:
        headRepo === undefined ? undefined : { nameWithOwner: headRepo },
      isCrossRepository,
      isDraft: Boolean(d.draft),
      mergeable: mapRestMergeable(d.mergeable),
      number: d.number,
      state: mapRestState(d.state, d.merged),
      title: d.title ?? "",
      url: d.html_url,
    };
  } catch {
    return undefined;
  }
};

const snapshotOfPr = (data: PrRestData): PrSnapshot => ({
  baseRefName: data.baseRefName !== "" ? data.baseRefName : "main",
  body: data.body,
  headRefOid: data.headRefOid.toLowerCase(),
  mergeable: data.mergeable,
  state: data.state,
  title: data.title,
});

const PR_REFETCH_TIMEOUT_MS = 15_000;
const PR_NUMBER_INPUT = /^(?:https?:\/\/[^/]+\/[^/]+\/[^/]+\/pull\/|#)?(\d+)$/u;

/** Reads the locked admitted base SHA recorded by `publication.py` under `flock`. */
export const readLockedPublicationBase = (
  recordPath: string | undefined,
  pr: string,
  baseRefName: string
): string | undefined => {
  if (recordPath === undefined || recordPath === "") {
    return undefined;
  }
  try {
    const raw = parseJson(readFileSync(recordPath, "utf8"));
    if (
      raw?.phase === "preparing" &&
      String(raw.target) === pr &&
      raw.branch === baseRefName &&
      isFullSha(raw.base)
    ) {
      return raw.base.toLowerCase();
    }
  } catch {
    return undefined;
  }
  return undefined;
};

/** Static dispatch/wait is restricted strictly to `--prepare` (outside the publication lock); locked merges and `--check-only` are verify-only. */
export const isStaticGateReadOnly = (
  prepare: boolean,
  hasPriorErrors: boolean
): boolean => !prepare || hasPriorErrors;

const readPrRestSafe = (
  prNumber: string,
  repository: string
): PrRestData | undefined => {
  const res = execGhWithRetry(
    ["api", `repos/${repository}/pulls/${prNumber}`],
    {
      exec: (cmd) => execSyncResult(cmd, { timeout: PR_REFETCH_TIMEOUT_MS }),
    }
  );
  return res.code === 0 ? parseRestPrJson(res.stdout) : undefined;
};

const main = (): void => {
  const { checkOnly, ignoreBase, pr, prepare } = parseMergeArgs();
  const prNumber = PR_NUMBER_INPUT.exec(pr)?.[1];
  if (prNumber === undefined) {
    process.stderr.write(`Expected a numeric PR number, got: ${pr}\n`);
    process.exit(2);
  }
  const repository = readRepository();
  const data = parseRestPrJson(
    gh("api", `repos/${repository}/pulls/${prNumber}`)
  );
  if (data === undefined) {
    process.stderr.write(
      `gh api repos/${repository}/pulls/${prNumber} returned invalid PR JSON\n`
    );
    process.exit(1);
  }
  if (
    !(data.number !== undefined && data.number !== 0 && data.headRefOid !== "")
  ) {
    process.stderr.write(
      `gh api repos/${repository}/pulls/${prNumber} returned no PR number or headRefOid\n`
    );
    process.exit(1);
  }
  const files = readPrFiles(data.number, repository);
  const body = data.body;
  const baseRefName = data.baseRefName !== "" ? data.baseRefName : "main";
  runOrExit(baseFetchOf(baseRefName, `refs/pull/${data.number}/head`));
  // FETCH_HEAD has one line per fetch: resolve the base explicitly, never depend on its order.
  const baseRef = `origin/${baseRefName}`;
  const lockedBaseOid =
    checkOnly || prepare
      ? undefined
      : readLockedPublicationBase(
          process.env.LIFE_PUBLICATION_RECORD,
          String(data.number),
          baseRefName
        );
  const baseOid =
    lockedBaseOid ??
    runOrExit(["git", "rev-parse", baseRef]).trim().toLowerCase();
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
    const retiring = checkRetiringForMerge(baseOid, tree);
    errors.push(...retiring.errors);
    retiringIssues = retiring.issues;
    if (canRaiseBaselines(files)) {
      errors.push(...checkBaselinesMerge(baseOid, tree));
    }
    if (baseRefName === "main" && !ignoreBase && files.length > 0) {
      const scrubResult = execSyncResult([
        "bun",
        `${import.meta.dir}/../gates/scrub-check.ts`,
        "--ref",
        tree,
        "--",
        ...files,
      ]);
      if (scrubResult.code !== 0) {
        errors.push(
          scrubResult.stderr.trim() ||
            "PR failed scrub-check (personal traces or credentials found)"
        );
      }
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  errors.push(
    ...checkPrForMerge({
      baseOid,
      baseRefName,
      body,
      files,
      headRefOid,
      isOpenIssue: (id: string): boolean => readIssue(id).isOpen,
      issueBody: (id: string): string | null => readIssue(id).body,
      mergeBaseOid,
      retiringIssues,
      title: data.title,
    })
  );
  if (baseRefName === "main" && !ignoreBase) {
    const staticReader = createGitHubStaticGateReader(repository);
    // Restrict static dispatch/wait strictly to --prepare (outside flock); locked merges and --check-only are verify-only.
    const staticOutcome = ensureStaticCheckForMerge({
      baseOid,
      body,
      dispatchStaticWorkflow: staticReader.dispatchStaticWorkflow,
      files,
      headRefName: data.headRefName,
      headRefOid,
      headRepositoryNameWithOwner: data.headRepository?.nameWithOwner,
      isBaseShaStaticRed: staticReader.isBaseShaStaticRed,
      isCrossRepository: data.isCrossRepository,
      isReadOnly: isStaticGateReadOnly(prepare, errors.length > 0),
      mergeBaseOid,
      readJobs: staticReader.readJobs,
      readRuns: staticReader.readRuns,
      repository,
    });
    errors.push(...staticOutcome.errors);
    if (staticOutcome.waited && errors.length === 0) {
      const refreshed = readPrRestSafe(prNumber, repository);
      errors.push(
        ...checkPostWaitPrPreconditions(
          snapshotOfPr(data),
          refreshed === undefined ? undefined : snapshotOfPr(refreshed)
        )
      );
    }
  }
  const prLabel = data.url !== undefined && data.url !== "" ? data.url : pr;
  if (reportDoorResult("merge", prLabel, errors, checkOnly || prepare)) {
    if (
      checkOnly &&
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
  const credits = creditLinesOf(
    readCommitAuthors(data.number, repository),
    data.author.login ?? ""
  );
  const refApi = `repos/${repository}/git/ref/heads/${baseRefName}`;
  const currentBase = gh("api", refApi, "--jq", ".object.sha")
    .trim()
    .toLowerCase();
  const moved =
    "base moved after retirement checks; check the new merged tree before merging";
  reportDoorResult(
    "merge",
    prLabel,
    currentBase === baseOid ? [] : [moved],
    false
  );
  mergePullRequest({
    admittedBaseOid: baseOid,
    baseRefName,
    credits,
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
