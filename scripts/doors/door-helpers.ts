import process from "node:process";

import { git } from "@life/server/src/core/git";

import { execSyncResult, parseScriptArgs } from "../shared/script-cli";

const FENCE = /^\s*(`{3,}(?![^`]*`)|~{3,})(.*)$/;
const BOX = /^\s*(?:>\s*)*(?:[-*+]|\d+\.)\s+\[([ xX])\]\s*(.*)$/;

// --no-prune: with fetch.prune set, git prunes an explicit refspec; +refs/heads/ handles rebased base branches unambiguously.
export const baseFetchOf = (base: string, ...extra: string[]) => [
  "git",
  "fetch",
  "-q",
  "--no-prune",
  "origin",
  `+refs/heads/${base}:refs/remotes/origin/${base}`,
  ...extra,
];

const FETCH_TRIES = 5;

/**
 * Runs `fetchOnce`, again while it only lost the race for a remote-tracking ref: every worktree shares those refs, so another
 * agent's fetch at the same moment refuses this one. Any other failure comes back at once, and so does the last try's.
 */
export function fetchPastRefRace<
  T extends { exitCode: number | null; stderr: { toString: () => string } },
>(fetchOnce: () => T): T {
  for (let left = FETCH_TRIES - 1; ; left -= 1) {
    const result = fetchOnce();
    if (
      result.exitCode === 0 ||
      left === 0 ||
      !result.stderr.toString().includes("cannot lock ref")
    ) {
      return result;
    }
  }
}

/** Whether `head` already holds `base`: a head that lacks it never ran its landing check on what main becomes. */
export const isBaseInHead = (base: string, head: string, cwd?: string) =>
  git(cwd ?? ".", ["merge-base", "--is-ancestor", base, head]).exitCode === 0;

export function runOrExit(cmd: string[]): string {
  const proc = execSyncResult(cmd);
  if (proc.code !== 0) {
    process.stderr.write(
      `${proc.stderr.trim() || `${cmd.join(" ")} failed`}\n`
    );
    process.exit(proc.code || 1);
  }
  return proc.stdout;
}

const RATE_LIMIT =
  /HTTP 429|\b429\b|secondary rate limit|abuse detection|rate limit exceeded|submitted too quickly|was throttled/i;

/** Whether `gh` failed due to a transient GitHub burst/secondary rate limit (never plain 403/404). */
export const isRateLimitError = (stderr: string): boolean =>
  RATE_LIMIT.test(stderr);

/** Runs `gh <args>` with jittered exponential backoff on transient rate-limit failures. */
export function execGhWithRetry(
  args: string[],
  opts?: {
    baseDelayMs?: number;
    exec?: (cmd: string[]) => { code: number; stderr: string; stdout: string };
    maxAttempts?: number;
    sleep?: (ms: number) => void;
  }
): { code: number; stderr: string; stdout: string } {
  const maxAttempts = opts?.maxAttempts ?? 4;
  const baseDelayMs = opts?.baseDelayMs ?? 1500;
  const run = opts?.exec ?? execSyncResult;
  const sleep = opts?.sleep ?? ((ms: number) => Bun.sleepSync(ms));
  let res = run(["gh", ...args]);
  for (let attempt = 1; attempt < maxAttempts; attempt += 1) {
    if (res.code === 0 || !isRateLimitError(res.stderr)) {
      return res;
    }
    const jitter = Math.floor(Math.random() * 500);
    sleep(baseDelayMs * 2 ** (attempt - 1) + jitter);
    res = run(["gh", ...args]);
  }
  return res;
}

export function runGhOrExit(args: string[]): string {
  const proc = execGhWithRetry(args);
  if (proc.code !== 0) {
    process.stderr.write(
      `${proc.stderr.trim() || `gh ${args.join(" ")} failed`}\n`
    );
    process.exit(proc.code || 1);
  }
  return proc.stdout;
}

interface MarkdownLine {
  line: number;
  text: string;
}
export function parseMarkdown(body: string): {
  lines: MarkdownLine[];
  hasOpenFence: boolean;
  fenceLine: number;
} {
  const out: MarkdownLine[] = [];
  let fence = "";
  let fenceLine = 0;
  for (const [i, text] of body.replaceAll("\r\n", "\n").split("\n").entries()) {
    const m = FENCE.exec(text);
    const ticks = m?.[1] ?? "";
    if (fence) {
      if (ticks.startsWith(fence) && (m?.[2]?.trim() ?? "") === "") {
        fence = "";
      }
      continue;
    }
    if (ticks) {
      fence = ticks;
      fenceLine = i + 1;
      continue;
    }
    out.push({ line: i + 1, text });
  }
  return { lines: out, hasOpenFence: Boolean(fence), fenceLine };
}

export const unfencedLines = (body: string): MarkdownLine[] =>
  parseMarkdown(body).lines;

export const checkboxesOf = (body: string) => {
  const { lines, hasOpenFence, fenceLine } = parseMarkdown(body);
  const boxes = lines.flatMap(({ line, text }) => {
    const match = BOX.exec(text);
    return match
      ? [{ isTicked: match[1] !== " ", line, text: (match[2] ?? "").trim() }]
      : [];
  });
  if (hasOpenFence) {
    boxes.push({
      isTicked: false,
      line: fenceLine,
      text: "Unclosed Markdown fence in issue body",
    });
  }
  return boxes;
};

export const findUntickedCheckboxes = (body: string) =>
  checkboxesOf(body)
    .filter((box) => !box.isTicked)
    .map(({ line, text }) => ({ line, text }));

const FOCUSED_REVIEW_H2 = /^\s*##\s+Focused\s+review\b/iu;
const ANY_H2 = /^\s*##\s+/u;
const LEGACY_VERDICT_H2 = /^##\s+Debt verdict\b/iu;
const LEGACY_NEXT_H2 = /^##\s+(?!(?:Fix now|Track as debt issue)\b)/iu;

const BLOCKING_FINDING =
  /\bP[0-2]\b|^\s*(?:[-*+]\s*)?(?:\*\*)?(?:result|verdict)(?:\*\*)?:\s*(?:\*\*)?(?:blocked|fail(?:ed)?|changes requested)\b/iu;

export const focusedReviewSectionOf = (
  lines: MarkdownLine[]
): {
  count: number;
  hasReview: boolean;
  headingText: string;
  outside: MarkdownLine[];
  review: MarkdownLine[];
} => {
  const starts = lines.flatMap((line, index): number[] =>
    FOCUSED_REVIEW_H2.test(line.text) ? [index] : []
  );
  const [start] = starts;
  if (start === undefined) {
    return {
      count: 0,
      hasReview: false,
      headingText: "",
      outside: lines,
      review: [],
    };
  }
  const end = lines.findIndex((line, i) => i > start && ANY_H2.test(line.text));
  return {
    count: starts.length,
    hasReview: true,
    headingText: lines[start]?.text ?? "",
    outside: [
      ...lines.slice(0, start),
      ...(end === -1 ? [] : lines.slice(end)),
    ],
    review: lines.slice(start + 1, end === -1 ? undefined : end),
  };
};

/** Reads `## Focused review`, or falls back to historical `## Debt verdict` for read-only audit/summary tools. */
export const reviewSectionOf = (
  lines: MarkdownLine[]
): {
  count: number;
  kind: "focused" | "legacy" | "none";
  lines: MarkdownLine[];
  outside: MarkdownLine[];
} => {
  const focused = focusedReviewSectionOf(lines);
  if (focused.hasReview) {
    return {
      count: focused.count,
      kind: "focused",
      lines: focused.review,
      outside: focused.outside,
    };
  }
  const start = lines.findIndex((line) => LEGACY_VERDICT_H2.test(line.text));
  if (start === -1) {
    return { count: 0, kind: "none", lines: [], outside: lines };
  }
  const end = lines.findIndex(
    (line, i) => i > start && LEGACY_NEXT_H2.test(line.text)
  );
  return {
    count: 1,
    kind: "legacy",
    lines: lines.slice(start + 1, end === -1 ? undefined : end),
    outside: [
      ...lines.slice(0, start),
      ...(end === -1 ? [] : lines.slice(end)),
    ],
  };
};

