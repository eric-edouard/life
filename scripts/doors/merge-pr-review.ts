// Review evidence and strict-path checks for PR merges.
import policy from "../../.work-on-code.json" with { type: "json" };
import {
  focusedReviewSectionOf,
  parseMarkdown,
  reviewStatusOf,
} from "./door-helpers";

const SHORT_SHA_LEN = 12;
export const shortSha = (sha: string): string => sha.slice(0, SHORT_SHA_LEN);
export const FULL_SHA = /^[0-9a-f]{40}$/u;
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
