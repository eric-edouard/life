import { isDeepStrictEqual } from "node:util";

import type { YAMLMap } from "yaml";
import { isCollection, isMap, isSeq, parse, parseDocument } from "yaml";
import { z } from "zod";

import { withoutMarks } from "../../core/fold-text";
import { FRONTMATTER as FRONT } from "../../core/markdown-frontmatter";
import { notDone } from "../../core/refused";
import { slug } from "../../records/fields";
import { OrganizationPerson } from "../../records/organizations";
import {
  ABOUT,
  goalStartsOf,
  goalWordsOf,
  lineNamingOnly,
  ownerSection,
  projectsIn,
} from "../../records/owner-text";
import { Bcp47, PictureFrom } from "../../records/people-file";
import { Project } from "../../records/project";

// Pure schema, validation, text/YAML/Markdown edit and receipt helpers for `changeDirectoryEntry`
// (`change-directory-entry.ts`): no filesystem I/O and no writes to truth/.

/** One row of a truth/ list: a JSON flow mapping, which is YAML. */
export const listRow = (x: unknown) => `  - ${JSON.stringify(x)}`;

const Strings = z.array(z.string().min(1)).optional();

export const DirectoryEntryChange = z.object({
  /** `remove`: a goal or a project; `reorder`: goals only. */
  action: z.enum(["add", "edit", "remove", "reorder"]),
  aliases: Strings,
  area: z.string().optional(),
  /** What Life calls him (kind `me`), when not his name's first word. */
  called: z.string().trim().min(1).max(60).optional(),
  domains: Strings,
  /** A one-off project's goal: his ask, word for word, so within `said`. */
  goal: z.string().min(1).optional(),
  /** The words of the goals the change was made for, as he saw them: goal `number`'s, or for `reorder` every goal's by number. */
  goalsShown: z.array(z.string()).optional(),
  handles: z
    .object({
      email: Strings,
      github: z.string().optional(),
      phone: Strings,
      telegram: z.string().optional(),
      voice: z.uuid().optional(),
      whatsapp: Strings,
    })
    .optional(),
  id: z.string().optional(),
  kind: z.enum([
    "person",
    "organization",
    "project",
    "area",
    "goal",
    "may_keep",
    "me",
  ]),
  /** A person's languages, in order (BCP 47): replaces the list there. */
  languages: z.array(Bcp47).min(1).max(8).optional(),
  name: z.string().min(1).optional(),
  number: z.int().min(1).optional(),
  /** His goals' new order (`reorder`): every goal's number once, first his first. */
  order: z.array(z.int().min(1)).optional(),
  /** A project's people (ids), or an organization's (each with a role, and `until` once they left). */
  people: z.array(z.union([z.string().min(1), OrganizationPerson])).optional(),
  pictureFrom: PictureFrom.optional(),
  projects: Strings,
  relation: z.string().optional(),
  repos: Strings,
  said: z.string().min(1).max(8000),
  status: Project.shape.status.optional(),
  text: z.string().min(1).optional(),
});
export type DirectoryEntryChange = z.infer<typeof DirectoryEntryChange>;
type Change = DirectoryEntryChange;

const LINE_END = /\r?\n/;
const NEWLINE = /[\r\n]/;
const HEADING = /^#{1,2} /m;
/** A goal's own number, at the start of its text. */
const GOAL_NUMBER = /^\s*\d+\.\s/;
const CONTINUES = /^(\s|-)/;
const ME_HEADING = /^# Me(?:\r?\n)+/;
const BLANK_LINE = /\r?\n[ \t]*\r?\n/;
const NOT_SLUG = /[^a-z0-9]+/g;
const DASHES = /^-|-$/g;

export const refuse = (why: string): never => {
  throw notDone(why);
};
export const need = <T>(v: T | undefined, what: string): T =>
  v ?? refuse(`${what} is needed.`);

export const union = (a: unknown, b: string[] = []) => [
  ...new Set([
    ...(Array.isArray(a)
      ? a.filter((x): x is string => typeof x === "string")
      : []),
    ...b,
  ]),
];

/** A name as a slug: its latin letters and digits, lowercase, joined by dashes; empty when it has none (Thai script). */
export const directorySlugOf = (name: string) =>
  withoutMarks(name).toLowerCase().replace(NOT_SLUG, "-").replace(DASHES, "");

