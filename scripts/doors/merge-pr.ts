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

const checkIssueRefs = (
  { line, text }: { line: number; text: string },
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
  verdict: { line: number; text: string }[],
  lines: { line: number; text: string }[],
  parents: Set<string>,
  input: PrMergeInput
): string[] => {
  if (!hasVerdict) {
    return ["missing ## Debt verdict section in PR body"];
  }
  const section = verdict
    .map((l: { line: number; text: string }): string => l.text)
    .join("\n");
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
  const tracked = verdict.filter((l: { line: number; text: string }): boolean =>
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
  lines: { line: number; text: string }[],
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
    .map((l: { line: number; text: string }): string =>
      l.text.replace(INLINE_CODE, "")
    )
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

const parseIssueJson = (
  raw: string
): { body: string | null; isOpen: boolean } => {
  try {
    const d = JSON.parse(raw) as {
      body?: string | null;
      html_url?: string;
      pull_request?: unknown;
      state?: string;
      url?: string;
    };
    const isPr =
      Boolean(d.pull_request) ||
      (typeof d.url === "string" && d.url.includes("/pull/")) ||
      (typeof d.html_url === "string" && d.html_url.includes("/pull/"));
    return {
      body: d.body ?? null,
      isOpen: d.state?.toLowerCase() === "open" && !isPr,
    };
  } catch {
    return { body: null, isOpen: false };
  }
};

export const isOpenIssueJson = (raw: string): boolean =>
  parseIssueJson(raw).isOpen;

const gh = (...args: string[]): string => runGhOrExit(args);

const issueReaderOf = (
  repository: string
): ((id: string) => { body: string | null; isOpen: boolean }) => {
  const cache = new Map<string, { body: string | null; isOpen: boolean }>();
  return (id: string): { body: string | null; isOpen: boolean } => {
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

/**
 * Squash-merges over REST on the checked head, the message carrying the door's trailer (`merge-trace.ts`): a squash
 * without it came in some other way. `tree` is the head's passed tree, or null when no landing check applies.
 */
const mergePullRequest = (
  repository: string,
  data: { headRefOid: string; number: number; title?: string },
  tree: string | null
): never => {
  const merge = execGhWithRetry([
    "api",
    "-X",
    "PUT",
    `repos/${repository}/pulls/${data.number}/merge`,
    "-f",
    "merge_method=squash",
    "-f",
    `sha=${data.headRefOid}`,
    "-f",
    `commit_title=${data.title ?? ""} (#${data.number})`,
    "-f",
    `commit_message=${doorMergeMessageOf(data.headRefOid, tree)}`,
  ]);
  if (merge.code !== 0) {
    // A retry after a lost response can return 405 / already merged: confirm merged state before failing.
    const state = execGhWithRetry([
      "api",
      `repos/${repository}/pulls/${data.number}`,
      "--jq",
      ".merged",
    ]);
    if (state.code === 0 && state.stdout.trim() === "true") {
      process.exit(0);
    }
  }
  if (merge.stdout) {
    process.stdout.write(merge.stdout);
  }
  if (merge.stderr) {
    process.stderr.write(merge.stderr);
  }
  process.exit(merge.code);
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
  const data = JSON.parse(
    gh(
      "pr",
      "view",
      pr,
      "--json",
      "baseRefName,body,closingIssuesReferences,headRefOid,number,title,url"
    )
  ) as {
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
  const baseOid = runOrExit([
    "git",
    "rev-parse",
    `origin/${baseRefName}`,
  ]).trim();
  const readIssue = issueReaderOf(repository);
  const { headRefOid } = data;
  const errors: string[] = [];
  // Its landing check ran on its head: only a head holding the current base proves what main becomes (10 Dec: two
  // PRs, each green on an older main, broke main together). Non-production PRs run no landing check.
  errors.push(
    ...readHeadProblems(files, headRefOid, baseOid, baseRefName, ignoreBase)
  );
  let retiringIssues = new Set<number>();
  try {
    const tree = mergedTreeOf(baseOid, data.headRefOid);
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
      const headList = JSON.parse(headRaw) as {
        issue: number;
        args: string[];
        max: number;
      }[];
      const baseList = JSON.parse(baseRaw) as {
        issue: number;
        args: string[];
        max: number;
      }[];
      const headKeys = new Set(
        headList.map(
          (e: { issue: number; args: string[]; max: number }): string =>
            JSON.stringify([e.issue, e.args])
        )
      );
      const headByPat = new Map(
        headList.map(
          (e: {
            issue: number;
            args: string[];
            max: number;
          }): [string, { issue: number; args: string[]; max: number }] => [
            `${e.issue}\0${e.args[0]}`,
            e,
          ]
        )
      );
      normBaseRaw = JSON.stringify(
        baseList.map(
          (e: {
            issue: number;
            args: string[];
            max: number;
          }): { issue: number; args: string[]; max: number } => {
            if (headKeys.has(JSON.stringify([e.issue, e.args]))) {
              return e;
            }
            const moved = headByPat.get(`${e.issue}\0${e.args[0]}`);
            return moved && moved.max === e.max
              ? { ...e, args: moved.args }
              : e;
          }
        )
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
  const currentBase = gh(
    "api",
    `repos/${repository}/git/ref/heads/${baseRefName}`,
    "--jq",
    ".object.sha"
  ).trim();
  reportDoorResult(
    "merge",
    data.url || pr,
    currentBase === baseOid
      ? []
      : [
          "base moved after retirement checks; check the new merged tree before merging",
        ],
    false
  );
  const passedTree = isNonProductionOnly(files)
    ? null
    : runOrExit(["git", "rev-parse", `${data.headRefOid}^{tree}`]).trim();
  mergePullRequest(
    repository,
    { headRefOid: data.headRefOid, number: data.number, title: data.title },
    passedTree
  );
};

if (import.meta.main) {
  main();
}
