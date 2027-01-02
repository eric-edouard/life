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

import type { z } from "zod";

import { writeWhole } from "../../core/files";
import { oneAtATimeAcross } from "../../core/lock";
import { parseFrontmatter } from "../../core/markdown-frontmatter";
import { LIFE_STATE_DIR, OWNER_DATA_DIR } from "../../core/paths";
import { thrownErrorOf } from "../../core/thrown-error";
import type { Entry } from "../../memory/identity/read-truth";
import {
  directoryPartiesOf,
  entriesOf,
  integrity,
  loadTruth,
} from "../../memory/identity/read-truth";
import { readOpenMatters } from "../../memory/matters/matter-index-reads";
import { commitMemory } from "../../memory/store/memory-lock";
import { sourceByName } from "../../memory/units/sources";
import { PERSON } from "../../memory/units/units";
import { slug } from "../../records/fields";
import { INFERRED_PREFIX } from "../../records/inferred-person";
import type { OrganizationPerson } from "../../records/organizations";
import { ME } from "../../records/people-file";
import { recordOwnerChange } from "../health/owner-changes";
import type { DirectoryEntryChange } from "./directory-entry-edits";
import {
  checkGoalsShown,
  directoryEntryIdOf,
  directorySlugOf,
  goalProjectIdsOf,
  isSameEntries,
  keptOwnerText,
  LISTS,
  need,
  refuse,
  union,
  withAbout,
  withEntry,
  withFrontmatter,
  withGoal,
  withGoalsRewritten,
  withMayKeep,
} from "./directory-entry-edits";
import type { ContactAddition } from "./save-in-contacts";
import { contactAdditionOf, saveInContacts } from "./save-in-contacts";

export {
  DirectoryEntryChange,
  directoryReceiptOf,
  directoryRefOf,
  listRow,
} from "./directory-entry-edits";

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

type Change = DirectoryEntryChange;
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
    ? directoryEntryIdOf(a.id, need(a.name, "`name`"))
    : slug.parse(need(a.id, "`id`"));
  const path = `projects/${id}.md`;
  if (a.goal !== undefined && a.goal !== "" && !a.said.includes(a.goal)) {
    refuse("a project's `goal` is his ask, word for word: in `said`.");
  }
  if (isAdd) {
    if (existsSync(join(OWNER_DATA_DIR, "truth", path))) {
      refuse(`project ${id} exists: edit it.`);
    }
    return [
      path,
      `---\nschemaVersion: 1\nid: ${id}\nname: ${JSON.stringify(need(a.name, "`name`"))}\narea: ${JSON.stringify(need(a.area, "`area`"))}\n${a.goal !== undefined && a.goal !== "" ? `goal: ${JSON.stringify(a.goal)}\n` : ""}status: ${a.status ?? "active"}\npeople: ${JSON.stringify(people ?? [])}\nchats: []\nrepos: ${JSON.stringify(a.repos ?? [])}\n---\n`,
    ] as const;
  }
  const text = read(path);
  const parsedData: unknown = parseFrontmatter(text)?.data;
  const current: Record<string, unknown> =
    typeof parsedData === "object" && parsedData !== null
      ? { ...parsedData }
      : {};
  return [
    path,
    withFrontmatter(text, {
      ...(a.name !== undefined && a.name !== "" && { name: a.name }),
      ...(a.area !== undefined && a.area !== "" && { area: a.area }),
      ...(a.goal !== undefined && a.goal !== "" && { goal: a.goal }),
      ...(a.status && { status: a.status }),
      ...(people && { people: union(current.people, people) }),
      ...(a.repos && { repos: union(current.repos, a.repos) }),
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
    ...(h.github !== undefined && h.github !== "" && { github: h.github }),
    ...(h.telegram !== undefined &&
      h.telegram !== "" && { telegram: h.telegram }),
    ...(h.voice !== undefined && h.voice !== "" && { voice: h.voice }),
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
  if (
    a.pictureFrom !== undefined &&
    a.pictureFrom !== "contacts" &&
    a.pictureFrom !== "none" &&
    sourceByName(a.pictureFrom) === undefined
  ) {
    refuse(`pictureFrom "${a.pictureFrom}" is not a known source.`);
  }
  const handles = handlesWith(was.handles ?? {}, a.handles ?? {});
  return {
    ...(a.aliases && { aliases: union(was.aliases, a.aliases) }),
    ...(Object.keys(handles).length > 0 && { handles }),
    ...(a.relation !== undefined &&
      a.relation !== "" && { relation: a.relation }),
    ...(a.pictureFrom !== undefined &&
      a.pictureFrom !== "" && { pictureFrom: a.pictureFrom }),
    ...(a.kind === "person" && a.languages && { languages: a.languages }),
  };
}

/** A person's, an organization's or an area's entry as it will read: what was there, with his changes (lists added to, never replaced). */
function entryWrite(a: Change, kind: keyof typeof LISTS, read: Read) {
  const key = LISTS[kind];
  const file = `${key}.yaml`;
  const text = read(file);
  const isAdd = a.action === "add";
  const id = isAdd
    ? directoryEntryIdOf(a.id, need(a.name, "`name`"))
    : need(a.id, "`id`");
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
      withMayKeep(read("me.md"), keptOwnerText(need(a.text, "`text`"))),
    ] as const;
  }
  return a.kind === "project"
    ? projectWrite(a, read)
    : entryWrite(a, a.kind, read);
}

