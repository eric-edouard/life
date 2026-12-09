import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { isDesignOnly } from "./check-scope";
import {
  findUntickedCheckboxes,
  PIPE,
  reportDoorResult,
  runOrExit,
  unfencedLines,
} from "./door-helpers";
import {
  checkRetiring,
  checkRetiringDiff,
  checkRetiringDrops,
  mergedTreeOf,
  parseRetiringList,
  readRetiringAt,
  runGitGrep,
} from "./retiring";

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
  retiring?: { base: string | null; head: string | null };
  retiringIssues?: Set<number>;
  /** Becomes the squash subject on main, so its closing keywords count too. */
  title?: string;
}

const PREFIX = String.raw`^\s*(?:(?:[-*+]|\d+\.)\s+)?(?:#{2,6}\s+)?(?:\*\*)?`;
const field = (name: string, val: string) =>
  new RegExp(`${PREFIX}${name}(?:\\*\\*)?:(?:\\*\\*)?[ \\t]*${val}`, "im");

const VERDICT_H2 = /^##\s+Debt verdict\b/i;
const NEXT_H2 = /^##\s+(?!(?:Fix now|Track as debt issue)\b)/i;
const VERDICT_LINE = field("Verdict", "(debt reduced|debt added)\\b");
const HEAD_LINE = field("Head", "([0-9a-f]{7,40})\\b");
const FIXES_LISTED = field("Fixes after review", "(?!(?:none|n\\/a)\\b)\\S");
const FIX_STEP = /^Agent-Step:\s*(?:fix-\d+|review-fix)\s*$/im;
const BOARD_REF = /board\.madworks\.ai\/[\w.-]+\/issue\/[A-Z][A-Z0-9]*-\d+\b/g;
const VERDICT_FIELDS: [RegExp, string][] = [
  [VERDICT_LINE, "`Verdict: debt reduced` or `Verdict: debt added`"],
  [field("Reviewed-by", "(\\S+/\\S+)"), "`Reviewed-by: <provider>/<model>`"],
  [field("Plan", "\\S"), "`Plan:`"],
];
const TRACK_H = new RegExp(
  `${PREFIX}Track as debt issue(?:\\*\\*)?:?\\s*(.*)$`,
  "i"
);
const TRACKED = field("Tracked (?:debt )?issues", "");
const TRACK_STOP = new RegExp(
  `^\\s*#{2,6}\\s|${PREFIX}(?:Reviewed-by|Head|Epic|Plan|Net lines|Debt reduced|Debt added|Compound|Verdict|Tracked (?:debt )?issues|Fixes after review)(?:\\*\\*)?:`,
  "i"
);
const HEADING = /^\s*#{2,6}\s/;
const BULLET = /^\s*(?:[-*+]|\d+\.)\s+/;
const NONE = /^(?:none|n\/a|\(none\))\.?$/i;
const INLINE_CODE = /`[^`]*`/g;
const ISSUE_REF = /#(\d+)\b/g;
const PARENT_EPIC = /\b(?:Part of|Epic):?\s+#(\d+)\b/gi;
const CLOSING_REF =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+(?:[\w.-]+\/[\w.-]+#|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/|#)(\d+)\b/gi;
const DEFERRAL_LABEL = field(
  "(?:Follow[- ]?ups?|Leftovers?|Not done|Deferred|Out[- ]of[- ]scope|Later|Next steps?)",
  ""
);
const DEFERRAL_HEADING =
  /^\s*#{2,6}\s+(?:Follow[- ]?ups?|Leftovers?|Not done|Deferred|Out[- ]of[- ]scope|Later|Next steps?)\s*:?(.*)$/i;

function hasTrackItems(lines: { text: string }[], heading = TRACK_H): boolean {
  for (const [start, line] of lines.entries()) {
    if (!heading.test(line.text)) {
      continue;
    }
    const rest = (heading.exec(line.text)?.[1] ?? "").trim();
    if (rest && !NONE.test(rest)) {
      return true;
    }
    for (const { text } of lines.slice(start + 1)) {
      if (TRACK_STOP.test(text)) {
        break;
      }
      const item = text.replace(BULLET, "").trim();
      if (item && !NONE.test(item)) {
        return true;
      }
    }
  }
  return false;
}

function checkIssueRefs(
  { line, text }: { line: number; text: string },
  parents: Set<string>,
  isOpenIssue: (id: string) => boolean,
  allowParent = false,
  required?: string
): string[] {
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
  // A debt item filed on board.madworks.ai (golden-rule's Filing debt) tracks like an open #N issue.
  valid += [...text.matchAll(BOARD_REF)].length;
  if (required && valid === 0 && errors.length === 0) {
    errors.push(`line ${line} ${required}: ${text.trim()}`);
  }
  return errors;
}

function checkVerdict(
  hasVerdict: boolean,
  verdict: { line: number; text: string }[],
  parents: Set<string>,
  input: PrMergeInput
): string[] {
  if (!hasVerdict) {
    return ["missing ## Debt verdict section in PR body"];
  }
  const section = verdict.map((l) => l.text).join("\n");
  const errors = VERDICT_FIELDS.filter(([re]) => !re.test(section)).map(
    ([, msg]) => `## Debt verdict must contain ${msg}`
  );
  const head = HEAD_LINE.exec(section)?.[1];
  if (!head) {
    errors.push("## Debt verdict must contain `Head: <sha>`");
  } else if (!input.headRefOid.toLowerCase().startsWith(head.toLowerCase())) {
    // Fix commits pushed after the review need no re-review, once listed under `Fixes after review:`.
    const later = input.commitsAfter?.(head);
    const onlyFixes =
      !!later?.length &&
      later.every((m) => FIX_STEP.test(m)) &&
      FIXES_LISTED.test(section);
    if (!onlyFixes) {
      errors.push(
        `## Debt verdict Head (${head}) != PR head (${input.headRefOid.slice(0, 12)}); only fix commits (Agent-Step: fix-N or review-fix) listed under \`Fixes after review:\` may follow it`
      );
    }
  }
  const needsTracked =
    VERDICT_LINE.exec(section)?.[1]?.toLowerCase() === "debt added" ||
    hasTrackItems(unfencedLines(input.body));
  if (
    hasTrackItems(
      verdict,
      new RegExp(`${PREFIX}Fix now(?:\\*\\*)?:?\\s*(.*)$`, "i")
    )
  ) {
    const answer = field("Fixes after review", "(.+)")
      .exec(section)?.[1]
      ?.trim();
    if (!answer || NONE.test(answer)) {
      errors.push(
        "non-empty Fix now requires a substantive `Fixes after review:` answer"
      );
    }
  }
  const tracked = verdict.filter((l) => TRACKED.test(l.text));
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
}

