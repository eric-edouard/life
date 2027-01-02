import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { parse } from "yaml";
import { z } from "zod";

import { BoundedCache } from "../../core/cached";
import { keptReader } from "../../core/file-read-cache";
import { readChangeStamp } from "../../core/file-stamp";
import { git, gitOut } from "../../core/git";
import { parseFrontmatter } from "../../core/markdown-frontmatter";
import { OWNER_DATA_DIR } from "../../core/paths";
import type { Area } from "../../records/areas";
import { AreasFile } from "../../records/areas";
import type { Chat } from "../../records/chats";
import { ChatsFile } from "../../records/chats";
import { CONTACT_PREFIX } from "../../records/contact-person";
import { INFERRED_PREFIX } from "../../records/inferred-person";
import type { Organization } from "../../records/organizations";
import { OrganizationsFile } from "../../records/organizations";
import { goalProjects, parseOwnerText } from "../../records/owner-text";
import type { DirectoryParty, Person } from "../../records/people-file";
import { ME, PeopleFile, parseOwnerEntry } from "../../records/people-file";
import { Project } from "../../records/project";

/** The owner as an entity ref: the center of his memory. */
export const OWNER = `person:${ME}`;
/** The people other than the owner among an observation's entity refs. */
export const othersIn = (subjects: string[]) =>
  subjects.filter((e) => e.startsWith("person:") && e !== OWNER);
export interface Truth {
  areas: Area[];
  chats: Chat[];
  /** truth/me.md, read once: all of it, its first paragraph, his goals and what Life may keep (none: no limit). */
  me: ReturnType<typeof parseOwnerText>;
  /** truth/organizations.yaml; none when the file is not there. */
  organizations: Organization[];
  people: Person[];
  projects: (Project & { notes: string })[];
}

/** How much of a project's notes (the body of `truth/projects/<id>.md`) an area page's hold and an agent's packet show, cut at a word (`clip`). */
export const PROJECT_NOTES_MAX = 1500;

/** A project's one line, as the area read, an area page's hold and an agent's packet show it: name, id, status, deadlines, repos. */
export const projectHeaderOf = (
  p: Pick<Project, "deadlines" | "id" | "name" | "repos" | "status">
) =>
  `Project ${p.name} (${p.id}, ${p.status})${p.deadlines.map((d) => `; ${d.date}: ${d.what}`).join("")}${p.repos.length > 0 ? `; repos: ${p.repos.join(", ")}` : ""}`;

/** Everyone in his directory: its people, then its organizations (`DirectoryParty`). The one join of the two lists. */
export const directoryPartiesOf = ({
  organizations,
  people,
}: Pick<Truth, "organizations" | "people">): DirectoryParty[] => [
  ...people,
  ...organizations,
];

async function yaml(path: string): Promise<unknown> {
  return parse(await Bun.file(path).text());
}

function frontmatter(text: string, path: string) {
  const found = parseFrontmatter(text);
  if (!found) {
    throw new Error(`${path}: missing --- frontmatter ---`);
  }
  return { body: found.body.trim(), data: found.data };
}

/** His truth/ folder. */
export const TRUTH = join(OWNER_DATA_DIR, "truth");

/** truth/me.md, read fresh. */
export const loadMe = async (data = OWNER_DATA_DIR) =>
  parseOwnerText(await Bun.file(join(data, "truth", "me.md")).text());

/** truth/me.md, read synchronously; undefined when the file is absent. */
export function readMeSync(data = OWNER_DATA_DIR) {
  const file = join(data, "truth", "me.md");
  return existsSync(file)
    ? parseOwnerText(readFileSync(file, "utf-8"))
    : undefined;
}

/** What truth/me.md says Life may keep, read now: none when the section or the file is absent. */
export const readMayKeep = (data = OWNER_DATA_DIR) => readMeSync(data)?.mayKeep;

const keptOwnerEntry = keptReader((file) =>
  existsSync(file) ? parseOwnerEntry(readFileSync(file, "utf-8")) : undefined
);

/** The owner's entry, kept until people.yaml changes; undefined when absent. */
export const readOwnerEntry = (data = OWNER_DATA_DIR) =>
  keptOwnerEntry(join(data, "truth", "people.yaml"));

/** The owner's name, first email and first phone from truth/people.yaml, read synchronously; undefined when absent. */
export function readOwner(data = OWNER_DATA_DIR) {
  const me = readOwnerEntry(data);
  if (!me) {
    return undefined;
  }
  return {
    ...((me.handles.email[0] ?? "") !== ""
      ? { email: me.handles.email[0] }
      : {}),
    name: me.name,
    ...((me.handles.phone[0] ?? "") !== ""
      ? { phone: me.handles.phone[0] }
      : {}),
  };
}

