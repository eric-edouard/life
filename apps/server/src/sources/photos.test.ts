import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SourceEvent } from "../records/source";
import type { Contact } from "./contacts";
import { toAppleS } from "./imessage";
import { writeDescriptions } from "./photo-descriptions";
import {
  newestPhoto,
  readPhotoHolding,
  readPhotoOffsets,
  readPhotos,
  waitingPhotos,
} from "./photos";

// A made-up Photos library: the tables and columns read only, as Photos and its search index name them.

/** An NSKeyedArchiver postal address (street "1 Example Road", city "Exampleville", country "Examplia"). */
const ADDRESS = Buffer.from(
  "YnBsaXN0MDDTAQIDBAUIWSRhcmNoaXZlclQkdG9wWCRvYmplY3RzXxAPTlNLZXllZEFyY2hpdmVy0QYHVHJvb3SAAaYJCg8YGRpVJG51bGzSCwwNDl1wb3N0YWxBZGRyZXNzVmlzSG9tZYACCNQQERITFBUWF1VfY2l0eVdfc3RyZWV0WF9jb3VudHJ5XF9zdWJMb2NhbGl0eYAEgAOABYAAXjEgRXhhbXBsZSBSb2FkXEV4YW1wbGV2aWxsZVhFeGFtcGxpYQgPGR4nOTxBQ0pQVWNqbG12fISNmpyeoKKxvgAAAAAAAAEBAAAAAAAAABsAAAAAAAAAAAAAAAAAAADH",
  "base64"
);
const atApple = (iso: string) => toAppleS(Date.parse(iso));
const lexemes = (...ids: number[]) => Buffer.from(new Int32Array(ids).buffer);

interface Asset {
  address?: Buffer;
  burst?: boolean;
  caption?: string;
  date?: string;
  favorite?: number;
  hidden?: number;
  importedBy?: number;
  kind?: number;
  lat?: number;
  lexemes?: number[];
  lon?: number;
  moment?: number;
  offset?: number;
  screenshot?: number;
  trashed?: number;
  uuid: string;
  zone?: string;
}

