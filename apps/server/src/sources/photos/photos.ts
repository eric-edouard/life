import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import { HOUR, iso } from "../../core/clock";
import { isFileAbsent, unreadable } from "../../core/file-access";
import { HOME } from "../../core/platform";
import { settings } from "../../core/settings";
import type { StoreShape } from "../../core/sqlite";
import { openNativeStore } from "../../core/sqlite";
import type { Photo, SourceEvent } from "../../records/source";
import { readContactRecords } from "../contacts/contacts";
import type { Plist } from "../formats/bplist";
import { readKeyedArchive } from "../formats/bplist";
import { addressBeyond, ocrText } from "../shared/activity-text";
import type {
  Descriptor,
  Holding,
  Newest,
  SatellitePhotoItem,
} from "../shared/contract";
import type { Contact } from "../shared/normalize";
import { fromAppleS, toAppleS } from "../shared/normalize";
import type {
  Description,
  PhotoIdentity,
  PhotoIdentityFields,
} from "./photos-descriptions";
import {
  DESCRIPTIONS,
  PHOTO_DESCRIPTION_PROMPT,
  photoIdentityOf,
  readDescriptionDetails,
  readDescriptions,
  readHandled,
  readIdentityMatches,
  readUuidsMissingIdentity,
  updateDescriptionIdentities,
  writeDescriptions,
} from "./photos-descriptions";
import {
  hasSatellitePhotosStore,
  readSatellitePhotoEvents,
  readSatellitePhotoHolding,
  readSatellitePhotoNewest,
  readSatellitePhotoOffsets,
} from "./photos-satellite";

// His photos and videos from the Mac's Photos library, opened read-only. Never written, never copied: Photos keeps its own
// history (Recently Deleted, iCloud), and no image, face or face print is read, only what Apple's analysis and he wrote
// about each photo (a paid card's slip, `readSlips`, gives an image's path only: it leaves as a card's draft file on his Send). Photos' own store and its search index (`leo.sqlite`, where the scene labels and the text found in
// a photo are kept as numbered words) are macOS-versioned: a column Apple drops fails the read by its name.

export const LIBRARY = join(
  HOME,
  "Pictures",
  "Photos Library.photoslibrary",
  "database"
);
const STORE = "Photos.sqlite";
export const PHOTOS_DB = join(LIBRARY, STORE);
const SEARCH_INDEX = join("search", "leo.sqlite");

/** The search index's categories: a scene label (Beach), a word found in the photo. */
const SCENE = 4000;
const OCR = 4120;
/** A coordinate Photos has none for. */
const NO_COORDINATE = -180;
/** `ZISMECONFIDENCE`, from which a person Photos knows is the owner. */
const OWNER_CONFIDENCE = 0.5;
/** `ZKIND` of a video. */
const VIDEO = 1;

/** The files of a photo's 1024 px preview and, when Photos has none, of its small one: the one line to change what stands in. */
const PREVIEWS = ["_1_105_c", "_1_100_o"];

/**
 * Not trashed, hidden or a screenshot, the frame of a burst he picked, and dated: Photos dates what it cannot place at
 * 1 Jan 1970, before its own epoch (2001).
 */
const SHOWN =
  "a.ZTRASHEDSTATE = 0 and a.ZHIDDEN = 0 and a.ZISDETECTEDSCREENSHOT = 0 and a.ZVISIBILITYSTATE = 0 and a.ZDATECREATED > 0";
const WINDOW = "a.ZDATECREATED >= ? and (? is null or a.ZDATECREATED < ?)";

interface Row extends PhotoIdentityFields {
  address: Uint8Array | null;
  caption: string | null;
  favorite: number;
  kind: number;
  lat: number;
  lon: number;
  offset: number | null;
  pk: number;
  place: string | null;
  uuid: string;
  zone: string | null;
}

interface PersonRow {
  confidence: number;
  id: number;
  merged: number | null;
  name: string | null;
  uri: string | null;
}

/** Photos' lexeme blobs are lists of little-endian int32 ids into the index's lexicon. */
function lexemesOf(blob: Uint8Array) {
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  return Array.from({ length: blob.byteLength / 4 }, (_, i) =>
    view.getInt32(i * 4, true)
  );
}

/** The street-level address of a reverse-geocoded location (an NSKeyedArchiver archive of a postal address). */
function addressOf(blob: Uint8Array | null) {
  if (!blob) {
    return "";
  }
  try {
    const { deref, root } = readKeyedArchive(blob);
    const top = root as { postalAddress?: Plist } | null | undefined;
    const postal = deref(top?.postalAddress) as
      | Record<string, Plist>
      | undefined;
    return (["_street", "_subLocality", "_city", "_country"] as const)
      .map((k) => deref(postal?.[k]))
      .filter((v): v is string => typeof v === "string" && v !== "$null")
      .map((v) => v.replaceAll("\n", ", "))
      .join(", ");
  } catch {
    return "";
  }
}