const CLEAR = /^\s*Result:\s*clear\s*$/iu;
export const reviewStatusOf = (
  body: string
): "ambiguous" | "legacy" | "no review" | "review: clear" | "not clear" => {
  const { lines, hasOpenFence } = parseMarkdown(body);
  const section = reviewSectionOf(lines);
  if (hasOpenFence || section.count > 1) {
    return "ambiguous";
  }
  if (lines.some(({ text }) => BLOCKING_FINDING.test(text))) {
    return "not clear";
  }
  if (section.kind !== "focused") {
    return section.kind === "legacy" ? "legacy" : "no review";
  }
  return section.lines.some((line) => CLEAR.test(line.text))
    ? "review: clear"
    : "not clear";
};

export const blockersOf = (lines: MarkdownLine[]): string[] =>
  lines
    .filter((line) => BLOCKING_FINDING.test(line.text))
    .map(
      (line) => `PR body line ${line.line} lists an unresolved blocking finding`
    );

const REPO_URL_STANDARD =
  /^(?:https?|ssh):\/\/[^/]+\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/u;
const REPO_URL_SCP = /^[^@/\s]+@[^:/\s]+:([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/u;
const OWNER_REPO = /^[\w.-]+\/[\w.-]+$/u;

export const parseRepositoryFromRemote = (
  remoteUrl: string
): string | undefined => {
  const trimmed = remoteUrl.trim();
  return (REPO_URL_STANDARD.exec(trimmed) ?? REPO_URL_SCP.exec(trimmed))?.[1];
};

export const readRepository = (): string => {
  const envRepo = process.env.GH_REPO?.trim();
  if (envRepo !== undefined && OWNER_REPO.test(envRepo)) {
    return envRepo;
  }
  const remote = git(".", ["remote", "get-url", "origin"]);
  if (remote.exitCode === 0) {
    const parsed = parseRepositoryFromRemote(remote.stdout.toString());
    if (parsed !== undefined) {
      return parsed;
    }
  }
  process.stderr.write(
    "Could not determine GitHub owner/repo from GH_REPO or git remote origin\n"
  );
  return process.exit(1);
};

export const readPrFiles = (pr: number, repository: string) =>
  runGhOrExit([
    "api",
    "--paginate",
    `repos/${repository}/pulls/${pr}/files`,
    "--jq",
    ".[] | .filename, (.previous_filename // empty)",
  ])
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

export function reportDoorResult(
  verb: string,
  label: string,
  errors: string[],
  checkOnly: boolean
): boolean {
  if (errors.length > 0) {
    process.stderr.write(
      `${[`Refusing to ${verb} ${label}:`, ...errors.map((e) => `  - ${e}`)].join("\n")}\n`
    );
    process.exit(1);
  }
  if (checkOnly) {
    process.stdout.write(`OK: ${label} passes ${verb} checks\n`);
    return true;
  }
  return false;
}

const failMergeUsage = (reason: string): never => {
  process.stderr.write(`${reason}\n`);
  process.exit(2);
};

export const parseMergeArgs = (): {
  checkOnly: boolean;
  ignoreBase: boolean;
  pr: string;
  prepare: boolean;
} => {
  const usage = "Usage: tools/merge-pr.sh <pr> [--check-only [--ignore-base]]";
  const parsed = parseScriptArgs({
    allowPositionals: true,
    options: {
      "check-only": { type: "boolean" },
      "ignore-base": { type: "boolean" },
      prepare: { type: "boolean" },
    },
    usage,
  });
  const {
    "check-only": checkOnly = false,
    "ignore-base": ignoreBase = false,
    prepare = false,
  } = parsed.values;
  const [pr, ...extra] = parsed.positionals;
  // The door writes the squash commit itself: a caller's --body or a branch commit can't carry a closing keyword.
  if (pr === undefined || pr === "" || pr.startsWith("-") || extra.length > 0) {
    return failMergeUsage(usage);
  }
  if (ignoreBase && !checkOnly) {
    return failMergeUsage("--ignore-base is only allowed with --check-only");
  }
  if (prepare && checkOnly) {
    return failMergeUsage("--prepare cannot be combined with --check-only");
  }
  return { checkOnly, ignoreBase, pr, prepare };
};