function library(assets: Asset[], faces: [string, number][] = []) {
  const dir = join(mkdtempSync(join(tmpdir(), "photos-")), "database");
  mkdirSync(join(dir, "search"), { recursive: true });
  const db = new Database(join(dir, "Photos.sqlite"));
  db.run(`create table ZASSET (Z_PK integer primary key, ZUUID text, ZDATECREATED real, ZKIND integer, ZFAVORITE integer,
    ZLATITUDE real, ZLONGITUDE real, ZMOMENT integer, ZTRASHEDSTATE integer, ZHIDDEN integer,
    ZISDETECTEDSCREENSHOT integer, ZVISIBILITYSTATE integer, ZDIRECTORY text, ZFILENAME text)`);
  db.run(
    "create table ZADDITIONALASSETATTRIBUTES (Z_PK integer primary key, ZASSET integer, ZTIMEZONENAME text, ZTIMEZONEOFFSET integer, ZREVERSELOCATIONDATA blob, ZTITLE text, ZIMPORTEDBY integer)"
  );
  db.run(
    "create table ZASSETDESCRIPTION (ZASSETATTRIBUTES integer, ZLONGDESCRIPTION text)"
  );
  db.run("create table ZMOMENT (Z_PK integer primary key, ZTITLE text)");
  db.run("insert into ZMOMENT values (1, 'Seaside'), (2, null)");
  db.run(
    "create table ZDETECTEDFACE (ZASSETFORFACE integer, ZPERSONFORFACE integer)"
  );
  db.run(`create table ZPERSON (Z_PK integer primary key, ZMERGETARGETPERSON integer, ZFULLNAME text,
    ZDISPLAYNAME text, ZPERSONURI text, ZISMECONFIDENCE real)`);
  // 1 Ana (linked to a Contacts card), 2 merged into 1, 3 Tom (no card), 4 the owner, 5 unnamed, 6 another Tom.
  db.run(`insert into ZPERSON values
    (1, null, 'Ana Test', 'Ana', 'card-1:ABPerson', 0), (2, 1, null, null, null, 0), (3, null, null, 'Tom', null, 0),
    (4, null, 'Me Myself', 'Me', null, 1), (5, null, null, null, null, 0), (6, null, null, 'Tom', null, 0)`);
  const search = new Database(join(dir, "search", "leo.sqlite"));
  search.run("create table items (identifier text, lexeme_ids blob)");
  search.run(
    "create table lexicon (lexeme_id integer, category integer, content text)"
  );
  search.run(`insert into lexicon values
    (1, 4000, 'Beach'), (2, 4000, 'Sunset'), (3, 4120, 'open'), (4, 4120, 'daily'), (5, 3000, 'ignored')`);
  for (const [i, a] of assets.entries()) {
    const pk = i + 1;
    db.run(
      "insert into ZASSET values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        pk,
        a.uuid,
        atApple(a.date ?? "2026-10-10T10:00:00Z"),
        a.kind ?? 0,
        a.favorite ?? 0,
        a.lat ?? -180,
        a.lon ?? -180,
        a.moment ?? 1,
        a.trashed ?? 0,
        a.hidden ?? 0,
        a.screenshot ?? 0,
        a.burst ? 2 : 0,
        a.uuid.slice(0, 1).toUpperCase(),
        `${a.uuid}.heic`,
      ]
    );
    db.run(
      "insert into ZADDITIONALASSETATTRIBUTES values (?, ?, ?, ?, ?, null, ?)",
      [
        pk,
        pk,
        a.zone ?? "Europe/Paris",
        a.offset ?? 7200,
        a.address ?? null,
        a.importedBy ?? 1,
      ]
    );
    if (a.caption) {
      db.run("insert into ZASSETDESCRIPTION values (?, ?)", [pk, a.caption]);
    }
    search.run("insert into items values (?, ?)", [
      a.uuid,
      lexemes(...(a.lexemes ?? [])),
    ]);
  }
  for (const [uuid, person] of faces) {
    const pk = assets.findIndex((a) => a.uuid === uuid) + 1;
    db.run("insert into ZDETECTEDFACE values (?, ?)", [pk, person]);
  }
  db.close();
  search.close();
  return dir;
}

const card = (over: Partial<Contact>): Contact => ({
  addresses: [],
  birthday: null,
  company: null,
  handles: [],
  id: "card-1:ABPerson",
  labels: {},
  name: "Ana Contact",
  profiles: [],
  related: [],
  work: null,
  ...over,
});

const since = new Date("2026-10-01T00:00:00Z");

test("a photo is one event of its day: Apple's place, address, point, scenes, words, caption, zone and favourite", () => {
  const dir = library([
    {
      address: ADDRESS,
      caption: "Our first swim",
      favorite: 1,
      lat: 48.856_612_3,
      lexemes: [1, 2, 3, 4, 5],
      lon: 2.352_219_8,
      offset: 25_200,
      uuid: "A1",
      zone: "Asia/Bangkok",
    },
    { kind: 1, moment: 2, uuid: "A2" },
  ]);
  const events = readPhotos(since, undefined, dir, []);
  expect(events.map((e) => SourceEvent.parse(e).id)).toEqual([
    "photos:A1",
    "photos:A2",
  ]);
  expect(events[0]).toEqual({
    at: "2026-10-10T10:00:00.000Z",
    chat: "photos",
    chatName: "Photos",
    fromMe: true,
    id: "photos:A1",
    photo: {
      address: "1 Example Road, Exampleville, Examplia",
      caption: "Our first swim",
      favorite: true,
      ocr: ["open", "daily"],
      offset: 25_200,
      pictured: [],
      place: "Seaside",
      point: { lat: 48.856_612_3, lon: 2.352_219_8 },
      scenes: ["Beach", "Sunset"],
      zone: "Asia/Bangkok",
    },
    sender: "me",
    source: "photos",
    text: 'photo · Seaside · 1 Example Road, Exampleville, Examplia · Beach, Sunset · "Our first swim" · text: open daily',
  });
  // No coordinates (-180), no place, no scenes: a video with nothing else.
  expect(events[1]?.photo).toEqual({
    offset: 7200,
    pictured: [],
    scenes: [],
    video: true,
    zone: "Europe/Paris",
  });
  expect(events[1]?.text).toBe("video");
});

