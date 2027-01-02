import type { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { keptOver } from "../../core/file-read-cache";
import { isThere } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { digitsOf } from "../../core/phone-digits";
import { APP_DATA } from "../../core/platform";
import type { StoreShape } from "../../core/sqlite";
import {
  openNativeStore,
  readOnlyNativeKept,
  readStoreStamp,
} from "../../core/sqlite";
import { Birthday } from "../../records/fields";
import type { Contact } from "../shared/normalize";
import {
  fromAppleS,
  isMailAddress,
  PHONE_WRITTEN,
  stripDirectionMarks,
} from "../shared/normalize";
import { readGoogleContacts } from "./google-contacts";

// His Contacts: the Mac's AddressBook databases, opened read-only, never written. Each record is read whole: its name
// names the phone numbers and emails a source carries alone (iMessage), so a chat reads "Claire Dupont" rather than a
// number; the rest (birthday, work, addresses, family, profiles) are a person's details (`memory/people/details.ts`).

const DIR = join(APP_DATA, "AddressBook");
const FILE = "AddressBook-v22.abcddb";
/**
 * Digits a phone is known by: its national number, with or without a country code. A national number shorter than
 * this written both ways (a Thai landline) is missed, and reads as its number.
 */
const PHONE_DIGITS = 9;
/** A year Contacts stores for a birthday given without one (1604, or none). */
const YEAR_KNOWN_FROM = 1800;
/** A label Contacts names itself ("_$!<Home>!$_"); one he typed is plain. */
const BUILT_IN_LABEL = /^_\$!<(.*)>!\$_$/;
const NEWLINES = /\n/g;
/** A city field that may hold more than a city: a whole address, a street or a postcode typed there. */
const MORE_THAN_CITY = /[\n,\d]/;
/** A link to a site's front page alone ("Facebook: http://www.facebook.com/"): a profile with no one in it. */
const SITE_ONLY = /: https?:\/\/[^/]+\/?$/;

/** A handle as Contacts and a source both write it: an email lower-cased, a phone by its last digits. */
export const handleKey = (h: string) =>
  h.includes("@") ? h.trim().toLowerCase() : digitsOf(h).slice(-PHONE_DIGITS);

/**
 * The contact key of a handle known to be a phone or an email (a Contacts field, truth/'s `phone`, `whatsapp`,
 * `email`, a sender of a source whose senders are phones): an email lower-cased, a phone by its last digits; none
 * under that many digits. Never of a string of unknown kind: `writtenContactKeyOf`.
 */
export const contactKeyOf = (h: string) => {
  const key = handleKey(h);
  return key.includes("@") || key.length >= PHONE_DIGITS ? key : undefined;
};

/**
 * The contact key of a name or handle of unknown kind (his words, a model's name, a handle copied out of its source):
 * an email address, or a phone written with its `+`; any other number is read exactly as written, since a network's
 * id (Telegram's, Instagram's) is digits too. `isNumberAPhone`: the caller knows its numbers are phones (a source
 * whose senders are, `Descriptor.hasPhoneHandles`).
 */
export const writtenContactKeyOf = (s: string, isNumberAPhone = false) => {
  const h = stripDirectionMarks(s).trim();
  return isMailAddress(h) ||
    (PHONE_WRITTEN.test(h) && (isNumberAPhone || h.startsWith("+")))
    ? contactKeyOf(h)
    : undefined;
};

/** Google Contacts read through gog (`sources/contacts/google-contacts.ts`), exposed on the public `sources/contacts/contacts` service. */
export const readGoogleDirectory = (
  ...args: Parameters<typeof readGoogleContacts>
) => readGoogleContacts(...args);

interface RecordRow {
  birthday: number | null;
  company: string | null;
  department: string | null;
  first: string | null;
  id: number;
  last: string | null;
  title: string | null;
  uid: string;
  year: number | null;
}

/** "_$!<Home>!$_" (a label Contacts names) as "Home"; a label he typed as typed. */
const labelOf = (l: string | null) => {
  const cleaned = l?.replace(BUILT_IN_LABEL, "$1") ?? "";
  return cleaned === "" ? null : cleaned;
};

const joined = (parts: (string | null | undefined)[], sep = ", ") =>
  parts.filter(Boolean).join(sep) || null;

/** A birthday as Contacts stores it (seconds from 2001, at noon UTC, and the year apart) in Life's form; a year that makes the day not exist (29 Feb) is left out. */
export function birthdayOf(seconds: number | null, year: number | null) {
  if (seconds === null) {
    return null;
  }
  const day = fromAppleS(seconds).toISOString().slice(5, 10);
  const full =
    year !== null && year >= YEAR_KNOWN_FROM
      ? `${String(year).padStart(4, "0")}-${day}`
      : "";
  return Birthday.safeParse(full).success ? full : `--${day}`;
}

/** The AddressBook databases under `dir`: the Mac's own and each account's. */
function databases(dir: string) {
  const sources = join(dir, "Sources");
  return [
    join(dir, FILE),
    ...(existsSync(sources)
      ? readdirSync(sources).map((s) => join(sources, s, FILE))
      : []),
  ].filter(existsSync);
}

/** The AddressBook files a change of a card writes (each database and its write-ahead log): for a reader's change stamp. */
export const readContactStores = (dir = DIR) => {
  try {
    return databases(dir).flatMap((f) => [f, `${f}-wal`]);
  } catch {
    return [];
  }
};

/** `sql`'s rows (`owner`, `line`) as each record's lines. */
const linesBy = (db: Database, sql: string) =>
  Map.groupBy(
    db
      .query<{ line: string | null; owner: number }, []>(sql)
      .all()
      .flatMap((r) =>
        r.line !== null && r.line !== ""
          ? [{ line: r.line, owner: r.owner }]
          : []
      ),
    (r) => r.owner
  );

export const CONTACTS_RECORDS_SHAPE: StoreShape = {
  ZABCDEMAILADDRESS: ["ZOWNER", "ZADDRESS", "ZLABEL"],
  ZABCDPHONENUMBER: ["ZOWNER", "ZFULLNUMBER", "ZLABEL"],
  ZABCDPOSTALADDRESS: [
    "ZOWNER",
    "ZSTREET",
    "ZZIPCODE",
    "ZCITY",
    "ZCOUNTRYNAME",
    "ZLABEL",
  ],
  ZABCDRECORD: [
    "Z_PK",
    "ZFIRSTNAME",
    "ZLASTNAME",
    "ZORGANIZATION",
    "ZJOBTITLE",
    "ZDEPARTMENT",
    "ZBIRTHDAY",
    "ZBIRTHDAYYEAR",
    "ZUNIQUEID",
  ],
  ZABCDRELATEDNAME: ["ZOWNER", "ZNAME", "ZLABEL"],
  ZABCDSOCIALPROFILE: ["ZOWNER", "ZSERVICENAME", "ZUSERNAME", "ZURLSTRING"],
  ZABCDURLADDRESS: ["ZOWNER", "ZURL"],
};
export const CONTACTS_PICTURES_SHAPE: StoreShape = {
  ZABCDRECORD: ["ZUNIQUEID", "ZIMAGEDATA", "ZTHUMBNAILIMAGEDATA"],
};

/** The records of one database that have a phone or an email. */
function readFrom(file: string): Contact[] {
  const db = readOnlyNativeKept(file, "contacts", CONTACTS_RECORDS_SHAPE);
  if (!db) {
    return [];
  }
  // One transaction: every table read at one commit.
  return db.transaction((): Contact[] => {
    const handles = Map.groupBy(
      db
        .query<
          { label: string | null; line: string | null; owner: number },
          []
        >(
          `select ZOWNER as owner, ZFULLNUMBER as line, ZLABEL as label from ZABCDPHONENUMBER
           union all select ZOWNER, ZADDRESS, ZLABEL from ZABCDEMAILADDRESS`
        )
        .all()
        .flatMap((r) =>
          r.line !== null && r.line !== ""
            ? [{ ...r, line: stripDirectionMarks(r.line).trim() }]
            : []
        ),
      (r) => r.owner
    );
    const addresses = db
      .query<
        {
          city: string | null;
          country: string | null;
          label: string | null;
          owner: number;
          street: string | null;
          zip: string | null;
        },
        []
      >(
        "select ZOWNER as owner, ZSTREET as street, ZZIPCODE as zip, ZCITY as city, ZCOUNTRYNAME as country, ZLABEL as label from ZABCDPOSTALADDRESS"
      )
      .all();
    const placed = Map.groupBy(addresses, (a) => a.owner);
    const related = db
      .query<{ label: string | null; name: string | null; owner: number }, []>(
        "select ZOWNER as owner, ZNAME as name, ZLABEL as label from ZABCDRELATEDNAME"
      )
      .all();
    const kin = Map.groupBy(related, (r) => r.owner);
    const profiles = linesBy(
      db,
      `select ZOWNER as owner, coalesce(nullif(ZSERVICENAME, '') || ': ', '') || coalesce(ZUSERNAME, ZURLSTRING) as line
         from ZABCDSOCIALPROFILE
       union all select ZOWNER, ZURL from ZABCDURLADDRESS`
    );
    const records = db
      .query<RecordRow, []>(
        `select Z_PK as id, ZFIRSTNAME as first, ZLASTNAME as last, ZORGANIZATION as company, ZJOBTITLE as title,
                ZDEPARTMENT as department, ZBIRTHDAY as birthday, ZBIRTHDAYYEAR as year,
                ZUNIQUEID as uid from ZABCDRECORD`
      )
      .all();
    return records.flatMap((r) => {
      const own = handles.get(r.id) ?? [];
      if (own.length === 0) {
        return [];
      }
      const person = joined([r.first, r.last], " ");
      const places = (placed.get(r.id) ?? []).flatMap((a) => {
        const line = joined([
          a.street?.replace(NEWLINES, ", "),
          joined([a.zip, a.city], " "),
          a.country,
        ]);
        const label = labelOf(a.label);
        return line !== null
          ? [
              {
                city: a.city,
                line: label !== null ? `${line} (${label})` : line,
              },
            ]
          : [];
      });
      return [
        {
          addresses: places.map((p) => p.line),
          birthday: birthdayOf(r.birthday, r.year),
          cities: Object.fromEntries(
            places.flatMap(({ city, line }) => {
              const plain = city?.trim() ?? "";
              return plain === "" || MORE_THAN_CITY.test(plain)
                ? []
                : [[line, plain]];
            })
          ),
          company: person !== null ? r.company : null,
          handles: own.map((h) => h.line),
          id: r.uid,
          labels: Object.fromEntries(
            own.flatMap((h) => {
              const label = labelOf(h.label);
              return label !== null ? [[h.line, label]] : [];
            })
          ),
          name: person ?? r.company,
          profiles: (profiles.get(r.id) ?? []).flatMap((p) =>
            SITE_ONLY.test(p.line) ? [] : [p.line]
          ),
          related: (kin.get(r.id) ?? []).flatMap((k) =>
            k.name !== null && k.name !== ""
              ? [{ label: labelOf(k.label), name: k.name }]
              : []
          ),
          work:
            person !== null ? joined([r.title, r.department, r.company]) : null,
        },
      ];
    });
  })();
}

/**
 * Every record with a phone or an email, from every AddressBook database under `dir`. One that can't be read is
 * logged and skipped: Contacts only add to what a source already holds, which reads as before (a number).
 */
export function readContactRecords(dir = DIR): Contact[] {
  const failed = (e: unknown) =>
    log("source.read", { ...errorOf(e), ok: false, source: "contacts" });
  let files: string[] = [];
  try {
    files = databases(dir);
  } catch (e) {
    failed(e);
  }
  return files.flatMap((file) => {
    try {
      return readFrom(file);
    } catch (e) {
      failed(e);
      return [];
    }
  });
}

/** Core Data's mark before a stored blob: the bytes follow it, or (`EXTERNAL`) the name of the file holding them. */
const INLINE = 1;
const EXTERNAL = 2;
const TRAILING_NULS = /\0+$/;
/** A card's picture: its bytes, or the file Core Data moved them to (`.<db>_SUPPORT/_EXTERNAL_DATA/<name>`). */
function imageOf(blob: Uint8Array, file: string) {
  if (blob[0] === INLINE) {
    return blob.subarray(1);
  }
  const name = new TextDecoder()
    .decode(blob.subarray(1))
    .replace(TRAILING_NULS, "");
  const path = join(
    dirname(file),
    `.${basename(file, ".abcddb")}_SUPPORT`,
    "_EXTERNAL_DATA",
    name
  );
  return blob[0] === EXTERNAL && existsSync(path)
    ? readFileSync(path)
    : undefined;
}

/**
 * The picture on each card that has one, by card id: its full image, else its thumbnail. None without Contacts; throws
 * when they can't be read (access denied): the caller keeps what it had.
 */
export function readContactPictures(dir = DIR) {
  if (!isThere(dir)) {
    return [];
  }
  return databases(dir).flatMap((file) => {
    const db = openNativeStore(
      file,
      "contacts-pictures",
      CONTACTS_PICTURES_SHAPE
    );
    try {
      return db
        .query<
          { card: string; full: Uint8Array | null; thumb: Uint8Array | null },
          []
        >(
          `select ZUNIQUEID as card, ZIMAGEDATA as full, ZTHUMBNAILIMAGEDATA as thumb from ZABCDRECORD
           where ZUNIQUEID is not null and coalesce(ZIMAGEDATA, ZTHUMBNAILIMAGEDATA) is not null`
        )
        .all()
        .flatMap((r) => {
          const bytes =
            (r.full && imageOf(r.full, file)) ??
            (r.thumb && imageOf(r.thumb, file));
          return bytes ? [{ bytes, card: r.card }] : [];
        });
    } finally {
      db.close();
    }
  });
}

/**
 * Handle key -> the card that owns it: of the named cards holding a handle, the first by card id (a stable order,
 * whatever order the databases are read in). The one rule for whose a handle is in Contacts.
 */
export function ownersOf(contacts: Contact[]) {
  const owners = new Map<string, Contact & { name: string }>();
  for (const c of contacts.toSorted((a, b) => a.id.localeCompare(b.id))) {
    const { name } = c;
    if (name === null || name === "") {
      continue;
    }
    for (const key of c.handles.map(contactKeyOf)) {
      if (key !== undefined && key !== "" && !owners.has(key)) {
        owners.set(key, { ...c, name });
      }
    }
  }
  return owners;
}

/** Handle key -> the name his Contacts give it (`ownersOf`). */
export const namesOf = (contacts: Contact[]) =>
  new Map([...ownersOf(contacts)].map(([key, c]) => [key, c.name]));

/** Each AddressBook database's stamp (`readStoreStamp`); one that can't be read stamps as such, so access granted later reads again. */
export const contactStoresStampOf = (dir = DIR) => {
  const stampOf = (file: string) => {
    try {
      return readStoreStamp(file);
    } catch {
      return "!";
    }
  };
  try {
    return databases(dir).map(stampOf).join("|");
  } catch {
    return "!";
  }
};

/** Handle key -> the name his Contacts give it, as they are now: kept until a database moves; shared, never mutated. */
export const readContacts: (dir?: string) => Map<string, string> = keptOver(
  (dir: string = DIR) => contactStoresStampOf(dir),
  (dir: string = DIR) => namesOf(readContactRecords(dir))
);
