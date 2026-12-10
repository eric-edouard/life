import process from "node:process";

export const PIPE = { stderr: "pipe", stdout: "pipe" } as const;
const FENCE = /^\s*(`{3,})([^`]*)$/;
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

/** Whether `head` already holds `base`: a head that lacks it never ran its landing check on what main becomes. */
export const isBaseInHead = (base: string, head: string, cwd?: string) =>
  Bun.spawnSync(["git", "merge-base", "--is-ancestor", base, head], {
    ...PIPE,
    cwd,
  }).exitCode === 0;

export function runOrExit(cmd: string[]): string {
  const proc = Bun.spawnSync(cmd, PIPE);
  if (proc.exitCode !== 0) {
    console.error(proc.stderr.toString().trim() || `${cmd.join(" ")} failed`);
    process.exit(proc.exitCode || 1);
  }
  return proc.stdout.toString();
}

export function unfencedLines(body: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  let fence = 0;
  for (const [i, text] of body.replaceAll("\r\n", "\n").split("\n").entries()) {
    const m = FENCE.exec(text);
    const ticks = m?.[1]?.length ?? 0;
    if (fence > 0) {
      if (ticks >= fence && !m?.[2]?.trim()) {
        fence = 0;
      }
      continue;
    }
    if (ticks > 0) {
      fence = ticks;
      continue;
    }
    out.push({ line: i + 1, text });
  }
  return out;
}

export const checkboxesOf = (body: string) =>
  unfencedLines(body).flatMap(({ line, text }) => {
    const match = BOX.exec(text);
    return match
      ? [{ isTicked: match[1] !== " ", line, text: (match[2] ?? "").trim() }]
      : [];
  });

export const findUntickedCheckboxes = (body: string) =>
  checkboxesOf(body)
    .filter((box) => !box.isTicked)
    .map(({ line, text }) => ({ line, text }));

export const PREFIX = String.raw`^\s*(?:(?:[-*+]|\d+\.)\s+)?(?:#{2,6}\s+)?(?:\*\*)?`;
const MARKDOWN_PREFIX = new RegExp(PREFIX);
export const BULLET = /^\s*(?:[-*+]|\d+\.)\s+/;
export const NONE = /^(?:none|n\/a|\(none\))\.?$/i;
const LABEL = "[A-Za-z][A-Za-z -]*:";
const NEXT_LABEL = new RegExp(`^${LABEL}`);
const INLINE_LABEL = new RegExp(`(?<=[.!?;])[ \\t]+(?=${LABEL})`);
export const DEFERRAL_WORDS =
  "(?:Follow[- ]?ups?|Leftovers?|Not done|Deferred|Out[- ]of[- ]scope|Later|Next steps?)";
export const HEADING = /^\s*#{2,6}\s/;
const VERDICT_H2 = /^##\s+Debt verdict\b/i;
const NEXT_H2 = /^##\s+(?!(?:Fix now|Track as debt issue)\b)/i;

export function labelledListOf(
  lines: { text: string }[],
  label: string
): string[] {
  const heading = new RegExp(`^${label}(?::[ \\t]*(.*)|[ \\t]*)$`, "i");
  const items: string[] = [];
  const appendItem = (text: string) => {
    if (text && !NONE.test(text)) {
      items.push(text);
    }
  };
  let reading = false;
  for (const { text } of lines) {
    const plain = text.replace(MARKDOWN_PREFIX, "").replaceAll("**", "").trim();
    if (reading && BULLET.test(text)) {
      items.push(plain);
      continue;
    }
    if (HEADING.test(text)) {
      reading = false;
    }
    for (const part of plain.split(INLINE_LABEL)) {
      const match = heading.exec(part);
      if (match) {
        const inline = match[1]?.trim();
        reading = !inline;
        appendItem(inline ?? "");
      } else if (NEXT_LABEL.test(part)) {
        reading = false;
      } else if (reading) {
        appendItem(part);
      }
    }
  }
  return items;
}

export function verdictSectionOf(lines: { line: number; text: string }[]) {
  const start = lines.findIndex((line) => VERDICT_H2.test(line.text));
  const end =
    start < 0
      ? -1
      : lines.findIndex((line, i) => i > start && NEXT_H2.test(line.text));
  return {
    hasVerdict: start >= 0,
    outside:
      start < 0
        ? lines
        : [...lines.slice(0, start), ...(end < 0 ? [] : lines.slice(end))],
    verdict: start < 0 ? [] : lines.slice(start + 1, end < 0 ? undefined : end),
  };
}

export const readRepository = () =>
  runOrExit([
    "gh",
    "repo",
    "view",
    "--json",
    "nameWithOwner",
    "--jq",
    ".nameWithOwner",
  ]).trim();

export const readPrFiles = (pr: number, repository: string) =>
  runOrExit([
    "gh",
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
    console.error(
      [`Refusing to ${verb} ${label}:`, ...errors.map((e) => `  - ${e}`)].join(
        "\n"
      )
    );
    process.exit(1);
  }
  if (checkOnly) {
    console.log(`OK: ${label} passes ${verb} checks`);
    return true;
  }
  return false;
}