/** The id a new entry takes: his `id`, else his name as a slug; the schema refuses what is not one. */
export function directoryEntryIdOf(id: string | undefined, name: string) {
  const made = id ?? directorySlugOf(name);
  return made !== "" ? slug.parse(made) : refuse("give an `id`.");
}

/** The list each kind of entry is in, its file `<list>.yaml`. */
export const LISTS = {
  area: "areas",
  organization: "organizations",
  person: "people",
} as const;
type List = (typeof LISTS)[keyof typeof LISTS];

type Row = Record<string, unknown>;
const isPlain = (v: unknown): v is Row =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Sets in `map` only what differs from `was` to `next`, a nested map field by field: every other node keeps its comments and style. */
function setChanged(
  doc: ReturnType<typeof parseDocument>,
  map: YAMLMap,
  was: Row,
  next: Row
) {
  for (const [k, v] of Object.entries(next)) {
    const old: unknown = map.get(k, true);
    if (isPlain(v) && isPlain(was[k]) && isMap(old)) {
      setChanged(doc, old, was[k], v);
    } else if (JSON.stringify(v) !== JSON.stringify(was[k])) {
      const node = doc.createNode(v);
      if (isCollection(old) && isCollection(node)) {
        node.flow = old.flow;
      }
      map.set(k, node);
    }
  }
  for (const k of Object.keys(was).filter((x) => !(x in next))) {
    map.delete(k);
  }
}

/** The entry `id` of `key`'s list in a parsed `doc`, with its place in the text it was parsed from. */
function entryNode(
  doc: ReturnType<typeof parseDocument>,
  key: List,
  id: string
) {
  const list: unknown = doc.get(key);
  const node = isSeq(list)
    ? list.items.find((i) => isMap(i) && i.get("id") === id)
    : undefined;
  return isMap(node) && node.range
    ? { node, range: node.range }
    : refuse(`${key}.yaml has no entry ${id} this tool can edit.`);
}

/**
 * A list's file with `entry` added at the end of its list, or, with `id`, that one entry edited in place: only its
 * fields that change are written, so his comments and the rest of the file stay as they are.
 */
export function withEntry(
  text: string,
  key: List,
  entry: Row,
  edit?: { id: string; was: Row }
) {
  if (!edit) {
    const open = text.replace(
      new RegExp(`^${key}:\\s*\\[\\]\\s*$`, "m"),
      () => `${key}:`
    );
    return `${open.trimEnd()}\n${listRow(entry)}\n`;
  }
  const doc = parseDocument(text);
  const { node, range } = entryNode(doc, key, edit.id);
  setChanged(doc, node, edit.was, entry);
  // The edited entry alone is taken from the new text: the rest keeps his own spacing, which the printer would change.
  const out = doc.toString({ flowCollectionPadding: false, lineWidth: 0 });
  const [start, , end] = entryNode(parseDocument(out), key, edit.id).range;
  return text.slice(0, range[0]) + out.slice(start, end) + text.slice(range[2]);
}

/** A project file with its frontmatter lines for `fields` set (others and the notes untouched). */
export function withFrontmatter(text: string, fields: Record<string, unknown>) {
  const lines = (
    text.match(FRONT)?.[1] ?? refuse("the project has no frontmatter.")
  ).split("\n");
  for (const [key, value] of Object.entries(fields)) {
    const line = `${key}: ${JSON.stringify(value)}`;
    const at = lines.findIndex((l) => l.startsWith(`${key}:`));
    let end = at + 1;
    if (at !== -1) {
      while (CONTINUES.test(lines[end] ?? "")) {
        end += 1;
      }
    }
    lines.splice(at === -1 ? lines.length : at, at === -1 ? 0 : end - at, line);
  }
  return text.replace(FRONT, () => `---\n${lines.join("\n")}\n---\n`);
}

