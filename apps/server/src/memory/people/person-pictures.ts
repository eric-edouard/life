import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { clock, iso } from "../../core/clock";
import { writeJson } from "../../core/files";
import { digest } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { SourceName } from "../../core/source-name";
import {
  readContactPictures,
  readContactRecords,
} from "../../sources/contacts/contacts";
import type { Picture } from "../../sources/shared/contract";
import type {
  ChatPictureIndex,
  HandlePictureIndex,
  PictureIndex,
} from "../identity/party";
import {
  PERSON_PICTURES,
  PERSON_PICTURES_INDEX,
  PICTURE_PX,
  pictureFileOf,
  readChatPictureIndex,
  readHandlePictureIndex,
  readPictureIndex,
} from "../identity/party";
import { chatRefOf, parseRef } from "../refs/refs";
import { toJpeg } from "../units/message-files";
import { enabledSources } from "../units/sources";
import type { Resolve } from "../units/units";
import { readPeople } from "./read-people";

// The person pictures (docs/glossary.md): every picture a person shows, from his Contacts (his own choice) first, then
// each source in `SOURCES`' order, each group chat's own (a chat picture) and each unplaced handle's (a handle picture), kept per Mac (`MACHINE_DIR`, never exported or backed up) for the apps, each once as
// a `PICTURE_PX` JPEG named by its id (`pictureIdOf`). Derived and rebuilt whole by the watcher each hour, never by the
// night; nothing in memory/. A picture someone changes is a new id, and the old file goes.

const CONTACTS = "contacts";
/** The index of kept pictures (`PERSON_PICTURES_INDEX`): each chat's, each unplaced handle's, each person's. */
interface PicturesKept {
  chats: ChatPictureIndex;
  handles: HandlePictureIndex;
  people: PictureIndex;
}
/** A picture's id: its original bytes' digest. */
export const pictureIdOf = (bytes: Uint8Array) =>
  digest("sha256", Buffer.from(bytes), 32);

/**
 * Each person's pictures, Contacts' first then each source's in the order given, the same picture once per person, each
 * group chat's own picture (a `Picture` with `chat`) by its chat ref, and the files they name. A card goes to its owner
 * (`decisionOwnerOf`), a source's picture to the first of its handles `resolve` places (`who.ts`); a card neither places
 * is dropped, a source's picture no handle places is each of its handles' on that source (a handle picture).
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
  const chats: ChatPictureIndex = {};
  const handles: HandlePictureIndex = {};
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
  // No one's yet: each of its handles' on that source, a handle keeping its first.
  const addForHandles = (source: string, p: Picture): void => {
    const id = pictureIdOf(p.bytes);
    for (const h of p.handles) {
      const kept = handles[source] ?? {};
      handles[source] = kept;
      kept[h] ??= id;
      if (kept[h] === id) {
        files.set(id, p.bytes);
      }
    }
  };
  for (const c of cards) {
    add(people.ownerOfCard(c.card), CONTACTS, c.bytes);
  }
  for (const s of sources) {
    for (const p of s.pictures) {
      if (p.chat) {
        const id = pictureIdOf(p.bytes);
        chats[chatRefOf(s.source, p.chat)] = id;
        files.set(id, p.bytes);
        continue;
      }
      const person = p.handles
        .map((h) => people.resolve(h, s.source))
        .find(Boolean);
      if (typeof person === "string") {
        add(person, s.source, p.bytes);
      } else {
        addForHandles(s.source, p);
      }
    }
  }
  return { chats, files, handles, index };
}

/**
 * Preserves previously saved pictures for any source whose reader threw this run: carries over each entry whose source
 * is in `failed` and whose JPEG file still exists on disk, a person's only while they are a person now (`isPersonNow`:
 * not merged or removed since), a chat's or a handle's whatever (neither names a person), so one failing reader never
 * wipes earlier avatars or group pictures.
 */
export function mergeFailedPictureSources(
  shown: PicturesKept,
  previous: PicturesKept,
  failed: ReadonlySet<string>,
  hasFile: (file: string) => boolean,
  isPersonNow: (ref: string) => boolean
): PicturesKept & { kept: Set<string> } {
  const kept = new Set<string>();
  const people: PictureIndex = {};
  for (const [ref, list] of Object.entries(shown.people)) {
    if (list.length > 0) {
      people[ref] = [...list];
      for (const p of list) {
        kept.add(pictureFileOf(p.id));
      }
    }
  }
  const chats: ChatPictureIndex = { ...shown.chats };
  for (const [ref, id] of Object.entries(previous.chats)) {
    const r = parseRef(ref);
    if (
      !(ref in chats) &&
      "source" in r &&
      failed.has(r.source) &&
      hasFile(pictureFileOf(id))
    ) {
      chats[ref] = id;
    }
  }
  // A failed source read none this pass: its handles' pictures stay as they were.
  const handles: HandlePictureIndex = { ...shown.handles };
  for (const [source, byHandle] of Object.entries(previous.handles)) {
    if (failed.has(source)) {
      handles[source] = Object.fromEntries(
        Object.entries(byHandle).filter(([, id]) => hasFile(pictureFileOf(id)))
      );
    }
  }
  for (const id of [
    ...Object.values(chats),
    ...Object.values(handles).flatMap((byHandle) => Object.values(byHandle)),
  ]) {
    kept.add(pictureFileOf(id));
  }
  if (failed.size === 0) {
    return { chats, handles, kept, people };
  }
  const carried = Object.entries(previous.people)
    .filter(([ref]) => isPersonNow(ref))
    .flatMap(([ref, list]) =>
      list
        .filter((e) => failed.has(e.source) && hasFile(pictureFileOf(e.id)))
        .map((entry) => ({ entry, ref }))
    );
  for (const { entry, ref } of carried) {
    const list = people[ref] ?? [];
    if (!list.some((p) => p.id === entry.id)) {
      people[ref] = [...list, entry];
    }
    kept.add(pictureFileOf(entry.id));
  }
  return { chats, handles, kept, people };
}

/**
 * Finds every person's pictures and keeps them: each new one made a `PICTURE_PX` JPEG (`toJpeg`; one it can't make is
 * left out of the index), the index (`{ built, chats, handles, people }`) replaced whole, then the files no one shows any more removed.
 * A card is placed as Life places it (`readPeople`'s folds: an ambiguous card stays its own). One failing reader logs
 * its error and carries over its previous index entries instead of aborting or wiping other sources.
 */
export async function writePersonPictures() {
  const previous = {
    chats: readChatPictureIndex(),
    handles: readHandlePictureIndex(),
    people: readPictureIndex(),
  };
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
  const freshChats = Object.fromEntries(
    Object.entries(found.chats).filter(([, id]) =>
      freshKept.has(pictureFileOf(id))
    )
  );
  const freshHandles = Object.fromEntries(
    Object.entries(found.handles).map(([source, byHandle]) => [
      source,
      Object.fromEntries(
        Object.entries(byHandle).filter(([, id]) =>
          freshKept.has(pictureFileOf(id))
        )
      ),
    ])
  );
  const {
    chats,
    handles,
    kept,
    people: shown,
  } = mergeFailedPictureSources(
    { chats: freshChats, handles: freshHandles, people: freshShown },
    previous,
    failed,
    (file) => existsSync(join(PERSON_PICTURES, file)),
    (ref) => people.names.has(ref) && people.canon(ref) === ref
  );
  writeJson(`${PERSON_PICTURES_INDEX}.tmp`, {
    built: iso(clock().getTime()),
    chats,
    handles,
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
