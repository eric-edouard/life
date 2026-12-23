import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { YAMLMap } from "yaml";
import { isCollection, isMap, isSeq, parse, parseDocument } from "yaml";
import { z } from "zod";

import { writeWhole } from "../../core/files";
import { withoutMarks } from "../../core/fold-text";
import { oneAtATimeAcross } from "../../core/lock";
import {
  FRONTMATTER as FRONT,
  parseFrontmatter,
} from "../../core/markdown-frontmatter";
import { LIFE_STATE_DIR, OWNER_DATA_DIR } from "../../core/paths";
import type { Entry } from "../../memory/identity/read-truth";
import {
  directoryPartiesOf,
  entriesOf,
  integrity,
  loadTruth,
} from "../../memory/identity/read-truth";
import { readOpenMatters } from "../../memory/matters/matter-index-reads";
import { commitMemory } from "../../memory/store/commit-memory";
import { PERSON } from "../../memory/units/units";
import { slug } from "../../records/fields";
import { INFERRED_PREFIX } from "../../records/inferred-person";
import { OrganizationPerson } from "../../records/organizations";
import {
  ABOUT,
  goalStartsOf,
  goalWordsOf,
  lineNamingOnly,
  ownerSection,
  projectsIn,
} from "../../records/owner-text";
import { Bcp47, ME, PictureFrom } from "../../records/people-file";
import { Project } from "../../records/project";
import { recordOwnerChange } from "../health/owner-changes";

// Changes his directory (docs/glossary.md: his people, organizations, projects, areas and goals, in truth/) by his own
// words, through the connector's `change_directory_entry`, his card's tap (`addDirectoryEntryByHisWord`,
// `addOrganizationPersonByHisWord`) or `bun life
// change-directory-entry`: the one place code writes truth/ for him. It edits text, never reserializes a
// file: a person, an organization or an area is one entry of its list (added at the end, or that one entry edited in
// place: only its fields that change are set, through the `yaml` package's Document, so his comments and spacing stay;
// `yaml` is the one YAML parser, here and wherever Life reads YAML), a project is its
// own file (new, or its frontmatter lines that change; the notes below are never touched), a goal is one numbered line
// of me.md (or, removed or reordered, the goals renumbered), what Life may keep is that one section, and who he is is
// me.md's first paragraph or his `called` in people.yaml (kind `me`). The result is checked by the same `integrity` as
// `bun life validate` on a copy of truth/ first; if it fails, nothing is written. A project is removed only while
// nothing in truth/ names it and no open matter is filed under it. Left out on purpose: deleting any other entry, and
// editing a person's birthday, projects or chats (their YAML carries his comments).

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

const NEWLINE = /[\r\n]/;
const HEADING = /^#{1,2} /m;
/** A goal's own number, at the start of its text. */
const GOAL_NUMBER = /^\s*\d+\.\s/;
const CONTINUES = /^(\s|-)/;
const ME_HEADING = /^# Me\n+/;
const BLANK_LINE = /\n\s*\n/;
const NOT_SLUG = /[^a-z0-9]+/g;
const DASHES = /^-|-$/g;

const refuse = (why: string): never => {
  throw new Error(`Not done: ${why}`);
};
const need = <T>(v: T | undefined, what: string): T =>
  v === undefined ? refuse(`${what} is needed.`) : v;

const union = (a: unknown, b: string[] = []) => [
  ...new Set([...((a as string[] | undefined) ?? []), ...b]),
];

/** A name as a slug: its latin letters and digits, lowercase, joined by dashes; empty when it has none (Thai script). */
const slugOf = (name: string) =>
  withoutMarks(name).toLowerCase().replace(NOT_SLUG, "-").replace(DASHES, "");

/** The id a new entry takes: his `id`, else his name as a slug; the schema refuses what is not one. */
function idOf(id: string | undefined, name: string) {
  const made = id ?? slugOf(name);
  return made ? slug.parse(made) : refuse("give an `id`.");
}