export const PHOTOS_ANALYSIS_SHAPE: StoreShape = {
  items: ["identifier", "lexeme_ids"],
  lexicon: ["lexeme_id", "category", "content"],
};
export const PHOTOS_ASSET_SHAPE: StoreShape = {
  ZADDITIONALASSETATTRIBUTES: [
    "ZASSET",
    "ZORIGINALFILENAME",
    "ZORIGINALFILESIZE",
  ],
  ZASSET: [
    "Z_PK",
    "ZUUID",
    "ZCLOUDASSETGUID",
    "ZDATECREATED",
    "ZWIDTH",
    "ZHEIGHT",
    "ZKIND",
    "ZTRASHEDSTATE",
    "ZHIDDEN",
  ],
};
export const PHOTOS_OFFSETS_SHAPE: StoreShape = {
  ZADDITIONALASSETATTRIBUTES: ["ZASSET", "ZTIMEZONEOFFSET", "ZIMPORTEDBY"],
  ZASSET: ["Z_PK", "ZDATECREATED", "ZLATITUDE", "ZTRASHEDSTATE", "ZHIDDEN"],
};
export const PHOTOS_READ_SHAPE: StoreShape = {
  ZADDITIONALASSETATTRIBUTES: [
    "Z_PK",
    "ZASSET",
    "ZTIMEZONENAME",
    "ZTIMEZONEOFFSET",
    "ZREVERSELOCATIONDATA",
    "ZTITLE",
    "ZORIGINALFILENAME",
    "ZORIGINALFILESIZE",
  ],
  ZASSET: [
    "Z_PK",
    "ZUUID",
    "ZCLOUDASSETGUID",
    "ZDATECREATED",
    "ZWIDTH",
    "ZHEIGHT",
    "ZKIND",
    "ZFAVORITE",
    "ZLATITUDE",
    "ZLONGITUDE",
    "ZMOMENT",
    "ZTRASHEDSTATE",
    "ZHIDDEN",
  ],
  ZASSETDESCRIPTION: ["ZASSETATTRIBUTES", "ZLONGDESCRIPTION"],
  ZDETECTEDFACE: ["ZASSETFORFACE", "ZPERSONFORFACE"],
  ZMOMENT: ["Z_PK", "ZTITLE"],
  ZPERSON: [
    "Z_PK",
    "ZMERGETARGETPERSON",
    "ZFULLNAME",
    "ZDISPLAYNAME",
    "ZPERSONURI",
    "ZISMECONFIDENCE",
  ],
};
export const PHOTOS_SLIPS_SHAPE: StoreShape = {
  ZADDITIONALASSETATTRIBUTES: [
    "ZASSET",
    "ZIMPORTEDBYBUNDLEIDENTIFIER",
    "ZIMPORTEDBYDISPLAYNAME",
  ],
  ZASSET: [
    "Z_PK",
    "ZUUID",
    "ZDIRECTORY",
    "ZFILENAME",
    "ZDATECREATED",
    "ZTRASHEDSTATE",
    "ZHIDDEN",
    "ZKIND",
  ],
};

/**
 * What Apple's search index holds about photos by uuid: each one's scene labels and the words found in it.
 * (The lexicon is read for the ids the photos carry only.)
 */
function analysisOf(library: string, uuids: string[]) {
  const index = join(library, SEARCH_INDEX);
  // A fresh library has no index yet: its photos have no scenes or words, and are still read.
  if (!existsSync(index)) {
    return new Map<string, Analysis>();
  }
  const db = openNativeStore(index, "photos-analysis", PHOTOS_ANALYSIS_SHAPE);
  try {
    const items = db
      .query<{ ids: Uint8Array; uuid: string }, [string]>(
        "select identifier as uuid, lexeme_ids as ids from items where identifier in (select value from json_each(?))"
      )
      .all(JSON.stringify(uuids))
      .map((i) => ({ ids: lexemesOf(i.ids), uuid: i.uuid }));
    const words = new Map(
      db
        .query<{ category: number; content: string; id: number }, [string]>(
          `select lexeme_id as id, category, content from lexicon where category in (${SCENE}, ${OCR}) and lexeme_id in (select value from json_each(?))`
        )
        .all(JSON.stringify(items.flatMap((i) => i.ids)))
        .map((w) => [w.id, w])
    );
    return new Map(
      items.map(({ ids, uuid }) => {
        const found = ids.flatMap((id) => words.get(id) ?? []);
        const of = (category: number) =>
          found.filter((w) => w.category === category).map((w) => w.content);
        return [uuid, { ocr: of(OCR), scenes: [...new Set(of(SCENE))] }];
      })
    );
  } finally {
    db.close();
  }
}

