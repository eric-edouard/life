import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { clock, iso } from "../core/clock";
import { readJson, writeJson } from "../core/files";
import { digest } from "../core/hash";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import type { SourceName } from "../core/names";
import { readContactPictures, readContactRecords } from "../sources/contacts";
import type { Picture } from "../sources/contract";
import { toJpeg } from "./message-files";
import {
  PERSON_PICTURES,
  PERSON_PICTURES_INDEX,
  PICTURE_PX,
  type PictureIndex,
  pictureFileOf,
} from "./party";
import { enabledSources } from "./sources";
import type { Resolve } from "./units";
import { readPeople } from "./who";

// The person pictures (docs/glossary.md): every picture a person shows, from his Contacts (his own choice) first, then
// each source in `SOURCES`' order, kept per Mac (`MACHINE_DIR`, never exported or backed up) for the apps, each once as
// a `PICTURE_PX` JPEG named by its id (`pictureIdOf`). Derived and rebuilt whole by the watcher each hour, never by the
// night; nothing in memory/. A picture someone changes is a new id, and the old file goes.

const CONTACTS = "contacts";
/** A picture's id: its original bytes' digest. */
export const pictureIdOf = (bytes: Uint8Array) =>
  digest("sha256", Buffer.from(bytes), 32);

/**
 * Each person's pictures, Contacts' first then each source's in the order given, the same picture once per person, and
 * the files they name. A card goes to its owner (`decisionOwnerOf`), a source's picture to the first of its handles `resolve`
 * places (`who.ts`); one neither places is dropped.
 */
export function personPicturesOf(
  cards: { bytes: Uint8Array; card: { handles: string[]; id: string } }[],
  sources: { pictures: Picture[]; source: SourceName }[],
  people: {
    ownerOfCard: (card: {
      handles: string[];
      id: string;
    }) => string | undefined;
    resolve: Resolve;
  }
) {
  const index: PictureIndex = {};
  const files = new Map<string, Uint8Array>();
  const add = (
    person: string | null | undefined,
    source: string,
    bytes: Uint8Array
  ) => {
    if (!person) {
      return;
    }
    const id = pictureIdOf(bytes);
    const kept = index[person] ?? [];
    index[person] = kept;
    if (!kept.some((p) => p.id === id)) {
      kept.push({ id, source });
      files.set(id, bytes);
    }
  };
  for (const c of cards) {
    add(people.ownerOfCard(c.card), CONTACTS, c.bytes);
  }
  for (const s of sources) {
    for (const p of s.pictures) {
      add(
        p.handles.map((h) => people.resolve(h, s.source)).find(Boolean),
        s.source,
        p.bytes
      );
    }
  }
  return { files, index };
}

/**
 * Preserves previously saved pictures for any source whose reader threw this run: carries over each entry whose source
 * is in `failed`, whose person `isPersonNow` (not merged or removed since) and whose JPEG file still exists on disk,
 * so one failing reader never wipes earlier avatars.
 */
export function mergeFailedPictureSources(
  shown: PictureIndex,
  previous: PictureIndex,
  failed: ReadonlySet<string>,
  hasFile: (file: string) => boolean,
  isPersonNow: (ref: string) => boolean
): { kept: Set<string>; people: PictureIndex } {
  const kept = new Set<string>();
  const people: PictureIndex = {};
  for (const [ref, list] of Object.entries(shown)) {
    if (list.length > 0) {
      people[ref] = [...list];
      for (const p of list) {
        kept.add(pictureFileOf(p.id));
      }
    }
  }
  if (failed.size === 0) {
    return { kept, people };
  }
  for (const [ref, prevList] of Object.entries(previous)) {
    if (!isPersonNow(ref)) {
      continue;
    }
    for (const entry of prevList) {
      if (!failed.has(entry.source)) {
        continue;
      }
      const file = pictureFileOf(entry.id);
      if (!hasFile(file)) {
        continue;
      }
      const list = people[ref] ?? [];
      if (!list.some((p) => p.id === entry.id)) {
        list.push(entry);
        people[ref] = list;
      }
      kept.add(file);
    }
  }
  return { kept, people };
}

/**
 * Finds every person's pictures and keeps them: each new one made a `PICTURE_PX` JPEG (`toJpeg`; one it can't make is
 * left out of the index), the index (`{ built, people }`) replaced whole, then the files no one shows any more removed.
 * A card is placed as Life places it (`readPeople`'s folds: an ambiguous card stays its own). One failing reader logs
 * its error and carries over its previous index entries instead of aborting or wiping other sources.
 */
export async function writePersonPictures() {
  const previous: PictureIndex =
    readJson<{ people?: PictureIndex }>(PERSON_PICTURES_INDEX)?.people ?? {};
  const failed = new Set<string>();
  const people = await readPeople();
  let cards: { bytes: Uint8Array; card: { handles: string[]; id: string } }[] =
    [];
  try {
    const records = new Map(readContactRecords().map((c) => [c.id, c]));
    cards = readContactPictures().map((p) => ({
      bytes: p.bytes,
      card: records.get(p.card) ?? { handles: [], id: p.card },
    }));
  } catch (e) {
    log("run.error", { ...errorOf(e), step: "person-pictures.contacts" });
    failed.add(CONTACTS);
  }
  const sources: { pictures: Picture[]; source: SourceName }[] = [];
  for (const s of enabledSources()) {
    if (!s.pictures) {
      continue;
    }
    try {
      sources.push({ pictures: s.pictures(), source: s.name });
    } catch (e) {
      log("run.error", { ...errorOf(e), step: `person-pictures.${s.name}` });
      failed.add(s.name);
    }
  }
  const found = personPicturesOf(cards, sources, people);
  mkdirSync(PERSON_PICTURES, { recursive: true });
  const freshKept = new Set<string>();
  for (const [id, bytes] of found.files) {
    const path = join(PERSON_PICTURES, pictureFileOf(id));
    // A stop midway leaves a `.src` or a `.tmp.jpg`, removed below, never a broken picture under its id.
    if (!existsSync(path)) {
      const src = `${path}.src`;
      writeFileSync(src, bytes);
      // biome-ignore lint/performance/noAwaitInLoops: one sips at a time, never thousands at once
      if (await toJpeg(src, `${path}.tmp.jpg`, PICTURE_PX)) {
        renameSync(`${path}.tmp.jpg`, path);
      }
    }
    if (existsSync(path)) {
      freshKept.add(pictureFileOf(id));
    }
  }
  const freshShown = Object.fromEntries(
    Object.entries(found.index).map(([ref, list]) => [
      ref,
      list.filter((p) => freshKept.has(pictureFileOf(p.id))),
    ])
  );
  const { kept, people: shown } = mergeFailedPictureSources(
    freshShown,
    previous,
    failed,
    (file) => existsSync(join(PERSON_PICTURES, file)),
    (ref) => people.names.has(ref) && people.canon(ref) === ref
  );
  writeJson(`${PERSON_PICTURES_INDEX}.tmp`, {
    built: iso(clock().getTime()),
    people: shown,
  });
  renameSync(`${PERSON_PICTURES_INDEX}.tmp`, PERSON_PICTURES_INDEX);
  for (const file of readdirSync(PERSON_PICTURES)) {
    if (!kept.has(file)) {
      rmSync(join(PERSON_PICTURES, file));
    }
  }
  return Object.keys(shown).length;
}
