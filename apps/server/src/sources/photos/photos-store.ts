import { existsSync } from "node:fs";
import { join } from "node:path";

import { iso } from "../../core/clock";
import { HOME } from "../../core/platform";
import type { StoreShape } from "../../core/sqlite";
import { openNativeStore } from "../../core/sqlite";
import type { Photo } from "../../records/source";
import type { Plist } from "../formats/bplist";
import { readKeyedArchive } from "../formats/bplist";
import type { Contact } from "../shared/normalize";
import { fromAppleS, toAppleS } from "../shared/normalize";
import type { PhotoIdentityFields } from "./photos-descriptions";

export const LIBRARY = join(
  HOME,
  "Pictures",
  "Photos Library.photoslibrary",
  "database"
);
export const STORE = "Photos.sqlite";
export const PHOTOS_DB = join(LIBRARY, STORE);
const SEARCH_INDEX = join("search", "leo.sqlite");

/** The search index's categories: a scene label (Beach), a word found in the photo. */
const SCENE = 4000;
const OCR = 4120;
/** A coordinate Photos has none for. */
export const NO_COORDINATE = -180;
/** `ZISMECONFIDENCE`, from which a person Photos knows is the owner. */
const OWNER_CONFIDENCE = 0.5;
/** `ZKIND` of a video. */
export const VIDEO = 1;

/** The files of a photo's 1024 px preview and, when Photos has none, of its small one: the one line to change what stands in. */
const PREVIEWS = ["_1_105_c", "_1_100_o"];

/**
 * Not trashed, hidden or a screenshot, the frame of a burst he picked, and dated: Photos dates what it cannot place at
 * 1 Jan 1970, before its own epoch (2001).
 */
export const SHOWN =
  "a.ZTRASHEDSTATE = 0 and a.ZHIDDEN = 0 and a.ZISDETECTEDSCREENSHOT = 0 and a.ZVISIBILITYSTATE = 0 and a.ZDATECREATED > 0";
export const WINDOW =
  "a.ZDATECREATED >= ? and (? is null or a.ZDATECREATED < ?)";

export interface Row extends PhotoIdentityFields {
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

export interface PersonRow {
  confidence: number;
  id: number;
  merged: number | null;
  name: string | null;
  uri: string | null;
}

type Named = Photo["pictured"][number];
/** A named person: the one it is after merges (`id`), and as shown. */
export interface Person {
  id: number;
  who: Named;
}

export interface Analysis {
  ocr: string[];
  scenes: string[];
}

/** Photos' lexeme blobs are lists of little-endian int32 ids into the index's lexicon. */
function lexemesOf(blob: Uint8Array) {
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  return Array.from({ length: blob.byteLength / 4 }, (_, i) =>
    view.getInt32(i * 4, true)
  );
}

const isPlistDict = (v: Plist | undefined): v is Record<string, Plist> =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  !(v instanceof Uint8Array);

/** The street-level address of a reverse-geocoded location (an NSKeyedArchiver archive of a postal address). */
export function addressOf(blob: Uint8Array | null) {
  if (!blob) {
    return "";
  }
  try {
    const { deref, root } = readKeyedArchive(blob);
    const postal = isPlistDict(root) ? deref(root.postalAddress) : undefined;
    if (!isPlistDict(postal)) {
      return "";
    }
    return (["_street", "_subLocality", "_city", "_country"] as const)
      .map((k) => deref(postal[k]))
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
export function analysisOf(library: string, uuids: string[]) {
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
export function namedPersons(rows: PersonRow[], contacts: Contact[]) {
  const byId = new Map(rows.map((p) => [p.id, p]));
  const handles = new Map(contacts.map((c) => [c.id, c.handles[0]]));
  const named = new Map<number, Person>();
  for (const { id } of rows) {
    let p = byId.get(id);
    // A merge never loops; the bound is only so that a store that does cannot hang a read.
    for (const _ of byId.keys()) {
      if (p === undefined || p.merged === null || p.merged === 0) {
        break;
      }
      p = byId.get(p.merged);
    }
    const handle =
      p?.uri !== null && p?.uri !== undefined && p.uri !== ""
        ? handles.get(p.uri)
        : undefined;
    if (
      p !== undefined &&
      p.name !== null &&
      p.name !== "" &&
      p.confidence < OWNER_CONFIDENCE
    ) {
      named.set(id, {
        id: p.id,
        who: {
          name: p.name,
          ...(handle !== undefined && handle !== "" ? { handle } : {}),
        },
      });
    }
  }
  return named;
}

export const photoInstantOf = (at: number | null | undefined): string | null =>
  typeof at === "number" ? iso(fromAppleS(at).getTime()) : null;

/** The image files Photos holds of an asset under the library's `root`: its original when it is on this Mac, its preview when Photos made one. */
export function imageFilesOf(
  root: string,
  {
    directory,
    file,
    uuid,
  }: { directory: string | null; file: string | null; uuid: string }
): { original?: string; preview?: string } {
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
    directory !== null && directory !== "" && file !== null && file !== ""
      ? join(root, "originals", directory, file)
      : undefined;
  return {
    ...(original !== undefined && existsSync(original) ? { original } : {}),
    ...(preview !== undefined ? { preview } : {}),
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
  const root = join(library, "..");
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
    if (
      path === undefined ||
      path === "" ||
      (words !== undefined && words.length > 0 && seen !== true)
    ) {
      return [];
    }
    return [
      {
        amount: seen === true ? "seen" : "unread",
        at: fromAppleS(r.date).toISOString(),
        path,
        ...(r.savedBy !== null && r.savedBy !== ""
          ? { savedBy: r.savedBy }
          : {}),
      },
    ];
  });
}