/** Every phone and email of the owner's own (truth/people.yaml): what his note-to-self chat is found by. */
export const readOwnerHandles = (data = OWNER_DATA_DIR) => {
  const me = readOwnerEntry(data);
  return me ? [...me.handles.phone, ...me.handles.email] : [];
};

/** Each project's area (`truth/projects/*.md`), read synchronously: a project whose file doesn't parse is left out. */
export function readProjectAreas(data = OWNER_DATA_DIR) {
  const dir = join(data, "truth", "projects");
  const names = existsSync(dir)
    ? readdirSync(dir).filter((n) => n.endsWith(".md"))
    : [];
  return new Map(
    names.flatMap((name) => {
      const head = parseFrontmatter(readFileSync(join(dir, name), "utf-8"));
      const p = Project.safeParse(head?.data);
      return p.success ? [[p.data.id, p.data.area] as const] : [];
    })
  );
}

/** His area ids (`truth/areas.yaml`), read synchronously; none when the file is absent. */
export function readAreaIds(data = OWNER_DATA_DIR) {
  const file = join(data, "truth", "areas.yaml");
  return existsSync(file)
    ? AreasFile.parse(parse(readFileSync(file, "utf-8"))).areas.map((a) => a.id)
    : [];
}

/**
 * What his agent AI can differ for, by name, read synchronously: his areas, then his projects not done or dropped, each
 * keyed as `agentService.scopes` keys it. One in `kept` stays when it is over. A project that
 * doesn't fit is left out; undefined when a file can't be read, so nothing is listed as if it were all.
 */
export function readAgentScopeNames(
  kept: readonly string[] = [],
  data = OWNER_DATA_DIR
): { area?: string; id: string; name: string }[] | undefined {
  try {
    const file = join(data, "truth", "areas.yaml");
    const { areas } = existsSync(file)
      ? AreasFile.parse(parse(readFileSync(file, "utf-8")))
      : { areas: [] };
    const dir = join(data, "truth", "projects");
    const files = existsSync(dir)
      ? readdirSync(dir).filter((n) => n.endsWith(".md"))
      : [];
    const projects = files.flatMap((name) => {
      const head = parseFrontmatter(readFileSync(join(dir, name), "utf-8"));
      const p = Project.safeParse(head?.data);
      if (!p.success) return [];
      const id = `project:${p.data.id}`;
      const isOver = p.data.status === "done" || p.data.status === "dropped";
      return isOver && !kept.includes(id)
        ? []
        : [{ area: `area:${p.data.area}`, id, name: p.data.name }];
    });
    return [
      ...areas.map((a) => ({ id: `area:${a.id}`, name: a.name })),
      ...projects.toSorted((a, b) => a.name.localeCompare(b.name)),
    ];
  } catch {
    return undefined;
  }
}

const keptTruth = new BoundedCache<
  string,
  { promise: Promise<Truth>; stamp: string }
>(8);

async function readTruthFiles(data: string): Promise<Truth> {
  const dir = join(data, "truth");
  const orgs = join(dir, "organizations.yaml");
  const [peopleRaw, chatsRaw, areasRaw, orgsRaw, projectFiles, me] =
    await Promise.all([
      yaml(join(dir, "people.yaml")),
      yaml(join(dir, "chats.yaml")),
      yaml(join(dir, "areas.yaml")),
      existsSync(orgs) ? yaml(orgs) : Promise.resolve(undefined),
      readdir(join(dir, "projects")),
      loadMe(data),
    ]);
  const { people } = PeopleFile.parse(peopleRaw);
  const { chats } = ChatsFile.parse(chatsRaw);
  const { areas } = AreasFile.parse(areasRaw);
  const { organizations } =
    orgsRaw === undefined
      ? { organizations: [] }
      : OrganizationsFile.parse(orgsRaw);
  const names = projectFiles.filter((n) => n.endsWith(".md")).sort();
  const projects = await Promise.all(
    names.map(async (name) => {
      const path = join(dir, "projects", name);
      const { data: head, body } = frontmatter(
        await Bun.file(path).text(),
        path
      );
      return { ...Project.parse(head), notes: body };
    })
  );
  return {
    areas,
    chats,
    me,
    organizations,
    people,
    projects,
  };
}

export function loadTruth(data = OWNER_DATA_DIR): Promise<Truth> {
  const dir = join(data, "truth");
  const stamp = readChangeStamp([dir]);
  const cached = keptTruth.get(dir);
  if (cached?.stamp === stamp) {
    return cached.promise;
  }
  const promise = readTruthFiles(data);
  const entry = { promise, stamp };
  keptTruth.set(dir, entry, 64);
  promise.catch(() => {
    if (keptTruth.peek(dir) === entry) {
      keptTruth.delete(dir);
    }
  });
  return promise;
}

