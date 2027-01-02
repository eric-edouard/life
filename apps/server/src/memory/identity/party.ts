import { readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { keptReader } from "../../core/file-read-cache";
import { MACHINE_DIR } from "../../core/platform";
import type { DirectoryParty } from "../../records/people-file";

// A party (docs/glossary.md): anyone Life has a ref for, a person or an organization, as every app is shown them. Built
// here only (`partyOf`), from who they are (`readPeople`) and the pictures they show (`person-pictures.ts`).

export const PERSON_PICTURES = join(MACHINE_DIR, "person-pictures");
export const PERSON_PICTURES_INDEX = join(MACHINE_DIR, "person-pictures.json");
/** A kept picture's long side: 72 pt at 3x, the largest the apps draw. */
export const PICTURE_PX = 216;
/** A kept picture's file in `PERSON_PICTURES`, by its id and size (an older full-size file of the same id is never taken for it). */
export const pictureFileOf = (id: string) => `${id}-${PICTURE_PX}.jpg`;

/**
 * The index of kept pictures: each person's, by their ref as placed when kept (Contacts' first, then each source's), and
 * each group chat's own image (a chat picture), by its chat ref (`chat:<source>|<chat key>`), and each handle's Life
 * places nowhere (a handle picture), by its source then the handle.
 */
const PictureIndexFile = z.object({
  chats: z.record(z.string(), z.string()).optional(),
  handles: z.record(z.string(), z.record(z.string(), z.string())).optional(),
  people: z.record(
    z.string(),
    z.array(z.object({ id: z.string(), source: z.string() }))
  ),
});
export type PictureIndex = z.infer<typeof PictureIndexFile>["people"];
/** Each group chat's own picture id, by its chat ref. */
export type ChatPictureIndex = Record<string, string>;
/** Each unplaced handle's picture id (glossary "handle picture"), by its source then the handle. */
export type HandlePictureIndex = Record<string, Record<string, string>>;

const keptIndexFile = keptReader((path) => {
  try {
    return PictureIndexFile.safeParse(JSON.parse(readFileSync(path, "utf8")))
      .data;
  } catch {
    return null;
  }
});

/** The index as last kept (until the file changes, shared); none before the first keeping, or while an older index's shape stands (rebuilt within the hour). */
const readIndexFile = () => keptIndexFile(PERSON_PICTURES_INDEX);

/** The pictures each person shows, as last kept. */
export function readPictureIndex(): PictureIndex {
  return readIndexFile()?.people ?? {};
}

/** No chat picture kept: one object, so a read before the first keeping answers the same index each time. */
const NO_CHAT_PICTURES: ChatPictureIndex = {};

/** Each group chat's own picture, as last kept (glossary "chat picture"): the same object until the index file moves. */
export function readChatPictureIndex(): ChatPictureIndex {
  return readIndexFile()?.chats ?? NO_CHAT_PICTURES;
}

const NO_HANDLE_PICTURES: HandlePictureIndex = {};

/** Each unplaced handle's picture, as last kept (glossary "handle picture"): the same object until the index file moves. */
export function readHandlePictureIndex(): HandlePictureIndex {
  return readIndexFile()?.handles ?? NO_HANDLE_PICTURES;
}

/** His picks in his directory (`pictureFrom`), by ref: the one place a pick can be written. */
const picksOf = (
  directory: readonly Pick<DirectoryParty, "id" | "pictureFrom">[]
) => new Map(directory.map((p) => [`person:${p.id}`, p.pictureFrom]));

/**
 * What he can pick from for a ref as it reads today (`pictureFrom` names a source): the first picture of each source, in
 * the index's order; none for anyone outside his directory, where no pick can be written.
 */
export function pictureChoicesOf(
  directory: readonly Pick<DirectoryParty, "id" | "pictureFrom">[],
  pictures: () => PictureIndex
) {
  const picks = picksOf(directory);
  return (ref: string) => {
    if (!picks.has(ref)) {
      return [];
    }
    const shown = pictures()[ref] ?? [];
    return shown.filter(
      (p, i) => shown.findIndex((q) => q.source === p.source) === i
    );
  };
}

/** Someone Life has a ref for, as an app shows them: `line` is what they are to him (`relationOf`), `picture` the one they show (his pick, else their first). */
export const Party = z
  .object({
    kind: z.enum(["organization", "person"]),
    line: z.string().optional(),
    name: z.string(),
    picture: z.object({ id: z.string() }).strict().optional(),
    ref: z.string(),
  })
  .strict();
export type Party = z.infer<typeof Party>;

/**
 * The one way a ref becomes a party: who it is today (`refOf`), its name, whether it is an organization, its line, and
 * the picture his pick in his directory names (`pictureFrom`; `none`: no picture; a source no longer showing one: the
 * first). `pictures` gives the index; its caller reads it once (`readPeople`).
 */
export function partyOf(
  // Typed here, not as `People`'s: `readPeople` holds the party function this returns.
  people: {
    isOrganization: (ref: string) => boolean;
    nameOf: (ref: string) => string;
    refOf: (ref: string) => string;
    relationOf: (ref: string) => string | null;
  },
  directory: readonly Pick<DirectoryParty, "id" | "pictureFrom">[],
  pictures: () => PictureIndex
) {
  const picks = picksOf(directory);
  return (ref: string): Party => {
    const now = people.refOf(ref);
    const pick = picks.get(now);
    const shown = pictures()[now] ?? [];
    const picture =
      pick === "none"
        ? undefined
        : (shown.find((p) => p.source === pick) ?? shown[0]);
    const line = people.relationOf(now);
    return {
      kind: people.isOrganization(now) ? "organization" : "person",
      ...(typeof line === "string" && line !== "" ? { line } : {}),
      name: people.nameOf(now),
      ...(picture ? { picture: { id: picture.id } } : {}),
      ref: now,
    };
  };
}

export { nameKey, normalize } from "./unit-names";

export { tiesNow } from "./ties";