function checkClosingRefs(refs: Set<string>, input: PrMergeInput): string[] {
  return [...refs].flatMap((id) => {
    const body = input.issueBody?.(id);
    if (body === null) {
      return [`PR closes #${id}, which could not be read; refusing`];
    }
    const why = [
      ...(input.retiringIssues?.has(Number(id))
        ? ["has entries in scripts/retiring.json"]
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
}

function checkDeferrals(
  lines: { line: number; text: string }[],
  outside: { line: number }[],
  parents: Set<string>,
  input: PrMergeInput
): string[] {
  const errors: string[] = [];
  const outsideLines = new Set(outside.map((l) => l.line));
  let deferralHeading = false;
  for (const entry of lines) {
    const heading = DEFERRAL_HEADING.exec(entry.text);
    if (HEADING.test(entry.text)) {
      deferralHeading = Boolean(heading);
    }
    if (heading && !heading[1]?.trim()) {
      continue;
    }
    if (outsideLines.has(entry.line) && TRACKED.test(entry.text)) {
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
}

export function checkPrForMerge(input: PrMergeInput): string[] {
  const lines = unfencedLines(input.body);
  const flat = lines.map((l) => l.text.replace(INLINE_CODE, "")).join("\n");
  const closingRefs = new Set([
    ...[...`${input.title ?? ""}\n${flat}`.matchAll(CLOSING_REF)].map(
      (m) => m[1] ?? ""
    ),
    ...(input.closingIssues ?? []),
  ]);
  const parents = new Set([
    ...closingRefs,
    ...[...flat.matchAll(PARENT_EPIC)].map((m) => m[1] ?? ""),
  ]);
  const vStart = lines.findIndex((l) => VERDICT_H2.test(l.text));
  const vEnd =
    vStart < 0
      ? -1
      : lines.findIndex((l, i) => i > vStart && NEXT_H2.test(l.text));
  const verdict =
    vStart < 0 ? [] : lines.slice(vStart + 1, vEnd < 0 ? undefined : vEnd);
  const outside =
    vStart < 0
      ? lines
      : [...lines.slice(0, vStart), ...(vEnd < 0 ? [] : lines.slice(vEnd))];
  const errors = [
    ...(isDesignOnly(input.files)
      ? []
      : checkVerdict(vStart >= 0, verdict, parents, input)),
    ...checkClosingRefs(closingRefs, input),
  ];
  errors.push(...checkDeferrals(lines, outside, parents, input));
  if (input.retiring) {
    errors.push(
      ...checkRetiringDiff(
        input.retiring.base,
        input.retiring.head,
        input.isOpenIssue
      )
    );
  }
  return errors;
}

function parseIssueJson(raw: string): { body: string | null; isOpen: boolean } {
  try {
    const d = JSON.parse(raw) as {
      body?: string;
      state?: string;
      url?: string;
    };
    return {
      body: d.body ?? null,
      isOpen:
        d.state === "OPEN" &&
        typeof d.url === "string" &&
        !d.url.includes("/pull/"),
    };
  } catch {
    return { body: null, isOpen: false };
  }
}

export const isOpenIssueJson = (raw: string) => parseIssueJson(raw).isOpen;

const gh = (...args: string[]) => runOrExit(["gh", ...args]);

function retiringIssuesOf(raw: string | null): Set<number> {
  try {
    return new Set(raw ? parseRetiringList(raw).map((e) => e.issue) : []);
  } catch {
    return new Set(); // checkRetiringDiff reports parse errors
  }
}

function issueReaderOf() {
  const cache = new Map<string, { body: string | null; isOpen: boolean }>();
  return (id: string) => {
    const hit = cache.get(id);
    if (hit) {
      return hit;
    }
    const res = Bun.spawnSync(
      ["gh", "issue", "view", id, "--json", "body,state,url"],
      PIPE
    );
    const entry =
      res.exitCode === 0
        ? parseIssueJson(res.stdout.toString())
        : { body: null, isOpen: false };
    cache.set(id, entry);
    return entry;
  };
}

export function logMergeReview(
  body: string,
  pr: string,
  logger = join(homedir(), ".agents/skills/golden-rule/log.ts")
): string | undefined {
  const lines = unfencedLines(body);
  const start = lines.findIndex((l) => VERDICT_H2.test(l.text));
  const end = lines.findIndex((l, i) => i > start && NEXT_H2.test(l.text));
  const section = lines
    .slice(start + 1, end < 0 ? undefined : end)
    .map((l) => l.text)
    .join("\n");
  const reviewer =
    field("Reviewed-by", "(\\S+/\\S+)").exec(section)?.[1] ?? "unknown";
  const verdict = VERDICT_LINE.exec(section)?.[1] ?? "unknown";
  const logged = Bun.spawnSync(
    [
      "bun",
      logger,
      "--event",
      "pr",
      "--pr",
      pr,
      "--reviewer",
      reviewer,
      "--verdict",
      verdict,
    ],
    PIPE
  );
  if (logged.exitCode !== 0) {
    const warning = `Merge succeeded; review telemetry was not written: ${logged.stderr.toString().trim()}`;
    console.warn(warning);
    return warning;
  }
}

function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes("--check-only");
  const [pr, ...extra] = args.filter((a) => a !== "--check-only");
  // The door writes the squash commit itself: a caller's --body or a branch commit can't carry a closing keyword.
  if (!pr || pr.startsWith("-") || extra.length > 0) {
    console.error("Usage: tools/merge-pr.sh <pr> [--check-only]");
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
  const closingIssues = (data.closingIssuesReferences ?? []).map((i) =>
    String(i.number)
  );
  if (!(data.number && data.headRefOid)) {
    console.error(`gh pr view ${pr} returned no PR number or headRefOid`);
    process.exit(1);
  }
  const files = gh(
    "api",
    "--paginate",
    `repos/{owner}/{repo}/pulls/${data.number}/files`,
    "--jq",
    ".[] | .filename, (.previous_filename // empty)"
  )
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const body = data.body ?? "";
  runOrExit([
    "git",
    "fetch",
    "-q",
    "origin",
    `${data.baseRefName || "main"}:refs/remotes/origin/${data.baseRefName || "main"}`,
    `refs/pull/${data.number}/head`,
  ]);
  // FETCH_HEAD has one line per fetch: resolve the base explicitly, never depend on its order.
  const baseOid = runOrExit([
    "git",
    "rev-parse",
    `origin/${data.baseRefName || "main"}`,
  ]).trim();
  const tree = mergedTreeOf(baseOid, data.headRefOid);
  const baseRaw = readRetiringAt(baseOid);
  const mergedRaw = readRetiringAt(tree);
  const retiring = { base: baseRaw, head: mergedRaw };
  const mergedEntries = parseRetiringList(mergedRaw);
  const readIssue = issueReaderOf();
  const { headRefOid } = data;
  const errors = checkPrForMerge({
    body,
    closingIssues,
    commitsAfter: (head) => {
      const res = Bun.spawnSync(
        ["gh", "api", `repos/{owner}/{repo}/compare/${head}...${headRefOid}`],
        PIPE
      );
      if (res.exitCode !== 0) {
        return null;
      }
      const cmp = JSON.parse(res.stdout.toString()) as {
        status?: string;
        commits?: { commit: { message: string } }[];
      };
      return cmp.status === "ahead"
        ? (cmp.commits ?? []).map((c) => c.commit.message)
        : null;
    },
    files,
    headRefOid: data.headRefOid,
    isOpenIssue: (id) => readIssue(id).isOpen,
    issueBody: (id) => readIssue(id).body,
    retiring,
    retiringIssues: retiringIssuesOf(baseRaw),
    title: data.title,
  });
  errors.push(
    ...checkRetiring(mergedEntries, (grepArgs) =>
      runGitGrep(grepArgs, { ref: tree })
    )
  );
  errors.push(
    ...checkRetiringDrops(
      parseRetiringList(baseRaw),
      mergedEntries,
      (grepArgs, side) =>
        runGitGrep(grepArgs, { ref: side === "base" ? baseOid : tree })
    )
  );
  if (reportDoorResult("merge", data.url || pr, errors, checkOnly)) {
    return;
  }
  const merge = Bun.spawnSync(
    [
      "gh",
      "pr",
      "merge",
      pr,
      "--squash",
      "--subject",
      `${data.title ?? ""} (#${data.number})`,
      "--body",
      "",
      "--match-head-commit",
      data.headRefOid,
    ],
    { stdio: ["inherit", "inherit", "inherit"] }
  );
  if (merge.exitCode === 0 && !isDesignOnly(files)) {
    logMergeReview(body, data.url || pr);
  }
  process.exit(merge.exitCode);
}

if (import.meta.main) {
  main();
}