/** A party's phones and emails (their `whatsapp`, `phone` and `email`): the handles with a contact key. */
export function phonesAndEmailsOf(
  p: Pick<DirectoryParty, "handles">
): string[] {
  const { whatsapp, phone, email } = p.handles;
  return [...whatsapp, ...phone, ...email.map((h) => h.toLowerCase())];
}

/** Every handle a party has, normalized the way senders are looked up: emails lower-cased. */
export function handlesOf(p: Pick<DirectoryParty, "handles">): string[] {
  const { github, telegram, voice } = p.handles;
  return [
    ...phonesAndEmailsOf(p),
    ...(typeof github === "string" && github !== ""
      ? [github.toLowerCase()]
      : []),
    ...(typeof voice === "string" && voice !== "" ? [voice] : []),
    ...(typeof telegram === "string" && telegram !== "" ? [telegram] : []),
  ];
}

/**
 * A project's people and chats as the directory holds them, for an agent on it: its `people` ids in order, then whoever
 * lists the project in their own `projects` (the two directions are independent); its chats by the key a wait's `chat`
 * filter compares, exactly. A WhatsApp chat's key is its `whatsapp` id or its own id when that is one (read from the Mac app).
 * A room id alone is uncertain because a new bridge can copy the same conversation into a different room.
 * Null when the directory has no such project.
 */
export function projectPeopleAndChatsOf(
  truth: Pick<Truth, "chats" | "organizations" | "people" | "projects">,
  project: string
) {
  const { chats, projects } = truth;
  const people = directoryPartiesOf(truth);
  const p = projects.find((x) => x.id === project);
  if (!p) {
    return null;
  }
  const ids = new Set([
    ...p.people,
    ...people.filter((x) => x.projects.includes(project)).map((x) => x.id),
  ]);
  return {
    chats: p.chats.flatMap((id) => {
      const c = chats.find((x) => x.id === id);
      return c
        ? [
            {
              isSure:
                (typeof c.whatsapp === "string" && c.whatsapp !== "") ||
                !c.id.startsWith("!"),
              key: c.whatsapp ?? c.id,
              name: c.name,
            },
          ]
        : [];
    }),
    people: [...ids].flatMap((id) => {
      const x = people.find((y) => y.id === id);
      return x
        ? [
            {
              aliases: x.aliases,
              handles: Object.entries(x.handles).flatMap(([platform, v]) => {
                const values = ([] as string[]).concat(v);
                return values.length ? [{ platform, values }] : [];
              }),
              id: x.id,
              name: x.name,
            },
          ]
        : [];
    }),
  };
}

/** People and organizations share one id space and their handles: a clash is refused. Gives every party's id. */
function checkParties(truth: Truth, issues: string[]): Set<string> {
  const ids = new Set<string>();
  const owner = new Map<string, string>();
  for (const p of directoryPartiesOf(truth)) {
    if (ids.has(p.id)) {
      issues.push(`person ${p.id} is listed twice`);
    }
    ids.add(p.id);
    if (p.id.startsWith(INFERRED_PREFIX)) {
      issues.push(
        `person ${p.id}: "${INFERRED_PREFIX}" ids are Life's inferred people`
      );
    }
    if (p.id.startsWith(CONTACT_PREFIX)) {
      issues.push(
        `person ${p.id}: "${CONTACT_PREFIX}" ids are the people his Contacts name`
      );
    }
    for (const h of new Set(handlesOf(p))) {
      const other = owner.get(h);
      if (typeof other === "string" && other !== "" && other !== p.id) {
        issues.push(`${h} belongs to both ${other} and ${p.id}`);
      }
      owner.set(h, p.id);
    }
  }
  if (!truth.people.some((p) => p.id === ME)) {
    issues.push(`people.yaml needs the owner as id "${ME}"`);
  }
  return ids;
}

/** An organization's people are people of his directory, and its projects exist. */
function checkOrganizations(
  { organizations, people }: Truth,
  projectIds: Set<string>,
  issues: string[]
) {
  const personIds = new Set(people.map((p) => p.id));
  for (const o of organizations) {
    for (const m of o.people.filter((x) => !personIds.has(x.id))) {
      issues.push(`organization ${o.id} names unknown person ${m.id}`);
    }
    for (const pr of o.projects.filter((id) => !projectIds.has(id))) {
      issues.push(`organization ${o.id} names unknown project ${pr}`);
    }
  }
}

function checkRepos(projects: Truth["projects"], issues: string[]) {
  const owner = new Map<string, string>();
  for (const p of projects) {
    for (const r of p.repos) {
      const other = owner.get(r);
      if (typeof other === "string" && other !== "" && other !== p.id) {
        issues.push(`repo ${r} belongs to both ${other} and ${p.id}`);
      }
      owner.set(r, p.id);
    }
  }
}

