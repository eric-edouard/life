// PR metadata, closing-ref, app-platform, and issue checks before merge.
import {
  blockersOf,
  execGhWithRetry,
  findUntickedCheckboxes,
  isRateLimitError,
  parseMarkdown,
  runGhOrExit,
} from "./door-helpers";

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
      ...(input.retiringIssues?.has(Number(id)) === true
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

export const parseJson = (raw: string): Record<string, unknown> | undefined => {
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

export const gh = (...args: string[]): string => runGhOrExit(args);

export const issueReaderOf = (
  repository: string
): ((id: string) => IssueEntry) => {
  const cache = new Map<string, IssueEntry>();
  return (id: string): IssueEntry => {
    const hit = cache.get(id);
    if (hit) {
      return hit;
    }
    const res = execGhWithRetry(["api", `repos/${repository}/issues/${id}`]);
    if (res.code !== 0 && isRateLimitError(res.stderr)) {
      process.stderr.write(
        `GitHub rate-limited while reading issue #${id}: ${res.stderr.trim()}\n`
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