test("trashed, hidden, screenshots, unpicked burst frames and undated photos are left out; the window is from `since` to `before`", () => {
  const dir = library([
    { uuid: "keep" },
    { trashed: 1, uuid: "trashed" },
    { hidden: 1, uuid: "hidden" },
    { screenshot: 1, uuid: "screenshot" },
    { burst: true, uuid: "burst" },
    { date: "1970-01-01T00:00:00Z", uuid: "undated" },
    { date: "2026-09-30T23:59:00Z", uuid: "before-window" },
    { date: "2026-10-20T00:00:00Z", uuid: "after-window" },
  ]);
  const read = (before?: Date) =>
    readPhotos(since, before, dir, []).map((e) => e.id);
  expect(read(new Date("2026-10-15T00:00:00Z"))).toEqual(["photos:keep"]);
  expect(read()).toEqual(["photos:keep", "photos:after-window"]);
  expect(readPhotoHolding(dir)).toEqual({
    count: 3,
    earliest: "2026-09-30T23:59:00.000Z",
    noun: "photos",
  });
  expect(newestPhoto(dir).at).toBe("2026-10-20T00:00:00.000Z");
});

test("offsets come only from photos that place him: his own devices' or with coordinates, in minutes", () => {
  const dir = library([
    { offset: 3600, uuid: "camera" },
    { importedBy: 5, offset: 7200, uuid: "mac-import" },
    { importedBy: 5, lat: 10, lon: 20, offset: -18_000, uuid: "located" },
    { importedBy: 2, offset: 19_800, uuid: "half-hour" },
    { trashed: 1, uuid: "trashed" },
  ]);
  expect(
    readPhotoOffsets(since, new Date("2026-10-20T00:00:00Z"), dir).map(
      (r) => r.offset
    )
  ).toEqual([60, -300, 330]);
});

test("two people with one name stay two, and a library without a search index is still read", () => {
  const dir = library(
    [{ uuid: "twins" }],
    [
      ["twins", 3],
      ["twins", 6],
      ["twins", 3],
    ]
  );
  rmSync(join(dir, "search"), { recursive: true });
  const [twins] = readPhotos(since, undefined, dir, []);
  expect(twins?.photo?.pictured).toEqual([{ name: "Tom" }, { name: "Tom" }]);
  expect(twins?.photo?.scenes).toEqual([]);
});

test("who is pictured: Apple's named people, a merged one as its target, the owner and the unnamed left out, a Contacts handle with the name", () => {
  const dir = library(
    [{ uuid: "group" }, { uuid: "tom" }],
    [
      ["group", 1],
      ["group", 2],
      ["group", 3],
      ["group", 4],
      ["group", 5],
      ["tom", 3],
    ]
  );
  const [group, tom] = readPhotos(since, undefined, dir, [
    card({ handles: ["+33 6 11 11 11 11", "ana@example.com"] }),
    card({ handles: ["+33 6 99 99 99 99"], id: "other-card" }),
  ]);
  expect(group?.photo?.pictured).toEqual([
    { handle: "+33 6 11 11 11 11", name: "Ana Test" },
    { name: "Tom" },
  ]);
  expect(group?.text).toBe("photo · Seaside · with Ana Test, Tom");
  expect(tom?.photo?.pictured).toEqual([{ name: "Tom" }]);
  // A Contacts card Photos links to but that has no phone or email: the name alone.
  expect(
    readPhotos(since, undefined, dir, [card({ handles: [] })])[0]?.photo
      ?.pictured[0]
  ).toEqual({ name: "Ana Test" });
});