/**
 * Each person Photos names, as the faces point at them: a person merged into another is the other, the owner is left out,
 * and when Photos links a Contacts card (`ZPERSONURI`) the card's first phone or email.
 */
function namedPersons(rows: PersonRow[], contacts: Contact[]) {
  const byId = new Map(rows.map((p) => [p.id, p]));
  const handles = new Map(contacts.map((c) => [c.id, c.handles[0]]));
  const named = new Map<number, Person>();
  for (const { id } of rows) {
    let p = byId.get(id);
    // A merge never loops; the bound is only so that a store that does cannot hang a read.
    for (const _ of byId.keys()) {
      if (!p?.merged) {
        break;
      }
      p = byId.get(p.merged);
    }
    const handle = p?.uri ? handles.get(p.uri) : undefined;
    if (p?.name && p.confidence < OWNER_CONFIDENCE) {
      named.set(id, {
        id: p.id,
        who: { name: p.name, ...(handle ? { handle } : {}) },
      });
    }
  }
  return named;
}

type Named = Photo["pictured"][number];
/** A named person: the one it is after merges (`id`), and as shown. */
interface Person {
  id: number;
  who: Named;
}

interface Analysis {
  ocr: string[];
  scenes: string[];
}

/** A photo as an event: its facts as `Photo` (`records/source.ts`), and its own line for whoever reads it alone. */
function eventOf(
  r: Row,
  analysis: Analysis | undefined,
  faces: { person: number }[],
  persons: Map<number, Person>,
  description: string | undefined
): SourceEvent {
  const { ocr = [], scenes = [] } = analysis ?? {};
  const pictured = [
    ...new Map(
      faces.flatMap((f) => {
        const p = persons.get(f.person);
        return p ? [[p.id, p.who] as const] : [];
      })
    ).values(),
  ];
  const address = addressOf(r.address);
  const photo: Photo = {
    ...(address ? { address } : {}),
    ...(r.caption ? { caption: r.caption } : {}),
    ...(description ? { description } : {}),
    ...(r.favorite ? { favorite: true } : {}),
    ...(ocr.length > 0 ? { ocr } : {}),
    ...(r.offset === null ? {} : { offset: r.offset }),
    pictured,
    ...(r.place ? { place: r.place } : {}),
    ...(r.lat !== NO_COORDINATE && r.lon !== NO_COORDINATE
      ? { point: { lat: r.lat, lon: r.lon } }
      : {}),
    scenes,
    ...(r.kind === VIDEO ? { video: true } : {}),
    ...(r.zone ? { zone: r.zone } : {}),
  };
  return {
    at: fromAppleS(r.date).toISOString(),
    chat: "photos",
    chatName: "Photos",
    fromMe: true,
    id: `photos:${r.uuid}`,
    photo,
    sender: "me",
    source: "photos",
    text: [
      photo.video ? "video" : "photo",
      photo.place,
      addressBeyond(photo),
      scenes.join(", "),
      pictured.length > 0 && `with ${pictured.map((p) => p.name).join(", ")}`,
      photo.caption && `"${photo.caption}"`,
      photo.ocr && `text: ${ocrText(photo.ocr)}`,
      photo.description && `described: ${photo.description}`,
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

/**
 * The photos and videos taken from `since` on (before `before`), oldest first, one event each: its place (the moment's
 * title), address, coordinates, scenes, the words found in it, who Apple's People names in it, his caption, Life's
 * description of it (`descriptions`) and the zone it was taken in. Not trashed, hidden or burst frames he left out, nor screenshots.
 */
export function readPhotos(
  since: Date,
  before?: Date,
  {
    library = LIBRARY,
    contacts = readContactRecords(),
    descriptions = DESCRIPTIONS,
    prompt = PHOTO_DESCRIPTION_PROMPT,
  }: {
    contacts?: Contact[];
    descriptions?: string;
    library?: string;
    prompt?: string;
  } = {}
): SourceEvent[] {
  const from = toAppleS(since.getTime());
  const to = before ? toAppleS(before.getTime()) : null;
  const db = openNativeStore(join(library, STORE), "photos", PHOTOS_READ_SHAPE);
  try {
    const rows = db
      .query<Row, [number, number | null, number | null]>(
        `select a.Z_PK as pk, a.ZUUID as uuid, a.ZCLOUDASSETGUID as cloudGuid, a.ZDATECREATED as date,
                a.ZWIDTH as width, a.ZHEIGHT as height, a.ZKIND as kind, a.ZFAVORITE as favorite,
                a.ZLATITUDE as lat, a.ZLONGITUDE as lon, m.ZTITLE as place,
                x.ZTIMEZONENAME as zone, x.ZTIMEZONEOFFSET as offset, x.ZREVERSELOCATIONDATA as address,
                x.ZORIGINALFILENAME as originalFilename, x.ZORIGINALFILESIZE as originalFileSize,
                coalesce(d.ZLONGDESCRIPTION, x.ZTITLE) as caption
           from ZASSET a
           left join ZADDITIONALASSETATTRIBUTES x on x.ZASSET = a.Z_PK
           left join ZASSETDESCRIPTION d on d.ZASSETATTRIBUTES = x.Z_PK
           left join ZMOMENT m on m.Z_PK = a.ZMOMENT
          where ${WINDOW} and ${SHOWN}
          order by a.ZDATECREATED`
      )
      .all(from, to, to);
    const faces = Map.groupBy(
      db
        .query<
          { asset: number; person: number },
          [number, number | null, number | null]
        >(
          `select f.ZASSETFORFACE as asset, f.ZPERSONFORFACE as person
             from ZDETECTEDFACE f join ZASSET a on a.Z_PK = f.ZASSETFORFACE
            where f.ZPERSONFORFACE is not null and ${WINDOW} and ${SHOWN}`
        )
        .all(from, to, to),
      (f) => f.asset
    );
    const persons = namedPersons(
      db
        .query<PersonRow, []>(
          `select Z_PK as id, ZMERGETARGETPERSON as merged, coalesce(nullif(ZFULLNAME, ''), nullif(ZDISPLAYNAME, '')) as name,
                  ZPERSONURI as uri, ZISMECONFIDENCE as confidence from ZPERSON`
        )
        .all(),
      contacts
    );
    const analysis = analysisOf(
      library,
      rows.map((r) => r.uuid)
    );
    const identities = new Map(rows.map((r) => [r.uuid, photoIdentityOf(r)]));
    const described = readDescriptions(
      rows.map((r) => r.uuid),
      descriptions,
      identities,
      prompt
    );
    return rows.map((r) =>
      eventOf(
        r,
        analysis.get(r.uuid),
        faces.get(r.pk) ?? [],
        persons,
        described.get(r.uuid)
      )
    );
  } finally {
    db.close();
  }
}

/** `ZIMPORTEDBY` of a photo his own devices took (1, 2): a Mac's import (5) dates its photos by the Mac's clock, not where he stood. */
const OWN_CAMERA = "(1, 2)";

/**
 * Where his photos place him: the taken-at instant and Photos' offset from UTC in minutes, for the photos his own devices
 * took or that carry coordinates, from `since` on (before `before`). A shown photo without that is no evidence of a place.
 */
export function readPhotoOffsets(since: Date, before: Date, library = LIBRARY) {
  const db = openNativeStore(
    join(library, STORE),
    "photos",
    PHOTOS_OFFSETS_SHAPE
  );
  try {
    return db
      .query<{ date: number; offset: number }, [number, number, number]>(
        `select a.ZDATECREATED as date, x.ZTIMEZONEOFFSET as offset
           from ZASSET a join ZADDITIONALASSETATTRIBUTES x on x.ZASSET = a.Z_PK
          where ${WINDOW} and ${SHOWN} and x.ZTIMEZONEOFFSET is not null
            and (x.ZIMPORTEDBY in ${OWN_CAMERA} or a.ZLATITUDE != ${NO_COORDINATE})
          order by a.ZDATECREATED`
      )
      .all(
        toAppleS(since.getTime()),
        toAppleS(before.getTime()),
        toAppleS(before.getTime())
      )
      .map((r) => ({
        at: iso(fromAppleS(r.date).getTime()),
        offset: Math.round(r.offset / 60),
      }));
  } finally {
    db.close();
  }
}

const photoInstantOf = (at: number | null | undefined): string | null =>
  typeof at === "number" ? iso(fromAppleS(at).getTime()) : null;

/** What the library holds: how many photos it shows and the first, in one read; videos are not counted. */
export function readPhotoHolding(library = LIBRARY): Holding {
  const db = openNativeStore(join(library, STORE), "photos", PHOTOS_READ_SHAPE);
  try {
    const r = db
      .query<{ first: number | null; photos: number }, []>(
        `select min(a.ZDATECREATED) as first,
          count(case when a.ZKIND != ${VIDEO} then 1 end) as photos from ZASSET a where ${SHOWN}`
      )
      .get();
    return {
      count: r?.photos ?? 0,
      earliest: photoInstantOf(r?.first),
      noun: "photos",
    };
  } finally {
    db.close();
  }
}

/** A photo (not a video) still to describe, with the image files Photos holds of it on this Mac. */
export interface Waiting extends PhotoIdentity {
  original?: string;
  preview?: string;
  uuid: string;
}

/**
 * Backfills missing `cloud_guid` and `fingerprint` values on existing described rows whose `uuid` matches the local
 * `Photos.sqlite`. Safe to call on normal scans and from `prepareMove` before snapshotting.
 */
export function backfillPhotoFingerprints(
  library = LIBRARY,
  descriptions = DESCRIPTIONS
): number {
  const missing = readUuidsMissingIdentity(descriptions);
  if (missing.length === 0) {
    return 0;
  }
  const db = openNativeStore(
    join(library, STORE),
    "photos",
    PHOTOS_ASSET_SHAPE
  );
  try {
    const rows = db
      .query<PhotoIdentityFields & { uuid: string }, [string]>(
        `select a.ZUUID as uuid, a.ZCLOUDASSETGUID as cloudGuid, a.ZDATECREATED as date,
                a.ZWIDTH as width, a.ZHEIGHT as height,
                x.ZORIGINALFILENAME as originalFilename, x.ZORIGINALFILESIZE as originalFileSize
           from ZASSET a
           left join ZADDITIONALASSETATTRIBUTES x on x.ZASSET = a.Z_PK
          where a.ZUUID in (select value from json_each(?))`
      )
      .all(JSON.stringify(missing));
    return updateDescriptionIdentities(
      rows.map((r) => ({ ...photoIdentityOf(r), uuid: r.uuid })),
      descriptions
    );
  } finally {
    db.close();
  }
}

/**
 * The photos taken from `since` on still to describe (`readHandled` says which are not), newest first, at most `limit`. Photos keeps a
 * preview of most (even of an original that lives in iCloud), else the original may be here; Photos' folders are
 * macOS-versioned like its store, and `photos.test.ts` pins them.
 * Backfills missing cross-library identities for existing descriptions on the source Mac, and reuses existing
 * descriptions matched by `cloudGuid` or `fingerprint` for `prompt` when a destination library assigns new local UUIDs.
 */
export function waitingPhotos(
  limit: number,
  since: Date,
  library = LIBRARY,
  descriptions = DESCRIPTIONS,
  prompt = PHOTO_DESCRIPTION_PROMPT
): Waiting[] {
  backfillPhotoFingerprints(library, descriptions);
  const handled = readHandled(descriptions);
  const matches = readIdentityMatches(descriptions, prompt);
  const root = dirname(library);
  const reused: Description[] = [];
  const waiting: Waiting[] = [];
  const max = Math.max(0, limit);
  const db = openNativeStore(
    join(library, STORE),
    "photos",
    PHOTOS_ASSET_SHAPE
  );
  try {
    const rows = db
      .query<
        PhotoIdentityFields & {
          directory: string | null;
          file: string | null;
          uuid: string;
        },
        [number]
      >(
        `select a.ZUUID as uuid, a.ZDIRECTORY as directory, a.ZFILENAME as file,
                a.ZCLOUDASSETGUID as cloudGuid, a.ZDATECREATED as date,
                a.ZWIDTH as width, a.ZHEIGHT as height,
                x.ZORIGINALFILENAME as originalFilename, x.ZORIGINALFILESIZE as originalFileSize
           from ZASSET a
           left join ZADDITIONALASSETATTRIBUTES x on x.ZASSET = a.Z_PK
          where ${SHOWN} and a.ZKIND != ${VIDEO} and a.ZDATECREATED >= ?
          order by a.ZDATECREATED desc`
      )
      .iterate(toAppleS(since.getTime()));
    for (const r of rows) {
      if (handled.has(r.uuid)) {
        continue;
      }
      const identity = photoIdentityOf(r);
      const match =
        (identity.cloudGuid !== undefined
          ? matches.byCloudGuid.get(identity.cloudGuid)
          : undefined) ??
        (identity.fingerprint !== undefined
          ? matches.byFingerprint.get(identity.fingerprint)
          : undefined);
      if (match) {
        const cloudGuid = identity.cloudGuid ?? match.cloudGuid;
        const fingerprint = identity.fingerprint ?? match.fingerprint;
        reused.push({
          ...(cloudGuid !== undefined ? { cloudGuid } : {}),
          ...(fingerprint !== undefined ? { fingerprint } : {}),
          model: match.model,
          outcome: "described",
          prompt: match.prompt,
          text: match.text,
          uuid: r.uuid,
        });
        continue;
      }
      if (waiting.length < max) {
        waiting.push({
          ...imageFilesOf(root, r),
          ...identity,
          uuid: r.uuid,
        });
      }
      if (
        waiting.length >= max &&
        matches.byCloudGuid.size === 0 &&
        matches.byFingerprint.size === 0
      ) {
        break;
      }
    }
  } finally {
    db.close();
  }
  if (reused.length > 0) {
    writeDescriptions(reused, descriptions);
  }
  return waiting;
}

/** The image files Photos holds of an asset under the library's `root`: its original when it is on this Mac, its preview when Photos made one. */
function imageFilesOf(
  root: string,
  {
    directory,
    file,
    uuid,
  }: { directory: string | null; file: string | null; uuid: string }
): Omit<Waiting, "uuid"> {
  const preview = PREVIEWS.map((suffix) =>
    join(
      root,
      "resources",
      "derivatives",
      uuid.slice(0, 1).toUpperCase(),
      `${uuid}${suffix}.jpeg`
    )
  ).find((p) => existsSync(p));
  const original =
    directory && file ? join(root, "originals", directory, file) : undefined;
  return {
    ...(original && existsSync(original) ? { original } : {}),
    ...(preview ? { preview } : {}),
  };
}

/** A payment's slip as Photos holds it: its file, when it was saved, the app that saved it, and whether its words show the amount (`unread`: Photos has not read them yet). */
export interface Slip {
  amount: "seen" | "unread";
  at: string;
  path: string;
  savedBy?: string;
}

/** A word Photos found that reads as `amount`, its currency on either side: `4,500.00`, `4500thb`, `฿4,500`, `€450`, `4,500.00บาท` (never `14500`). */
const isAmountWord = (word: string, amount: number) => {
  const bare = word.toLowerCase().replace(CURRENCY, "");
  return NUMBER.test(bare) && Number(bare) === amount;
};
const CURRENCY = /^\D+|\D+$|,/g;
const NUMBER = /^\d+(\.\d{1,2})?$/;

/**
 * The images that may be the slip of a payment of `amount` made from `from` to `until`, newest first: a screenshot, or an
 * image an app other than Apple's saved (a bank app saves its slip itself), not trashed or hidden. One whose words
 * Photos read without the amount is not one. Its file is the original, else Photos' preview; one with neither is left out.
 * Only its path is read here, never the image: it leaves the Mac only as a card's draft file, on his Send.
 */
export function readSlips(
  q: { amount: number; from: Date; until: Date },
  library = LIBRARY
): Slip[] {
  const root = dirname(library);
  const db = openNativeStore(
    join(library, STORE),
    "photos-slips",
    PHOTOS_SLIPS_SHAPE
  );
  const rows = (() => {
    try {
      return db
        .query<
          {
            date: number;
            directory: string | null;
            file: string | null;
            savedBy: string | null;
            uuid: string;
          },
          [number, number]
        >(
          `select a.ZUUID as uuid, a.ZDIRECTORY as directory, a.ZFILENAME as file, a.ZDATECREATED as date,
                  case when x.ZIMPORTEDBYBUNDLEIDENTIFIER like 'com.apple.%' then null else x.ZIMPORTEDBYDISPLAYNAME end as savedBy
             from ZASSET a left join ZADDITIONALASSETATTRIBUTES x on x.ZASSET = a.Z_PK
            where a.ZTRASHEDSTATE = 0 and a.ZHIDDEN = 0 and a.ZKIND != ${VIDEO}
              and a.ZDATECREATED >= ? and a.ZDATECREATED < ?
              and (a.ZISDETECTEDSCREENSHOT = 1 or x.ZIMPORTEDBYBUNDLEIDENTIFIER not like 'com.apple.%')
            order by a.ZDATECREATED desc`
        )
        .all(toAppleS(q.from.getTime()), toAppleS(q.until.getTime()));
    } finally {
      db.close();
    }
  })();
  const read = analysisOf(
    library,
    rows.map((r) => r.uuid)
  );
  return rows.flatMap((r) => {
    const words = read.get(r.uuid)?.ocr;
    const files = imageFilesOf(root, r);
    const path = files.original ?? files.preview;
    const seen = words?.some((w) => isAmountWord(w, q.amount));
    // Words read without the amount rule it out; none read yet (or none at all) leave it unread.
    if (!path || (words?.length && !seen)) {
      return [];
    }
    return [
      {
        amount: seen ? "seen" : "unread",
        at: fromAppleS(r.date).toISOString(),
        path,
        ...(r.savedBy ? { savedBy: r.savedBy } : {}),
      },
    ];
  });
}

/** When the newest photo in Photos was taken. */
export function newestPhoto(library = LIBRARY): Newest {
  const db = openNativeStore(join(library, STORE), "photos", PHOTOS_READ_SHAPE);
  try {
    const row = db
      .query<{ at: number | null }, []>(
        `select a.ZDATECREATED as at from ZASSET a where ${SHOWN} and a.ZDATECREATED is not null order by a.ZDATECREATED desc limit 1`
      )
      .get();
    return { at: photoInstantOf(row?.at) };
  } finally {
    db.close();
  }
}

const isSatellitePhotos = () => settings().photos?.source === "satellite";

/**
 * Reads local `Photos.sqlite` + `descriptions` into strict `SatellitePhotoItem[]` payloads for a paired MacBook
 * satellite to push to its primary Life host (zero raw images).
 */
export function readLocalSatellitePhotoItems(
  since: Date,
  {
    contacts = [],
    descriptions = DESCRIPTIONS,
    library = LIBRARY,
    prompt = PHOTO_DESCRIPTION_PROMPT,
  }: {
    contacts?: Contact[];
    descriptions?: string;
    library?: string;
    prompt?: string;
  } = {}
): SatellitePhotoItem[] {
  const from = toAppleS(since.getTime());
  const db = openNativeStore(join(library, STORE), "photos", PHOTOS_READ_SHAPE);
  try {
    const rows = db
      .query<Row & { importedBy: number | null }, [number]>(
        `select a.Z_PK as pk, a.ZUUID as uuid, a.ZCLOUDASSETGUID as cloudGuid, a.ZDATECREATED as date,
                a.ZWIDTH as width, a.ZHEIGHT as height, a.ZKIND as kind, a.ZFAVORITE as favorite,
                a.ZLATITUDE as lat, a.ZLONGITUDE as lon, m.ZTITLE as place,
                x.ZTIMEZONENAME as zone, x.ZTIMEZONEOFFSET as offset, x.ZREVERSELOCATIONDATA as address,
                x.ZORIGINALFILENAME as originalFilename, x.ZORIGINALFILESIZE as originalFileSize,
                x.ZIMPORTEDBY as importedBy,
                coalesce(d.ZLONGDESCRIPTION, x.ZTITLE) as caption
           from ZASSET a
           left join ZADDITIONALASSETATTRIBUTES x on x.ZASSET = a.Z_PK
           left join ZASSETDESCRIPTION d on d.ZASSETATTRIBUTES = x.Z_PK
           left join ZMOMENT m on m.Z_PK = a.ZMOMENT
          where a.ZDATECREATED >= ? and ${SHOWN}
          order by a.ZDATECREATED`
      )
      .all(from);
    const faces = Map.groupBy(
      db
        .query<{ asset: number; person: number }, [number]>(
          `select f.ZASSETFORFACE as asset, f.ZPERSONFORFACE as person
             from ZDETECTEDFACE f join ZASSET a on a.Z_PK = f.ZASSETFORFACE
            where f.ZPERSONFORFACE is not null and a.ZDATECREATED >= ? and ${SHOWN}`
        )
        .all(from),
      (f) => f.asset
    );
    const persons = namedPersons(
      db
        .query<PersonRow, []>(
          `select Z_PK as id, ZMERGETARGETPERSON as merged, coalesce(nullif(ZFULLNAME, ''), nullif(ZDISPLAYNAME, '')) as name,
                  ZPERSONURI as uri, ZISMECONFIDENCE as confidence from ZPERSON`
        )
        .all(),
      contacts
    );
    const analysis = analysisOf(
      library,
      rows.map((r) => r.uuid)
    );
    const identities = new Map(rows.map((r) => [r.uuid, photoIdentityOf(r)]));
    const described = readDescriptionDetails(
      rows.map((r) => r.uuid),
      descriptions,
      identities,
      prompt
    );
    return rows.map((r) => {
      const { ocr = [], scenes = [] } = analysis.get(r.uuid) ?? {};
      const pictured = [
        ...new Map(
          (faces.get(r.pk) ?? []).flatMap((f) => {
            const p = persons.get(f.person);
            return p ? [[p.id, p.who] as const] : [];
          })
        ).values(),
      ];
      const address = addressOf(r.address);
      const id = identities.get(r.uuid);
      const desc = described.get(r.uuid);
      const hasCoords = r.lat !== NO_COORDINATE && r.lon !== NO_COORDINATE;
      const isOwnCamera = r.importedBy === 1 || r.importedBy === 2;
      const offsetSeconds = r.offset ?? undefined;
      return {
        ...(address !== "" ? { address } : {}),
        at: fromAppleS(r.date).toISOString(),
        ...(r.caption !== null && r.caption !== ""
          ? { caption: r.caption }
          : {}),
        ...(id?.cloudGuid !== undefined ? { cloudGuid: id.cloudGuid } : {}),
        ...(desc !== undefined
          ? {
              description: {
                ...(id?.cloudGuid !== undefined
                  ? { cloudGuid: id.cloudGuid }
                  : {}),
                ...(id?.fingerprint !== undefined
                  ? { fingerprint: id.fingerprint }
                  : {}),
                model: desc.model,
                prompt: desc.prompt,
                text: desc.text,
              },
            }
          : {}),
        favorite: Boolean(r.favorite),
        ...(id?.fingerprint !== undefined
          ? { fingerprint: id.fingerprint }
          : {}),
        hasOffset: (isOwnCamera || hasCoords) && offsetSeconds !== undefined,
        isVideo: r.kind === VIDEO,
        ...(hasCoords ? { lat: r.lat, lon: r.lon } : {}),
        ocr,
        ...(offsetSeconds === undefined ? {} : { offsetSeconds }),
        pictured,
        ...(r.place !== null && r.place !== "" ? { place: r.place } : {}),
        scenes,
        uuid: r.uuid,
        ...(r.zone !== null && r.zone !== "" ? { zone: r.zone } : {}),
      };
    });
  } finally {
    db.close();
  }
}

// His photo library, read in place from Photos' own store (or satellite-photos.sqlite when `photos.source === "satellite"`).
export const photosSource: Descriptor = {
  hasPhoneHandles: true,
  holding: () =>
    isSatellitePhotos() ? readSatellitePhotoHolding() : readPhotoHolding(),
  integration: {
    privacy:
      "The photos themselves never leave this computer: a local model describes them on the Mac, and only those descriptions go to the AI you chose.",
    get requirements() {
      return isSatellitePhotos()
        ? []
        : [{ check: "full_disk_access" as const, kind: "permission" as const }];
    },
    value: {
      answer:
        "Nine photos from the coast: the beach, two dinners and the market.",
      ask: "What did I photograph last weekend?",
    },
  },
  kind: "photos",
  label: "Photos",
  onMap: {
    about: "What your photos show, described on this Mac.",
    group: 2,
    noun: "photo",
    order: 3,
  },
  settingsLabel: "Apple Photos",
  activity: { name: "your photos" },
  macOnly: true,
  missing: () =>
    isSatellitePhotos()
      ? undefined
      : unreadable(
          PHOTOS_DB,
          "Life can’t read the Photos library in Pictures.",
          "Life couldn’t find Photos Library.photoslibrary in Pictures."
        ),
  storeAbsent: () =>
    isSatellitePhotos() ? !hasSatellitePhotosStore() : isFileAbsent(PHOTOS_DB),
  name: "photos",
  newest: () =>
    isSatellitePhotos() ? readSatellitePhotoNewest() : newestPhoto(),
  photos: {
    backfillFingerprints: (...args) =>
      isSatellitePhotos() ? 0 : backfillPhotoFingerprints(...args),
    descriptionPrompt: PHOTO_DESCRIPTION_PROMPT,
    descriptionsPath: DESCRIPTIONS,
    libraryDir: LIBRARY,
    readSatelliteItems: readLocalSatellitePhotoItems,
    readSlips: (...args) => (isSatellitePhotos() ? [] : readSlips(...args)),
    waiting: (limit, since, library, descriptions) =>
      library === undefined && isSatellitePhotos()
        ? []
        : waitingPhotos(limit, since, library, descriptions),
    writeDescriptions,
  },
  read: (since, before) =>
    isSatellitePhotos()
      ? readSatellitePhotoEvents(since, before)
      : readPhotos(since, before),
  silentAfter: 7 * 24 * HOUR,
  zoneSamples: (since, before) =>
    (isSatellitePhotos()
      ? readSatellitePhotoOffsets(since, before)
      : readPhotoOffsets(since, before)
    ).map((o) => ({
      at: o.at,
      kind: "photos" as const,
      offset: o.offset,
    })),
};