/** The list each kind of entry is in, its file `<list>.yaml`. */
const LISTS = {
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
    const old = map.get(k, true);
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
  const list = doc.get(key);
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
function withEntry(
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
function withFrontmatter(text: string, fields: Record<string, unknown>) {
  const lines = (
    text.match(FRONT)?.[1] ?? refuse("the project has no frontmatter.")
  ).split("\n");
  for (const [key, value] of Object.entries(fields)) {
    const line = `${key}: ${JSON.stringify(value)}`;
    const at = lines.findIndex((l) => l.startsWith(`${key}:`));
    let end = at + 1;
    while (at !== -1 && CONTINUES.test(lines[end] ?? "")) {
      end += 1;
    }
    lines.splice(at === -1 ? lines.length : at, at === -1 ? 0 : end - at, line);
  }
  return text.replace(FRONT, () => `---\n${lines.join("\n")}\n---\n`);
}

/** Refuses a change made for goals that moved or changed since he saw them (`goalsShown`): its number is another goal's now. */
function checkGoalsShown(me: string, a: Change) {
  if (a.goalsShown === undefined) {
    return;
  }
  // The blocks the change is written to, and both sides cleaned alike: words read from me.md itself match too.
  const wordsOf = (goal: string) => goalWordsOf(goal.replace(GOAL_NUMBER, ""));
  const texts = goalBlocksOf(me).blocks.map((b) => wordsOf(b.join("\n")));
  const now =
    a.action === "reorder" ? texts : texts.filter((_, k) => k + 1 === a.number);
  if (!isDeepStrictEqual(now, a.goalsShown.map(wordsOf))) {
    refuse(
      "his goals changed since they were read. Read them again, then make the change."
    );
  }
}

/** The ids a goal is given, bare: anything else would be written and read back as no project. */
const goalProjectIdsOf = (projects?: string[]) =>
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
        return next.trim() || !line.trim() ? [next] : [];
      })
    : under;
  const written = projectsIn([text, ...rest].join("\n"));
  const ids = [...new Set(given ?? projectsIn(was.join("\n")))].filter(
    (id) => !written.includes(id)
  );
  const bracket = ids.map((id) => `\`${id}\``).join(", ");
  return [bracket ? `${text.trimEnd()} (${bracket})` : text, ...rest];
}

