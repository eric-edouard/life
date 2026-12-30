import process from "node:process";

import { git as runGitProc } from "@life/server/src/core/git";
import { z } from "zod";

import policy from "../../.work-on-code.json" with { type: "json" };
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
  blockersOf,
  execGhWithRetry,
  fetchPastRefRace,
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
import {
  createGitHubStaticGateReader,
  ensureStaticCheckForMerge,
} from "./static-gate";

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

/** Code a person can see or feel in the iPhone, Mac or Android app. */
const APP_CODE =
  /^apps\/(?:ios\/(?:Life|LifeUI|LifeSettingsUI|Shared|Widgets|Watch|Share|NotificationContent|NotificationService|(?:Kit|LifeWire)\/Sources)|android\/(?:app|wear|watch)\/src\/main)\//u;

/** An app change says what happens on all three apps, one line each, so none is forgotten (the owner, 28 Dec 2026). */
const appPlatformProblemsOf = (
  lines: TextLine[],
  files: string[]
): string[] => {
  if (!files.some((file: string): boolean => APP_CODE.test(file))) {
    return [];
  }
  const missing = ["iPhone", "Mac app", "Android"].filter(
    (app: string): boolean =>
      !lines.some((l: TextLine): boolean =>
        new RegExp(
          `^\\s*(?:[-*]\\s+)?(?:\\*\\*)?${app}(?::\\*\\*|\\*\\*:|:)\\s*[^\\s*]`,
          "iu"
        ).test(l.text)
      )
  );
  return missing.length === 0
    ? []
    : [
        `This changes the app: the PR body needs one line each for \`iPhone:\`, \`Mac app:\` and \`Android:\` saying what changes there and how it was checked, or why nothing does (missing: ${missing.join(", ")}). apps/ios/Life also builds the Mac app: build it too.`,
      ];
};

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
  return [
    ...blockersOf(lines),
    ...checkClosingRefs(closingRefs, input),
    ...(input.baseRefName === "main"
      ? appPlatformProblemsOf(lines, input.files)
      : []),
  ];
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
  isExclusion: pattern.startsWith("!"),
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

const normalizeRetiringBase = (baseRaw: string, headRaw: string): string => {
  try {
    const headList = JSON.parse(headRaw) as RetiringRow[];
    const baseList = JSON.parse(baseRaw) as RetiringRow[];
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

const PrViewSchema = z.object({
  author: z.object({ login: z.string().optional() }).optional(),
  baseRefName: z.string().optional(),
  body: z.string().optional(),
  closingIssuesReferences: z.array(z.object({ number: z.number() })).optional(),
  headRefName: z.string().optional(),
  headRefOid: z.string().optional(),
  headRepository: z.object({ nameWithOwner: z.string().optional() }).optional(),
  isCrossRepository: z.boolean().optional(),
  mergeable: z.string().optional(),
  number: z.number().optional(),
  state: z.string().optional(),
  title: z.string().optional(),
  url: z.string().optional(),
});

type PrViewData = z.infer<typeof PrViewSchema>;

const PR_VIEW_FIELDS =
  "author,baseRefName,body,closingIssuesReferences,headRefName,headRefOid,headRepository,isCrossRepository,mergeable,number,state,title,url";

const snapshotOfPr = (data: PrViewData): PrSnapshot => ({
  baseRefName:
    data.baseRefName !== undefined && data.baseRefName !== ""
      ? data.baseRefName
      : "main",
  body: data.body ?? "",
  headRefOid: (data.headRefOid ?? "").toLowerCase(),
  mergeable: data.mergeable ?? "",
  state: data.state ?? "",
  title: data.title ?? "",
});

const PR_REFETCH_TIMEOUT_MS = 15_000;

const parsePrViewJson = (raw: string): PrViewData | undefined => {
  try {
    const parsed = PrViewSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

/** Static dispatch/wait is restricted strictly to `--prepare` (outside the publication lock); locked merges and `--check-only` are verify-only. */
export const isStaticGateReadOnly = (
  prepare: boolean,
  hasPriorErrors: boolean
): boolean => !prepare || hasPriorErrors;

const readPrViewSafe = (pr: string): PrViewData | undefined => {
  const res = execGhWithRetry(["pr", "view", pr, "--json", PR_VIEW_FIELDS], {
    exec: (cmd) => execSyncResult(cmd, { timeout: PR_REFETCH_TIMEOUT_MS }),
  });
  return res.code === 0 ? parsePrViewJson(res.stdout) : undefined;
};

const main = (): void => {
  const { checkOnly, ignoreBase, pr, prepare } = parseMergeArgs();
  const data = parsePrViewJson(gh("pr", "view", pr, "--json", PR_VIEW_FIELDS));
  if (data === undefined) {
    process.stderr.write(`gh pr view ${pr} returned invalid PR JSON\n`);
    process.exit(1);
  }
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
  if (baseRefName === "main" && !ignoreBase) {
    const staticReader = createGitHubStaticGateReader(repository);
    // Restrict static dispatch/wait strictly to --prepare (outside flock); locked merges and --check-only are verify-only.
    const staticOutcome = ensureStaticCheckForMerge({
      baseOid,
      body,
      dispatchStaticWorkflow: staticReader.dispatchStaticWorkflow,
      files,
      headRefName: data.headRefName ?? "",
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
      const refreshed = readPrViewSafe(pr);
      errors.push(
        ...checkPostWaitPrPreconditions(
          snapshotOfPr(data),
          refreshed === undefined ? undefined : snapshotOfPr(refreshed)
        )
      );
    }
  }
  if (reportDoorResult("merge", data.url || pr, errors, checkOnly || prepare)) {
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
    data.author?.login ?? ""
  );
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
