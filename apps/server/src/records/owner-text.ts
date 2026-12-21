/** The first paragraph of truth/me.md, under `# Me` (none when a `#` heading comes first). */
export const ABOUT = /^# Me\n\n((?!#)[^\n]+(?:\n(?!#)[^\n]+)*)/;
/** The projects a goal serves: the ids in backticks it names. */
const PROJECT_ID = /`([a-z0-9-]+)`/g;
/** Where a numbered goal starts. */
export const GOAL_START = /^\d+\.\s/m;
/** A bracket holding only project ids, with the space before it: "(`shop`, `farm`)". */
const ID_BRACKET = /\s*\((?:\s*`[a-z0-9-]+`\s*,?)+\)/g;
const SPACES = /\s+/g;
const SPACE_BEFORE_STOP = / ([.,;:!?])/g;

export interface OwnerText {
  about?: string;
  goals?: string;
  mayKeep?: string;
  text: string;
}

export const parseOwnerText = (text: string): OwnerText => ({
  about: ABOUT.exec(text)?.[1]?.replaceAll("\n", " "),
  goals: sectionText(text, "Goals"),
  mayKeep: sectionText(text, "What Life may keep") || undefined,
  text,
});

/** Where `## heading` is in me.md's lines: its line to the next `## ` (or the end), trailing blanks trimmed. */
export function ownerSection(lines: string[], heading: string) {
  const at = lines.indexOf(`## ${heading}`);
  if (at === -1) {
    return;
  }
  let end = lines.findIndex((l, i) => i > at && l.startsWith("## "));
  end = end < 0 ? lines.length : end;
  while (end - 1 > at && !lines[end - 1]?.trim()) {
    end -= 1;
  }
  return { at, end };
}

function sectionText(text: string, heading: string) {
  const lines = text.split("\n");
  const section = ownerSection(lines, heading);
  return section && section.at < lines.length - 1
    ? lines
        .slice(section.at + 1, section.end)
        .join("\n")
        .trim()
    : undefined;
}

/** The lines where each goal of `## Goals` starts (`section`'s bounds). */
export const goalStartsOf = (
  lines: string[],
  goals: { at: number; end: number }
) =>
  lines.flatMap((l, i) =>
    i > goals.at && i < goals.end && GOAL_START.test(l) ? [i] : []
  );

/**
 * His goals, in his order: each one's words as he reads them (a bracket of only project ids left out, other ids as plain
 * words, on one line) and the project ids it names. The one parse of `## Goals`.
 */
export const goalsOf = (goals = "") =>
  goals
    .split(GOAL_START)
    .slice(1)
    .map((g) => ({
      projects: [...g.matchAll(PROJECT_ID)].map((m) => m[1] ?? ""),
      text: g
        .replace(ID_BRACKET, "")
        .replace(PROJECT_ID, "$1")
        .replace(SPACES, " ")
        .replace(SPACE_BEFORE_STOP, "$1")
        .trim(),
    }));

/** The project ids each of his goals names, in his order: what ranks an open item by the first goal it serves. */
export const goalProjects = (goals = "") =>
  goalsOf(goals).map((g) => g.projects);