/** A file at `path` under the library's root, made up. */
function keep(dir: string, ...path: string[]) {
  const file = join(dirname(dir), ...path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "made-up image");
  return file;
}

test("photos waiting for a description: newest first, not videos, the image Photos holds of each, none described", () => {
  const dir = library([
    { date: "2026-10-01T10:00:00Z", uuid: "AA1" },
    { date: "2026-10-02T10:00:00Z", uuid: "BB2" },
    { date: "2026-10-03T10:00:00Z", uuid: "CC3" },
    { date: "2026-10-04T10:00:00Z", uuid: "DD4" },
    { date: "2026-10-05T10:00:00Z", kind: 1, uuid: "EE5" },
    { date: "2026-10-06T10:00:00Z", trashed: 1, uuid: "FF6" },
  ]);
  const preview = keep(
    dir,
    "resources",
    "derivatives",
    "B",
    "BB2_1_105_c.jpeg"
  );
  const small = keep(dir, "resources", "derivatives", "C", "CC3_1_100_o.jpeg");
  keep(dir, "resources", "derivatives", "C", "CC3_1_102_o.jpeg");
  const original = keep(dir, "originals", "A", "AA1.heic");
  const descriptions = join(dirname(dir), "descriptions.sqlite");
  expect(waitingPhotos(10, new Date(0), dir, descriptions)).toEqual([
    { uuid: "DD4" },
    { preview: small, uuid: "CC3" },
    { preview, uuid: "BB2" },
    { original, uuid: "AA1" },
  ]);
  expect(
    waitingPhotos(2, new Date(0), dir, descriptions).map((w) => w.uuid)
  ).toEqual(["DD4", "CC3"]);
  // Only photos taken from `since` on: the describer starts on a day he chose, older photos wait for a backfill.
  expect(
    waitingPhotos(10, new Date("2026-10-03T00:00:00Z"), dir, descriptions).map(
      (w) => w.uuid
    )
  ).toEqual(["DD4", "CC3"]);
  writeDescriptions(
    [
      { model: "m", outcome: "described", text: "A beach.", uuid: "DD4" },
      { model: "m", outcome: "no-image", uuid: "CC3" },
    ],
    descriptions
  );
  expect(
    waitingPhotos(10, new Date(0), dir, descriptions).map((w) => w.uuid)
  ).toEqual(["BB2", "AA1"]);
});

test("the Photos card says how many photos are described, how many have no image, and the last failure", () => {
  const dir = library([
    { uuid: "AA1" },
    { uuid: "BB2" },
    { kind: 1, uuid: "CC3" },
  ]);
  const descriptions = join(dirname(dir), "descriptions.sqlite");
  expect(newestPhoto(dir, descriptions).facts).toBeUndefined();
  writeDescriptions(
    [
      { model: "m", outcome: "described", text: "A beach.", uuid: "AA1" },
      { error: "timed out", model: "m", outcome: "failed", uuid: "BB2" },
    ],
    descriptions
  );
  const { facts } = newestPhoto(dir, descriptions);
  expect(facts?.map((f) => [f.label, f.value])).toEqual([
    ["Described", "1 of 2"],
    ["Last failure", "timed out"],
  ]);
});

test("a photo carries Life's description of it, in its facts and its text", () => {
  const dir = library([{ uuid: "AA1" }, { uuid: "BB2" }]);
  const descriptions = join(dirname(dir), "descriptions.sqlite");
  writeDescriptions(
    [
      {
        model: "m",
        outcome: "described",
        text: "Two people on a beach.",
        uuid: "AA1",
      },
    ],
    descriptions
  );
  const [described, plain] = readPhotos(
    since,
    undefined,
    dir,
    [],
    descriptions
  );
  expect(described?.photo?.description).toBe("Two people on a beach.");
  expect(described?.text).toBe(
    "photo · Seaside · described: Two people on a beach."
  );
  expect(plain?.photo?.description).toBeUndefined();
  expect(SourceEvent.parse(described)).toBeTruthy();
});
