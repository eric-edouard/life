import { parse } from "yaml";
import { z } from "zod";

import { BoundedCache } from "../core/cached";
import { SourceName } from "../core/source-name";
import { Birthday, slug } from "./fields";

// Truth (truth/): owner-approved, in git, the only data that must survive a rebuild.
const OWNER_ENTRY_CACHE_MAX = 16;
const ownerEntryCache = new BoundedCache<string, Person>(OWNER_ENTRY_CACHE_MAX);

export const Handles = z
  .object({
    email: z.array(z.email()).default([]),
    /** Their GitHub login. */
    github: z
      .string()
      .regex(/^[A-Za-z\d-]{1,39}$/)
      .optional(),
    phone: z.array(z.string().regex(/^\+\d{6,15}$/)).default([]),
    telegram: z.string().optional(),
    /** Their person id on the voice server. */
    voice: z.uuid().optional(),
    // Phone numbers in E.164.
    whatsapp: z.array(z.string().regex(/^\+\d{6,15}$/)).default([]),
  })
  .strict();

/** His picture pick: whose picture shows for a person or an organization, Contacts' or a source's; `none`: no picture. Absent: the first they show. */
export const PictureFrom = z.union([
  z.literal("contacts"),
  z.literal("none"),
  SourceName,
]);

/** A language as a BCP 47 tag: `en`, `fr-CA`, `zh-Hant`. */
export const Bcp47 = z.string().regex(/^[a-z]{2,3}(?:-[A-Za-z\d]{2,8})*$/);

export const Person = z
  .object({
    aliases: z.array(z.string()).default([]),
    birthday: Birthday.optional(),
    // The owner's only (read by `readOwnerName`): what Life calls them in prompts and what it writes, when not their name's first word.
    called: z.string().trim().min(1).optional(),
    handles: Handles.default({ email: [], phone: [], whatsapp: [] }),
    id: slug,
    /** The languages they read without help, in order (BCP 47). On his own entry: what is never translated for him. */
    languages: z.array(Bcp47).min(1).max(8).optional(),
    name: z.string().min(1),
    pictureFrom: PictureFrom.optional(),
    projects: z.array(slug).default([]),
    relation: z.string().optional(),
  })
  .strict();

export type Person = z.infer<typeof Person>;

export const PeopleFile = z
  .object({ people: z.array(Person), schemaVersion: z.literal(1) })
  .strict();

/** The one strict parse of the owner's entry, shared by prompt and memory readers. */
export const parseOwnerEntry = (text: string): Person => {
  const cached = ownerEntryCache.get(text);
  if (cached !== undefined) {
    return cached;
  }
  const parsed = ownerIn(PeopleFile.parse(parse(text)).people);
  ownerEntryCache.set(text, parsed);
  return parsed;
};

/** A directory party: someone in his directory, a person or an organization, as the name and handle readers see either. */
export type DirectoryParty = Pick<
  Person,
  | "aliases"
  | "birthday"
  | "handles"
  | "id"
  | "name"
  | "pictureFrom"
  | "projects"
  | "relation"
>;

/** The owner's id in truth/people.yaml. */
export const ME = "me";

/** The owner's own entry in truth/people.yaml. */
export function ownerIn(people: Person[]): Person {
  const me = people.find((p) => p.id === ME);
  if (!me) {
    throw new Error(`truth/people.yaml has no "${ME}"`);
  }
  return me;
}

/** A name's first word ("Jean" for "Jean Dupont"). */
export const firstNameOf = (name: string) => name.trim().split(" ")[0] ?? "";

/** What Life calls the owner: their `called`, else their name's first word. Pure. */
export const ownerNameOf = (owner: Pick<Person, "called" | "name">) =>
  owner.called ?? firstNameOf(owner.name);
