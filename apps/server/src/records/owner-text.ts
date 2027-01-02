const LINE_END = /\r?\n/;
/** The first paragraph of truth/me.md, under `# Me` (none when a `#` heading comes first). */
export const ABOUT = /^# Me\r?\n\r?\n((?!#)[^\r\n]+(?:\r?\n(?!#)[^\r\n]+)*)/;
/** The projects a goal serves: the ids in backticks it names. */
const PROJECT_ID = /`([a-z0-9-]+)`/g;
/** Where a numbered goal starts (requires non-empty text on the same line, never a bare `1.`). */
const GOAL_START = /^\d+\.[ \t]+(?=\S)/m;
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

export const parseOwnerText = (text: string): OwnerText => {
  const mayKeep = sectionText(text, "What Life may keep");
  return {
    about: ABOUT.exec(text)?.[1]?.replaceAll(/\r?\n/g, " "),
    goals: sectionText(text, "Goals"),
    mayKeep: mayKeep !== undefined && mayKeep !== "" ? mayKeep : undefined,
    text,
  };
};

/** Where `## heading` is in me.md's lines: its line to the next `## ` (or the end), trailing blanks trimmed. */
export function ownerSection(lines: string[], heading: string) {
  const target = `## ${heading}`;
  const at = lines.findIndex((l) => l.replace(/\r$/, "") === target);
  if (at === -1) {
    return undefined;
  }
  let end = lines.findIndex((l, i) => i > at && l.startsWith("## "));
  end = end < 0 ? lines.length : end;
  while (end - 1 > at && (lines[end - 1]?.trim() ?? "") === "") {
    end -= 1;
  }
  return { at, end };
}

function sectionText(text: string, heading: string) {
  const lines = text.split(LINE_END);
  const section = ownerSection(lines, heading);
  return section && section.at < lines.length - 1
    ? lines
        .slice(section.at + 1, section.end)
        .join("\n")
        .trim()
    : undefined;
}

/** The lines where each goal of `## Goals` starts (`section`'s bounds): the goals `goalsOf` counts, a first one he indented too. */
export function goalStartsOf(
  lines: string[],
  goals: { at: number; end: number }
) {
  const first = lines.findIndex((l, i) => i > goals.at && l.trim() !== "");
  return lines.flatMap((l, i) =>
    i > goals.at &&
    i < goals.end &&
    GOAL_START.test(i === first ? l.trimStart() : l)
      ? [i]
      : []
  );
}

/** The project ids a goal's text names, in backticks. */
export const projectsIn = (goal: string) =>
  [...goal.matchAll(PROJECT_ID)].map((m) => m[1] ?? "");

/** A goal's text as he reads it: a bracket of only project ids left out, other ids as plain words, on one line. */
export const goalWordsOf = (goal: string) =>
  goal
    .replace(ID_BRACKET, "")
    .replace(PROJECT_ID, "$1")
    .replace(SPACES, " ")
    .replace(SPACE_BEFORE_STOP, "$1")
    .trim();

/** One line of a goal naming no project but `ids`: a bracket of only ids goes, any other id he wrote stays as a plain word. */
export const lineNamingOnly = (line: string, ids: string[]) =>
  line
    .replace(ID_BRACKET, "")
    .replace(PROJECT_ID, (named, id: string) =>
      ids.includes(id) ? named : id
    );

/** His goals, in his order: each one's words as he reads them and the project ids it names. The one parse of `## Goals`. */
export const goalsOf = (goals = "") =>
  goals
    .split(GOAL_START)
    .slice(1)
    .map((g) => ({ projects: projectsIn(g), text: goalWordsOf(g) }));

/** Each goal in `## Goals` with its own first line apart from any notes under it (for Settings editing). */
export const goalPartsOf = (goals = "") =>
  goals
    .split(GOAL_START)
    .slice(1)
    .map((g) => {
      const [first = "", ...rest] = g.split(LINE_END);
      const notes = goalWordsOf(rest.join("\n"));
      return {
        ...(notes ? { notes } : {}),
        projects: projectsIn(g),
        text: goalWordsOf(first),
      };
    });

/** The project ids each of his goals names, in his order: what ranks an open item by the first goal it serves. */
export const goalProjects = (goals = "") =>
  goalsOf(goals).map((g) => g.projects);