/** Refuses a change made for goals that moved or changed since he saw them (`goalsShown`): its number is another goal's now. */
export function checkGoalsShown(me: string, a: Change) {
  if (a.goalsShown === undefined) {
    return;
  }
  // The blocks the change is written to, and both sides cleaned alike: words read from me.md itself (whole block)
  // or from Settings (each goal's own line, apart from its notes) both match.
  const wordsOf = (goal: string) => goalWordsOf(goal.replace(GOAL_NUMBER, ""));
  const { blocks } = goalBlocksOf(me);
  const picked =
    a.action === "reorder"
      ? blocks
      : blocks.filter((_, k) => k + 1 === a.number);
  const shown = a.goalsShown.map(wordsOf);
  const matches =
    isDeepStrictEqual(
      picked.map((b) => wordsOf(b.join("\n"))),
      shown
    ) ||
    isDeepStrictEqual(
      picked.map((b) => wordsOf(b[0] ?? "")),
      shown
    );
  if (!matches) {
    refuse(
      "his goals changed since they were read. Read them again, then make the change."
    );
  }
}

/** The ids a goal is given, bare: anything else would be written and read back as no project. */
export const goalProjectIdsOf = (projects?: string[]) =>
  projects?.map((id) =>
    slug.safeParse(id).success
      ? id
      : refuse(
          `\`projects\` takes bare project ids, like shop; ${JSON.stringify(id)} is not one.`
        )
  );

/**
 * A goal's lines with `text` as its first, the ones under it (`under`) his notes. The projects the change names, in
 * `text` or `projects`, are the ones it serves from now on; naming none keeps the ones its old lines (`was`) named: his
 * app shows a goal without its ids.
 */
function goalLinesOf(text: string, projects?: string[], was: string[] = []) {
  const [, ...under] = was;
  const named = projectsIn(text);
  const given =
    projects !== undefined || named.length > 0
      ? [...(projects ?? []), ...named]
      : undefined;
  const rest = given
    ? under.flatMap((line) => {
        const next = lineNamingOnly(line, given);
        return next.trim() !== "" || line.trim() === "" ? [next] : [];
      })
    : under;
  const written = projectsIn([text, ...rest].join("\n"));
  const ids = [...new Set(given ?? projectsIn(was.join("\n")))].filter(
    (id) => !written.includes(id)
  );
  const bracket = ids.map((id) => `\`${id}\``).join(", ");
  return [bracket !== "" ? `${text.trimEnd()} (${bracket})` : text, ...rest];
}

/** me.md with a numbered goal added at the end of `## Goals`, or goal `number` reworded. */
export function withGoal(
  me: string,
  text: string,
  { number, projects }: { number?: number; projects?: string[] }
) {
  const lines = me.trimEnd().split(LINE_END);
  const goals = ownerSection(lines, "Goals");
  const body = text.replace(GOAL_NUMBER, "");
  if (NEWLINE.test(body)) {
    refuse("a goal is one line.");
  }
  keptOwnerText(body);
  if (!goals) {
    return number !== undefined
      ? refuse("me.md has no goals.")
      : `${lines.join("\n")}\n\n## Goals\n1. ${goalLinesOf(body, projects).join("\n")}\n`;
  }
  const starts = goalStartsOf(lines, goals);
  const start = number !== undefined ? starts[number - 1] : goals.end;
  if (start === undefined) {
    return refuse(`there is no goal ${number}.`);
  }
  const was =
    number === undefined ? [] : lines.slice(start, starts[number] ?? goals.end);
  const [first, ...under] = goalLinesOf(body, projects, was);
  lines.splice(
    start,
    was.length,
    `${number ?? starts.length + 1}. ${first}`,
    ...under
  );
  return `${lines.join("\n")}\n`;
}

/** me.md's goals as blocks (a goal's line and the lines under it), with where `## Goals` is. */
function goalBlocksOf(me: string) {
  const lines = me.trimEnd().split(LINE_END);
  const goals = ownerSection(lines, "Goals") ?? refuse("me.md has no goals.");
  const starts = goalStartsOf(lines, goals);
  const blocks = starts.map((start, k) =>
    lines.slice(start, starts[k + 1] ?? goals.end)
  );
  return { blocks, first: starts[0] ?? goals.end, goals, lines };
}

/**
 * me.md with `## Goals` replaced whole: goal `number` removed, or the goals in `order` (each number once), renumbered;
 * each goal's own words untouched.
 */