/** What the change is called in the commit and in what Life keeps of his words. */
const whatOf = (a: Change) =>
  `${a.action} ${a.kind} ${a.id ?? a.name ?? a.number ?? a.order?.join(",") ?? a.called ?? ""}`.trim();

/** One change at a time, across processes (the connector's, the main session's, the CLI's): two calls would each read the file the other is about to write. */
const inTurn = oneAtATimeAcross(join(LIFE_STATE_DIR, "directory.lock"));

/**
 * Applies one change he asked for in his own words (`said`): validated on a copy of truth/ first, then written,
 * recorded as an owner change (never told-life), and committed in his data repo; then a person's new phone or mail goes
 * into his Contacts too (`saveInContacts`), which never undoes or holds the change. Returns what changed; throws,
 * changing nothing, when it is refused.
 */
export async function changeDirectoryEntry(
  a: Change,
  save: typeof saveInContacts = saveInContacts
) {
  const { added, done } = await inTurn(() => apply(a));
  return added ? `${done} ${await save(added)}` : done;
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
  const base = directorySlugOf(name) || kind;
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
  if (o?.people.some((m) => m.id === member) === true) {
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

/** How a change that left his directory as it was begins: no write, no receipt. */
export const UNCHANGED = "Unchanged:";

/** An empty organizations.yaml: the one list file a directory may not hold yet. */
const NO_ORGANIZATIONS = "schemaVersion: 1\norganizations: []\n";

async function apply(
  a: Change
): Promise<{ added?: ContactAddition | undefined; done: string }> {
  const truth = join(OWNER_DATA_DIR, "truth");
  const read = (p: string) => {
    if (existsSync(join(truth, p))) {
      return readFileSync(join(truth, p), "utf-8");
    }
    return p === "organizations.yaml"
      ? NO_ORGANIZATIONS
      : refuse(`truth/${p} is not there.`);
  };
  const [path, text] = writeOf(a, read);
  // An edit that leaves the file as it is writes nothing and commits nothing: no receipt either.
  if (text !== null && isSameEntries(path, readOr(join(truth, path)), text)) {
    return {
      done: `${UNCHANGED} ${whatOf(a)} leaves his directory as it was.`,
    };
  }
  const added =
    path === "people.yaml" && text !== null
      ? contactAdditionOf(
          entriesOf(read(path), "people"),
          entriesOf(text, "people")
        )
      : undefined;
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
    const { message } = thrownErrorOf(error);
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
  return {
    added,
    done: committed
      ? `Done: ${what}.`
      : `Done: ${what}; committed with the night's run.`,
  };
}