function checkGoals(
  goals: string | undefined,
  projects: Set<string>,
  issues: string[]
) {
  for (const id of goalProjects(goals).flat()) {
    if (!projects.has(id)) {
      issues.push(`a goal in me.md names unknown project ${id}`);
    }
  }
}

/** Empty means the directory is consistent: every reference points at something that exists. */
export function integrity(truth: Truth): string[] {
  const { areas, people, chats, me, projects } = truth;
  const issues: string[] = [];
  const personIds = checkParties(truth, issues);
  const projectIds = new Set(projects.map((p) => p.id));
  checkOrganizations(truth, projectIds, issues);
  const chatIds = new Set<string>();
  for (const c of chats) {
    if (chatIds.has(c.id)) {
      issues.push(`chat ${c.id} is listed twice`);
    }
    chatIds.add(c.id);
  }
  // A chat's id may itself be a WhatsApp id: never the `whatsapp` of another chat (one chat, two entries).
  for (const c of chats.filter((x) =>
    chats.some((o) => o !== x && o.id === x.whatsapp)
  )) {
    issues.push(`chat ${c.id}'s whatsapp is another chat's id`);
  }
  const areaIds = new Set<string>();
  for (const a of areas) {
    if (areaIds.has(a.id)) {
      issues.push(`area ${a.id} is listed twice`);
    }
    areaIds.add(a.id);
  }
  checkRepos(projects, issues);
  for (const p of projects) {
    if (!areaIds.has(p.area)) {
      issues.push(`project ${p.id} names unknown area ${p.area}`);
    }
    for (const m of p.people.filter((id) => !personIds.has(id))) {
      issues.push(`project ${p.id} names unknown person ${m}`);
    }
    for (const c of p.chats.filter((id) => !chatIds.has(id))) {
      issues.push(`project ${p.id} names unknown chat ${c}`);
    }
  }
  for (const p of people) {
    for (const pr of p.projects.filter((id) => !projectIds.has(id))) {
      issues.push(`person ${p.id} names unknown project ${pr}`);
    }
  }
  checkGoals(me.goals, projectIds, issues);
  return issues;
}

/** A directory entry as written in its file, before the schema's defaults: what the directory's writer and its change reader compare. */
export interface Entry {
  aliases?: string[];
  domains?: string[];
  handles?: Record<string, unknown>;
  id: string;
  name?: string;
  people?: { id: string }[];
  projects?: string[];
}

const EntrySchema = z
  .object({
    aliases: z.array(z.string()).optional(),
    domains: z.array(z.string()).optional(),
    handles: z.record(z.string(), z.unknown()).optional(),
    id: z.string(),
    name: z.string().optional(),
    people: z.array(z.object({ id: z.string() }).loose()).optional(),
    projects: z.array(z.string()).optional(),
  })
  .loose();

/** A directory file's entries as written (no defaults); none when the text holds none. */
export const entriesOf = (text: string, key: string): Entry[] => {
  if (text === "") {
    return [];
  }
  const parsed = z.record(z.string(), z.unknown()).safeParse(parse(text));
  const raw = parsed.success ? parsed.data[key] : undefined;
  return z.array(EntrySchema).safeParse(raw).data ?? [];
};

/**
 * What of his directory was added or changed since `since`: each person's and organization's id, and each
 * organization's link to a person as `<organization>|<person>`, compared with the data repo's last commit before
 * `since` (every one when there is none). One `git log -1` and two `git show`s of one commit: the directory's size, never its history.
 */
export function readDirectoryChangesSince(
  since: string,
  data = OWNER_DATA_DIR
) {
  // The last commit before `since`, any file: none on a repo with no commit before it (every entry is then new).
  const before = gitOut(data, [
    "log",
    "-1",
    "--format=%H",
    `--before=${since}`,
  ]);
  /** A file at that commit; empty when the commit did not hold it. Any other failure throws. */
  const was = (file: string) =>
    before &&
    git(data, ["cat-file", "-e", `${before}:truth/${file}`]).exitCode === 0
      ? gitOut(data, ["show", `${before}:truth/${file}`])
      : "";
  const keyed = (entries: Entry[]) =>
    new Map(
      entries.flatMap((e) => [
        [e.id, JSON.stringify(e)] as const,
        ...(e.people ?? []).map(
          (l) => [`${e.id}|${l.id}`, JSON.stringify(l)] as const
        ),
      ])
    );
  const changed = new Set<string>();
  for (const [file, key] of [
    ["people.yaml", "people"],
    ["organizations.yaml", "organizations"],
  ] as const) {
    const path = join(data, "truth", file);
    const now = keyed(
      entriesOf(existsSync(path) ? readFileSync(path, "utf-8") : "", key)
    );
    const then = keyed(entriesOf(was(file), key));
    for (const [k, v] of now) {
      if (then.get(k) !== v) {
        changed.add(k);
      }
    }
  }
  return changed;
}