export function withGoalsRewritten(
  me: string,
  change: { number: number } | { order: number[] }
) {
  const { blocks, first, goals, lines } = goalBlocksOf(me);
  const order =
    "number" in change
      ? blocks.flatMap((_, k) => (k + 1 === change.number ? [] : [k + 1]))
      : change.order;
  if ("number" in change && change.number > blocks.length) {
    refuse(`there is no goal ${change.number}.`);
  }
  if (
    "order" in change &&
    (order.length !== blocks.length ||
      new Set(order).size !== order.length ||
      order.some((n) => n > blocks.length))
  ) {
    refuse(`\`order\` names each of his ${blocks.length} goals once.`);
  }
  const head = lines.slice(goals.at + 1, first);
  const body = order.flatMap((n, k) => {
    const [line = "", ...rest] = blocks[n - 1] ?? [];
    return [line.replace(GOAL_NUMBER, `${k + 1}. `), ...rest];
  });
  lines.splice(goals.at + 1, goals.end - goals.at - 1, ...head, ...body);
  return `${lines.join("\n")}\n`;
}

/** me.md with its first paragraph, who he is (under `# Me`, made there when it has none), set to `text`. */
export function withAbout(me: string, text: string) {
  const words = keptOwnerText(text.trim());
  if (words === "") {
    refuse("who he is needs words.");
  }
  if (BLANK_LINE.test(words)) {
    refuse("who he is is one paragraph.");
  }
  if (!ME_HEADING.test(me)) {
    refuse("me.md does not open with `# Me`.");
  }
  const about = me.match(ABOUT);
  return about
    ? me.replace(about[0], () => `# Me\n\n${words}`)
    : me.replace(ME_HEADING, () => `# Me\n\n${words}\n\n`);
}

/** me.md with `## What Life may keep` set to `text` (the section made at the end if it was not there). */
export function withMayKeep(me: string, text: string) {
  const lines = me.trimEnd().split(LINE_END);
  const section = ownerSection(lines, "What Life may keep");
  if (!section) {
    return `${lines.join("\n")}\n\n## What Life may keep\n${text}\n`;
  }
  lines.splice(section.at + 1, section.end - section.at - 1, text);
  return `${lines.join("\n")}\n`;
}

/** A text that lands in me.md: never a line that would start a section of its own. */
export const keptOwnerText = (text: string) =>
  HEADING.test(text) ? refuse("a line may not start with `#`.") : text;

/** Whether a list file's new text holds what it held (its flow style may differ: an add and an edit write differently). */
export function isSameEntries(
  path: string,
  was: string | undefined,
  text: string
) {
  if (was === undefined) {
    return false;
  }
  return (
    was === text ||
    (path.endsWith(".yaml") && isDeepStrictEqual(parse(was), parse(text)))
  );
}

const VERBS = {
  add: "Added",
  edit: "Changed",
  remove: "Removed",
  reorder: "Reordered",
} as const;
const RECEIPT_KINDS = {
  area: "area",
  goal: "goal",
  may_keep: "what Life may keep",
  me: "who you are",
  organization: "organization",
  person: "person",
  project: "project",
} as const;

/** The receipt's line of a change that landed: its verb, its kind and its name as he reads them. */
export function directoryReceiptOf(a: DirectoryEntryChange) {
  if (a.kind === "goal") {
    return a.action === "reorder"
      ? "Reordered your goals"
      : `${VERBS[a.action]} a goal`;
  }
  if (a.kind === "me" || a.kind === "may_keep") {
    return `Changed ${RECEIPT_KINDS[a.kind]}`;
  }
  const name = a.name ?? a.id;
  return `${VERBS[a.action]} ${RECEIPT_KINDS[a.kind]}${name !== undefined && name !== "" ? ` "${name}"` : ""}`;
}

/** The ref a change's receipt opens: the entry it wrote, when it still stands. */
const REF_PREFIXES: Partial<Record<DirectoryEntryChange["kind"], string>> = {
  area: "area",
  organization: "person",
  person: "person",
  project: "project",
};

export function directoryRefOf(a: DirectoryEntryChange): string | undefined {
  const prefix = a.action === "remove" ? undefined : REF_PREFIXES[a.kind];
  const id = a.id ?? directorySlugOf(a.name ?? "");
  return prefix === undefined || id === "" ? undefined : `${prefix}:${id}`;
}