/** me.md with a numbered goal added at the end of `## Goals`, or goal `number` reworded. */
function withGoal(
  me: string,
  text: string,
  { number, projects }: { number?: number; projects?: string[] }
) {
  const lines = me.trimEnd().split("\n");
  const goals = ownerSection(lines, "Goals");
  const body = text.replace(GOAL_NUMBER, "");
  if (NEWLINE.test(body)) {
    refuse("a goal is one line.");
  }
  kept(body);
  if (!goals) {
    return number
      ? refuse("me.md has no goals.")
      : `${lines.join("\n")}\n\n## Goals\n1. ${goalLinesOf(body, projects).join("\n")}\n`;
  }
  const starts = goalStartsOf(lines, goals);
  const start = number ? starts[number - 1] : goals.end;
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
  const lines = me.trimEnd().split("\n");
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
function withGoalsRewritten(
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
function withAbout(me: string, text: string) {
  const words = kept(text.trim()) || refuse("who he is needs words.");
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
function withMayKeep(me: string, text: string) {
  const lines = me.trimEnd().split("\n");
  const kept = ownerSection(lines, "What Life may keep");
  if (!kept) {
    return `${lines.join("\n")}\n\n## What Life may keep\n${text}\n`;
  }
  lines.splice(kept.at + 1, kept.end - kept.at - 1, text);
  return `${lines.join("\n")}\n`;
}

/** A text that lands in me.md: never a line that would start a section of its own. */
const kept = (text: string) =>
  HEADING.test(text) ? refuse("a line may not start with `#`.") : text;

type Read = (path: string) => string;

/** The people `a` names, each as the kind of entry takes them: a project's by id, an organization's with a role. */
function peopleOf<T>(
  a: Change,
  isTheKind: (p: unknown) => p is T,
  what: string
) {
  return a.people?.map((p) =>
    isTheKind(p) ? p : refuse(`a ${a.kind}'s \`people\` are ${what}.`)
  );
}
const isId = (p: unknown): p is string => typeof p === "string";
const isMember = (p: unknown): p is z.infer<typeof OrganizationPerson> =>
  typeof p === "object" && p !== null;

function projectWrite(a: DirectoryEntryChange, read: Read) {
  const isAdd = a.action === "add";
  const people = peopleOf(a, isId, "ids");
  const id = isAdd
    ? idOf(a.id, need(a.name, "`name`"))
    : slug.parse(need(a.id, "`id`"));
  const path = `projects/${id}.md`;
  if (a.goal && !a.said.includes(a.goal)) {
    refuse("a project's `goal` is his ask, word for word: in `said`.");
  }
  if (isAdd) {
    if (existsSync(join(OWNER_DATA_DIR, "truth", path))) {
      refuse(`project ${id} exists: edit it.`);
    }
    return [
      path,
      `---\nschemaVersion: 1\nid: ${id}\nname: ${JSON.stringify(need(a.name, "`name`"))}\narea: ${JSON.stringify(need(a.area, "`area`"))}\n${a.goal ? `goal: ${JSON.stringify(a.goal)}\n` : ""}status: ${a.status ?? "active"}\npeople: ${JSON.stringify(people ?? [])}\nchats: []\nrepos: ${JSON.stringify(a.repos ?? [])}\n---\n`,
    ] as const;
  }
  const text = read(path);
  const old = (parseFrontmatter(text)?.data ?? null) as Record<string, unknown>;
  return [
    path,
    withFrontmatter(text, {
      ...(a.name && { name: a.name }),
      ...(a.area && { area: a.area }),
      ...(a.goal && { goal: a.goal }),
      ...(a.status && { status: a.status }),
      ...(people && { people: union(old.people, people) }),
      ...(a.repos && { repos: union(old.repos, a.repos) }),
    }),
  ] as const;
}

/** His handles over the ones there: lists added to, never replaced. */
function handlesWith(
  old: Record<string, unknown>,
  h: NonNullable<DirectoryEntryChange["handles"]>
) {
  return {
    ...old,
    ...(h.email && { email: union(old.email, h.email) }),
    ...(h.phone && { phone: union(old.phone, h.phone) }),
    ...(h.whatsapp && { whatsapp: union(old.whatsapp, h.whatsapp) }),
    ...(h.github && { github: h.github }),
    ...(h.telegram && { telegram: h.telegram }),
    ...(h.voice && { voice: h.voice }),
  };
}

/** Who is there, his word: `people` by id, each one he names replacing that one's role and `until`. */
const peopleWith = (
  old: { id: string }[] | undefined,
  people: { id: string }[]
) => [
  ...(old ?? []).filter((p) => !people.some((x) => x.id === p.id)),
  ...people,
];

/** An organization's own fields as they will read: its domains, projects and people, his word over what was there. */
const organizationFieldsOf = (a: Change, was: Entry) => ({
  ...(a.domains && { domains: union(was.domains, a.domains) }),
  ...(a.people && {
    people: peopleWith(
      was.people,
      peopleOf(a, isMember, "each an id with a role") ?? []
    ),
  }),
  ...(a.projects && { projects: union(was.projects, a.projects) }),
});

/** A person's or an organization's own fields as they will read: handles and aliases added, his relation, picture and a person's languages. */
function partyFieldsOf(a: Change, was: Entry) {
  const handles = handlesWith(was.handles ?? {}, a.handles ?? {});
  return {
    ...(a.aliases && { aliases: union(was.aliases, a.aliases) }),
    ...(Object.keys(handles).length > 0 && { handles }),
    ...(a.relation && { relation: a.relation }),
    ...(a.pictureFrom && { pictureFrom: a.pictureFrom }),
    ...(a.kind === "person" && a.languages && { languages: a.languages }),
  };
}

/** A person's, an organization's or an area's entry as it will read: what was there, with his changes (lists added to, never replaced). */
function entryWrite(a: Change, read: Read) {
  const key = LISTS[a.kind as keyof typeof LISTS];
  const file = `${key}.yaml`;
  const text = read(file);
  const isAdd = a.action === "add";
  const id = isAdd ? idOf(a.id, need(a.name, "`name`")) : need(a.id, "`id`");
  const was: Entry = isAdd
    ? { id }
    : (entriesOf(text, key).find((e) => e.id === id) ??
      refuse(
        id.startsWith(INFERRED_PREFIX) &&
          (a.kind === "person" || a.kind === "organization")
          ? `${id} is Life's guess, not in his directory: add the ${a.kind}, then \`correct_memory\` kind \`same-person\` from person:${id} to it.`
          : `${a.kind} ${id} is not in his directory.`
      ));
  const entry: Record<string, unknown> = {
    ...was,
    name: a.name ?? need(was.name, "`name`"),
    ...((a.kind === "person" || a.kind === "organization") &&
      partyFieldsOf(a, was)),
    ...(a.kind === "organization" && organizationFieldsOf(a, was)),
  };
  return [
    file,
    withEntry(text, key, entry, isAdd ? undefined : { id, was: { ...was } }),
  ] as const;
}

/** Who he is: me.md's first paragraph (`text`) or what Life calls him (`called`, his entry in people.yaml), one per change. */
function meWrite(a: Change, read: Read) {
  if (a.languages !== undefined) {
    refuse("languages use kind `person` with id `me`, not kind `me`.");
  }
  if (
    a.action !== "edit" ||
    (a.text === undefined) === (a.called === undefined)
  ) {
    refuse(
      "kind `me` is an `edit` of `text` (who he is) or `called`, one at a time."
    );
  }
  if (a.text !== undefined) {
    return ["me.md", withAbout(read("me.md"), a.text)] as const;
  }
  const text = read("people.yaml");
  const was =
    entriesOf(text, "people").find((e) => e.id === ME) ??
    refuse("people.yaml has no `me`.");
  return [
    "people.yaml",
    withEntry(
      text,
      "people",
      { ...was, called: a.called },
      { id: ME, was: { ...was } }
    ),
  ] as const;
}

/**
 * A project's file to delete (`null` text): `id` a slug naming a file whose own `id` is it, and no open matter filed
 * under it (a matter keeps a removed project's bare id). What else in truth/ names it is `integrity`'s, on the copy.
 */
function projectRemoval(a: Change, read: Read) {
  const id = slug.parse(need(a.id, "`id`"));
  const path = `projects/${id}.md`;
  const data: unknown = parseFrontmatter(read(path))?.data;
  const declared =
    typeof data === "object" && data !== null && "id" in data
      ? data.id
      : undefined;
  if (declared !== id) {
    refuse(`truth/${path} does not declare id ${id}.`);
  }
  const filed = readOpenMatters().filter((m) => m.projects.includes(id));
  if (filed.length > 0) {
    refuse(
      `${filed.length} open matter${filed.length === 1 ? " is" : "s are"} filed under project ${id}: close or move ${filed.length === 1 ? "it" : "them"} first.`
    );
  }
  return [path, null] as const;
}

/** The one file this change writes: its path under truth/ and its new text, or `null` to delete it. Pure: nothing is written. */
function writeOf(a: Change, read: Read): readonly [string, string | null] {
  if (a.action === "remove" && a.kind === "project") {
    return projectRemoval(a, read);
  }
  if (a.action === "remove" || a.action === "reorder") {
    if (a.kind !== "goal") {
      refuse("only a goal or a project is removed; only goals are reordered.");
    }
    checkGoalsShown(read("me.md"), a);
    return [
      "me.md",
      withGoalsRewritten(
        read("me.md"),
        a.action === "remove"
          ? { number: need(a.number, "`number`") }
          : { order: need(a.order, "`order`") }
      ),
    ] as const;
  }
  if (a.kind === "me") {
    return meWrite(a, read);
  }
  if (a.kind === "goal") {
    const me = read("me.md");
    const number = a.action === "add" ? undefined : need(a.number, "`number`");
    if (number !== undefined) {
      checkGoalsShown(me, a);
    }
    return [
      "me.md",
      withGoal(me, need(a.text, "`text`"), {
        number,
        projects: goalProjectIdsOf(a.projects),
      }),
    ] as const;
  }
  if (a.kind === "may_keep") {
    return [
      "me.md",
      withMayKeep(read("me.md"), kept(need(a.text, "`text`"))),
    ] as const;
  }
  return a.kind === "project" ? projectWrite(a, read) : entryWrite(a, read);
}

/** What the change is called in the commit and in what Life keeps of his words. */
const whatOf = (a: Change) =>
  `${a.action} ${a.kind} ${a.id ?? a.name ?? a.number ?? a.order?.join(",") ?? a.called ?? ""}`.trim();

/** One change at a time, across processes (the connector's, the main session's, the CLI's): two calls would each read the file the other is about to write. */
const inTurn = oneAtATimeAcross(join(LIFE_STATE_DIR, "directory.lock"));

/**
 * Applies one change he asked for in his own words (`said`): validated on a copy of truth/ first, then written,
 * recorded as an owner change (never told-life), and committed in his data repo. Returns what changed; throws, changing nothing, when it is refused.
 */
export function changeDirectoryEntry(a: Change) {
  return inTurn(() => apply(a));
}

/**
 * Adds a person or an organization to his directory by the name he gave answering a check (`namedIn`, the name card's
 * "Organization"), with what else he said of it (`relation`); gives its ref. Its id is the name's slug, numbered past one
 * taken by either kind (a second "Sam"), or its kind for a name with no latin letters.
 */
export async function addDirectoryEntryByHisWord(
  kind: "person" | "organization",
  name: string,
  said: string,
  fields: { relation?: string } = {}
) {
  // ponytail: ids read outside the queue: two adds of one name at once, the second refused as a duplicate; its retry finds
  // the name in truth/. Fine for one owner; read inside `apply` if answers ever race.
  const taken = new Set(directoryPartiesOf(await loadTruth()).map((p) => p.id));
  const base = slugOf(name) || kind;
  let id = base;
  for (let n = 2; taken.has(id); n += 1) {
    id = `${base}-${n}`;
  }
  await changeDirectoryEntry({
    action: "add",
    id,
    kind,
    name,
    said,
    ...fields,
  });
  return `person:${id}`;
}

/**
 * Adds a person of his directory to an organization of it with a role, by his Yes on an at organization card
 * (life#874): that one member of its `people`, through `changeDirectoryEntry`; refused when they are there already.
 */
export async function addOrganizationPersonByHisWord(
  organization: string,
  person: string,
  role: string,
  said: string
) {
  const id = organization.replace(PERSON, "");
  const member = person.replace(PERSON, "");
  const o = (await loadTruth()).organizations.find((x) => x.id === id);
  if (o?.people.some((m) => m.id === member)) {
    refuse(`${member} is already at ${id}.`);
  }
  return await changeDirectoryEntry({
    action: "edit",
    id,
    kind: "organization",
    people: [{ id: member, role }],
    said,
  });
}

const readOr = (file: string) =>
  existsSync(file) ? readFileSync(file, "utf-8") : undefined;

/** Whether a list file's new text holds what it held (its flow style may differ: an add and an edit write differently). */
function isSameEntries(path: string, was: string | undefined, text: string) {
  if (was === undefined) {
    return false;
  }
  return (
    was === text ||
    (path.endsWith(".yaml") && isDeepStrictEqual(parse(was), parse(text)))
  );
}

/** How a change that left his directory as it was begins: no write, no receipt. */
export const UNCHANGED = "Unchanged:";

/** An empty organizations.yaml: the one list file a directory may not hold yet. */
const NO_ORGANIZATIONS = "schemaVersion: 1\norganizations: []\n";

async function apply(a: Change) {
  const truth = join(OWNER_DATA_DIR, "truth");
  const [path, text] = writeOf(a, (p) => {
    if (existsSync(join(truth, p))) {
      return readFileSync(join(truth, p), "utf-8");
    }
    return p === "organizations.yaml"
      ? NO_ORGANIZATIONS
      : refuse(`truth/${p} is not there.`);
  });
  // An edit that leaves the file as it is writes nothing and commits nothing: no receipt either.
  if (text !== null && isSameEntries(path, readOr(join(truth, path)), text)) {
    return `${UNCHANGED} ${whatOf(a)} leaves his directory as it was.`;
  }
  const scratch = mkdtempSync(join(tmpdir(), "life-directory-"));
  try {
    cpSync(truth, join(scratch, "truth"), { recursive: true });
    if (text === null) {
      rmSync(join(scratch, "truth", path));
    } else {
      writeFileSync(join(scratch, "truth", path), text);
    }
    const issues = integrity(await loadTruth(scratch));
    if (issues.length > 0) {
      refuse(`his directory would not be consistent: ${issues.join("; ")}`);
    }
  } catch (error) {
    const { message } = error as Error;
    throw new Error(
      message.startsWith("Not done")
        ? message
        : `Not done: the result would not read as his truth/ (${message}).`,
      { cause: error }
    );
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
  mkdirSync(join(truth, "projects"), { recursive: true });
  if (text === null) {
    rmSync(join(truth, path));
  } else {
    writeWhole(join(truth, path), text);
  }
  const what = whatOf(a);
  // His words stay in the commit and the owner-change line, never memory: a directory change is no fact he told
  // Life, and the night must never act on it (turn 1523 of 17 Dec 2026).
  recordOwnerChange({
    act: "directory",
    allowedBy: a.said,
    ref: `truth/${path}`,
    what,
  });
  let committed = true;
  try {
    await commitMemory(["truth"], `Truth, by his words: ${what}\n\n${a.said}`);
  } catch {
    // Written is done: git may be busy (the night holds its index); the night's run commits truth/ too.
    committed = false;
  }
  return committed
    ? `Done: ${what}.`
    : `Done: ${what}; committed with the night's run.`;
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
  return `${VERBS[a.action]} ${RECEIPT_KINDS[a.kind]}${name ? ` "${name}"` : ""}`;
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
  const id = a.id ?? slugOf(a.name ?? "");
  return prefix === undefined || id === "" ? undefined : `${prefix}:${id}`;
}
