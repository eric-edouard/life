import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { openReadOnly, openWritable } from "../../core/sqlite";
import type { Photo, SourceEvent } from "../../records/source";
import { addressBeyond, ocrText } from "../shared/activity-text";
import type { Holding, Newest, SatellitePhotoItem } from "../shared/contract";
import type { Description, PhotoIdentity } from "./photos-descriptions";
import {
  DESCRIPTIONS,
  PHOTO_DESCRIPTION_PROMPT,
  readDescriptions,
} from "./photos-descriptions";

export type { SatellitePhotoItem } from "../shared/contract";
export {
  purgePrimarySentinelDescriptions,
  readDescriptionDetails,
} from "./photos-descriptions";

// Satellite-pushed Photos store (`LIFE_STATE_DIR/memory/satellite-photos.sqlite`): holds normalized photo metadata
// pushed from a paired secondary Mac when `photos.source === "satellite"`, plus a `dirty_days` queue for bounded
// reprocessing of late imports, capture-date edits, late descriptions, and removals. Additive store, backed up by
// `export.ts` / `restore.ts`.

export const SATELLITE_PHOTOS_DB = join(
  LIFE_STATE_DIR,
  "memory",
  "satellite-photos.sqlite"
);

export const MAX_SATELLITE_PHOTO_UPSERTS = 100;
export const MAX_SATELLITE_PHOTO_REMOVALS = 200;

/** Field and list caps shared by the host's Zod schema and the helper's `boundSatellitePhotoItem`. */
export const SATELLITE_PHOTO_LIMITS = {
  address: 500,
  caption: 2000,
  cloudGuid: 200,
  descriptionModel: 200,
  descriptionPrompt: 100,
  descriptionText: 4000,
  fingerprint: 400,
  handle: 200,
  name: 200,
  ocrItem: 500,
  ocrItems: 200,
  pictured: 50,
  place: 300,
  sceneItem: 200,
  sceneItems: 100,
  uuid: 128,
  zone: 100,
} as const;

const NamedPerson = z.object({
  handle: z.string().max(SATELLITE_PHOTO_LIMITS.handle).optional(),
  name: z.string().min(1).max(SATELLITE_PHOTO_LIMITS.name),
});

const SatellitePhotoDescription = z.object({
  cloudGuid: z.string().min(1).max(SATELLITE_PHOTO_LIMITS.cloudGuid).optional(),
  fingerprint: z
    .string()
    .min(1)
    .max(SATELLITE_PHOTO_LIMITS.fingerprint)
    .optional(),
  model: z.string().min(1).max(SATELLITE_PHOTO_LIMITS.descriptionModel),
  prompt: z
    .string()
    .min(1)
    .max(SATELLITE_PHOTO_LIMITS.descriptionPrompt)
    .optional(),
  text: z.string().min(1).max(SATELLITE_PHOTO_LIMITS.descriptionText),
});

/** Strict photo-only payload accepted from a paired satellite (never raw `SourceEvent` JSON or image bytes). */
const SatellitePhotoItemSchema = z
  .object({
    address: z.string().max(SATELLITE_PHOTO_LIMITS.address).optional(),
    at: z.iso.datetime({ offset: true }),
    caption: z.string().max(SATELLITE_PHOTO_LIMITS.caption).optional(),
    cloudGuid: z
      .string()
      .min(1)
      .max(SATELLITE_PHOTO_LIMITS.cloudGuid)
      .optional(),
    description: SatellitePhotoDescription.optional(),
    favorite: z.boolean().default(false),
    fingerprint: z
      .string()
      .min(1)
      .max(SATELLITE_PHOTO_LIMITS.fingerprint)
      .optional(),
    hasOffset: z.boolean().default(false),
    isVideo: z.boolean().default(false),
    lat: z.number().min(-90).max(90).optional(),
    lon: z.number().min(-180).max(180).optional(),
    ocr: z
      .array(z.string().max(SATELLITE_PHOTO_LIMITS.ocrItem))
      .max(SATELLITE_PHOTO_LIMITS.ocrItems)
      .default([]),
    /** Photos' `ZTIMEZONEOFFSET` in seconds (matches `Photo.offset` contract). */
    offsetSeconds: z.number().int().min(-50_400).max(50_400).optional(),
    pictured: z
      .array(NamedPerson)
      .max(SATELLITE_PHOTO_LIMITS.pictured)
      .default([]),
    place: z.string().max(SATELLITE_PHOTO_LIMITS.place).optional(),
    scenes: z
      .array(z.string().max(SATELLITE_PHOTO_LIMITS.sceneItem))
      .max(SATELLITE_PHOTO_LIMITS.sceneItems)
      .default([]),
    uuid: z.string().min(1).max(SATELLITE_PHOTO_LIMITS.uuid),
    zone: z.string().max(SATELLITE_PHOTO_LIMITS.zone).optional(),
  })
  .refine(
    (item) =>
      (item.lat === undefined && item.lon === undefined) ||
      (item.lat !== undefined && item.lon !== undefined),
    "lat and lon must be provided together"
  )
  .refine((item) => {
    if (!item.description) {
      return true;
    }
    if (
      (item.description.cloudGuid !== undefined ||
        item.cloudGuid !== undefined) &&
      item.description.cloudGuid !== item.cloudGuid
    ) {
      return false;
    }
    if (
      (item.description.fingerprint !== undefined ||
        item.fingerprint !== undefined) &&
      item.description.fingerprint !== item.fingerprint
    ) {
      return false;
    }
    return true;
  }, "description identity must match photo identity");

export const SatellitePhotosBatch = z.object({
  removals: z
    .array(z.string().min(1).max(SATELLITE_PHOTO_LIMITS.uuid))
    .max(MAX_SATELLITE_PHOTO_REMOVALS)
    .default([]),
  upserts: z
    .array(SatellitePhotoItemSchema)
    .max(MAX_SATELLITE_PHOTO_UPSERTS)
    .default([]),
});
export type SatellitePhotosBatch = z.infer<typeof SatellitePhotosBatch>;

const SATELLITE_PHOTOS_SCHEMA = `
  create table if not exists photos (
    uuid text primary key,
    at text not null,
    payload_json text not null,
    has_offset integer not null,
    offset_seconds integer,
    cloud_guid text,
    fingerprint text,
    updated_at text not null
  ) without rowid;
  create index if not exists satellite_photos_by_at on photos (at);
  create table if not exists dirty_days (
    day text primary key,
    generation integer not null default 1,
    marked_at text not null
  ) without rowid;
`;

export const hasSatellitePhotosStore = (path = SATELLITE_PHOTOS_DB): boolean =>
  existsSync(path);

/** Reconstructs a canonical `SourceEvent` on the primary from a stored satellite photo item. */
export function canonicalPhotoEventOf(
  item: SatellitePhotoItem,
  description?: string
): SourceEvent {
  const effectiveDescription = description ?? item.description?.text;
  const nonEmpty = (v: string | undefined): v is string =>
    v !== undefined && v !== "";
  const photo: Photo = {
    ...(nonEmpty(item.address) ? { address: item.address } : {}),
    ...(nonEmpty(item.caption) ? { caption: item.caption } : {}),
    ...(nonEmpty(effectiveDescription)
      ? { description: effectiveDescription }
      : {}),
    ...(item.favorite ? { favorite: true } : {}),
    ...(item.ocr.length > 0 ? { ocr: item.ocr } : {}),
    ...(item.offsetSeconds === undefined ? {} : { offset: item.offsetSeconds }),
    pictured: item.pictured,
    ...(nonEmpty(item.place) ? { place: item.place } : {}),
    ...(item.lat !== undefined && item.lon !== undefined
      ? { point: { lat: item.lat, lon: item.lon } }
      : {}),
    scenes: item.scenes,
    ...(item.isVideo ? { video: true } : {}),
    ...(nonEmpty(item.zone) ? { zone: item.zone } : {}),
  };
  return {
    at: new Date(item.at).toISOString(),
    chat: "photos",
    chatName: "Photos",
    fromMe: true,
    id: `photos:${item.uuid}`,
    photo,
    sender: "me",
    source: "photos",
    text: [
      photo.video ? "video" : "photo",
      photo.place,
      addressBeyond(photo),
      item.scenes.join(", "),
      item.pictured.length > 0 &&
        `with ${item.pictured.map((p) => p.name).join(", ")}`,
      nonEmpty(photo.caption) && `"${photo.caption}"`,
      photo.ocr && `text: ${ocrText(photo.ocr)}`,
      nonEmpty(photo.description) && `described: ${photo.description}`,
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

/** Extracts `Description` rows from a validated batch for `writeDescriptions()`. */
export function descriptionsFromBatch(
  batch: SatellitePhotosBatch
): Description[] {
  const out: Description[] = [];
  for (const item of batch.upserts) {
    if (!item.description) {
      continue;
    }
    const cloudGuid = item.description.cloudGuid ?? item.cloudGuid;
    const fingerprint = item.description.fingerprint ?? item.fingerprint;
    out.push({
      ...(cloudGuid !== undefined ? { cloudGuid } : {}),
      ...(fingerprint !== undefined ? { fingerprint } : {}),
      model: item.description.model,
      outcome: "described",
      ...(item.description.prompt !== undefined
        ? { prompt: item.description.prompt }
        : {}),
      text: item.description.text,
      uuid: item.uuid,
    });
  }
  return out;
}

/**
 * Atomically upserts/removes satellite photos and records every affected local day (both previous `at` on
 * capture-date edits/removals and new `at` on upserts) in `dirty_days`.
 */
export function upsertSatellitePhotos(
  batch: SatellitePhotosBatch,
  {
    dayOf,
    now = clock(),
    path = SATELLITE_PHOTOS_DB,
  }: {
    dayOf: (iso: string) => string;
    now?: Date;
    path?: string;
  }
): { dirtyDays: string[]; removed: number; upserted: number } {
  mkdirSync(dirname(path), { recursive: true });
  const db = openWritable(path, 30_000);
  try {
    db.run(SATELLITE_PHOTOS_SCHEMA);
    const selectPrev = db.query<{ at: string }, [string]>(
      "select at from photos where uuid = ?"
    );
    const upsertRow = db.query(
      `insert into photos (uuid, at, payload_json, has_offset, offset_seconds, cloud_guid, fingerprint, updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (uuid) do update set
         at = excluded.at,
         payload_json = excluded.payload_json,
         has_offset = excluded.has_offset,
         offset_seconds = excluded.offset_seconds,
         cloud_guid = excluded.cloud_guid,
         fingerprint = excluded.fingerprint,
         updated_at = excluded.updated_at`
    );
    const deleteRow = db.query("delete from photos where uuid = ?");
    const markDirty = db.query(
      `insert into dirty_days (day, generation, marked_at) values (?, 1, ?)
       on conflict (day) do update set
         generation = dirty_days.generation + 1,
         marked_at = excluded.marked_at`
    );

    const markedAt = now.toISOString();
    const dirty = new Set<string>();
    let upserted = 0;
    let removed = 0;

    db.transaction(() => {
      for (const item of batch.upserts) {
        const prev = selectPrev.get(item.uuid);
        const normalizedAt = new Date(item.at).toISOString();
        if (prev) {
          dirty.add(dayOf(prev.at));
        }
        dirty.add(dayOf(normalizedAt));
        const stored: SatellitePhotoItem = { ...item, at: normalizedAt };
        upsertRow.run(
          item.uuid,
          normalizedAt,
          JSON.stringify(stored),
          item.hasOffset ? 1 : 0,
          item.offsetSeconds ?? null,
          item.cloudGuid ?? null,
          item.fingerprint ?? null,
          markedAt
        );
        upserted += 1;
      }
      for (const uuid of batch.removals) {
        const prev = selectPrev.get(uuid);
        if (prev) {
          dirty.add(dayOf(prev.at));
          deleteRow.run(uuid);
          removed += 1;
        }
      }
      for (const day of dirty) {
        markDirty.run(day, markedAt);
      }
    })();

    return { dirtyDays: [...dirty].sort(), removed, upserted };
  } finally {
    db.close();
  }
}

function readStore<T>(
  path: string,
  fn: (db: ReturnType<typeof openReadOnly>) => T,
  fallback: T
): T {
  if (!existsSync(path)) {
    return fallback;
  }
  const db = openReadOnly(path);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** Reads canonical photo `SourceEvent`s from `satellite-photos.sqlite` in `[since, before)`, oldest first. */
export function readSatellitePhotoEvents(
  since: Date,
  before?: Date,
  {
    descriptions = DESCRIPTIONS,
    path = SATELLITE_PHOTOS_DB,
    prompt = PHOTO_DESCRIPTION_PROMPT,
  }: {
    descriptions?: string;
    path?: string;
    prompt?: string;
  } = {}
): SourceEvent[] {
  const fromIso = since.toISOString();
  const toIso = before ? before.toISOString() : null;
  const rows = readStore(
    path,
    (db) =>
      db
        .query<
          { payload_json: string },
          [string, string | null, string | null]
        >(
          "select payload_json from photos where at >= ? and (? is null or at < ?) order by at asc, uuid asc"
        )
        .all(fromIso, toIso, toIso),
    []
  );
  if (rows.length === 0) {
    return [];
  }
  const items = rows.map((r) =>
    SatellitePhotoItemSchema.parse(JSON.parse(r.payload_json))
  );
  const identities = new Map<string, PhotoIdentity>(
    items.map((item) => [
      item.uuid,
      {
        ...(item.cloudGuid !== undefined ? { cloudGuid: item.cloudGuid } : {}),
        ...(item.fingerprint !== undefined
          ? { fingerprint: item.fingerprint }
          : {}),
      },
    ])
  );
  const described = readDescriptions(
    items.map((i) => i.uuid),
    descriptions,
    identities,
    prompt
  );
  return items.map((item) =>
    canonicalPhotoEventOf(item, described.get(item.uuid))
  );
}

/** Holding stats (`count`, `earliest`, `noun`) for `photosSource.holding()` in satellite mode. */
export function readSatellitePhotoHolding(path = SATELLITE_PHOTOS_DB): Holding {
  return readStore(
    path,
    (db) => {
      const row = db
        .query<{ count: number; earliest: string | null }, []>(
          "select count(*) as count, min(at) as earliest from photos"
        )
        .get();
      if (!row || row.count === 0) {
        return { count: 0, earliest: null, noun: "photos" };
      }
      return {
        count: row.count,
        earliest:
          row.earliest !== null && row.earliest !== "" ? row.earliest : null,
        noun: "photos",
      };
    },
    { count: 0, earliest: null, noun: "photos" }
  );
}

/** Latest photo timestamp for `photosSource.newest()` in satellite mode. */
export function readSatellitePhotoNewest(path = SATELLITE_PHOTOS_DB): Newest {
  return readStore(
    path,
    (db) => {
      const row = db
        .query<{ at: string | null }, []>("select max(at) as at from photos")
        .get();
      return { at: row?.at ?? null };
    },
    { at: null }
  );
}

/** Offset-bearing photo samples (in minutes, matching `readPhotoOffsets`) for `photosSource.zoneSamples()`. */
export function readSatellitePhotoOffsets(
  since: Date,
  before?: Date,
  path = SATELLITE_PHOTOS_DB
): { at: string; offset: number }[] {
  const fromIso = since.toISOString();
  const toIso = before ? before.toISOString() : null;
  return readStore(
    path,
    (db) =>
      db
        .query<
          { at: string; offset_seconds: number },
          [string, string | null, string | null]
        >(
          "select at, offset_seconds from photos where has_offset = 1 and offset_seconds is not null and at >= ? and (? is null or at < ?) order by at asc"
        )
        .all(fromIso, toIso, toIso)
        .map((r) => ({ at: r.at, offset: Math.round(r.offset_seconds / 60) })),
    []
  );
}

/** Returns pending dirty local days (`YYYY-MM-DD`) awaiting memory reprocessing, oldest first. */
export function readDirtyPhotoDays(path = SATELLITE_PHOTOS_DB): string[] {
  return readStore(
    path,
    (db) =>
      db
        .query<{ day: string }, []>(
          "select day from dirty_days order by day asc"
        )
        .all()
        .map((r) => r.day),
    []
  );
}

/** Snapshots `(day, generation)` before processing so concurrent uploads during a run are never erased unseen. */
export function readDirtyPhotoDayGenerations(
  path = SATELLITE_PHOTOS_DB
): Map<string, number> {
  return readStore<Map<string, number>>(
    path,
    (db) =>
      new Map(
        db
          .query<{ day: string; generation: number }, []>(
            "select day, generation from dirty_days order by day asc"
          )
          .all()
          .map((r) => [r.day, r.generation])
      ),
    new Map<string, number>()
  );
}

/** Clears only dirty days whose generation is still unchanged since `snapshot` was taken before processing. */
export function clearDirtyPhotoDaysIfUnchanged(
  snapshot: ReadonlyMap<string, number>,
  days: readonly string[],
  path = SATELLITE_PHOTOS_DB
): void {
  if (days.length === 0 || !existsSync(path)) {
    return;
  }
  const db = openWritable(path, 30_000);
  try {
    db.run(SATELLITE_PHOTOS_SCHEMA);
    const del = db.query(
      "delete from dirty_days where day = ? and generation = ?"
    );
    db.transaction(() => {
      for (const day of days) {
        const gen = snapshot.get(day);
        if (gen !== undefined) {
          del.run(day, gen);
        }
      }
    })();
  } finally {
    db.close();
  }
}

/** Clears dirty days unconditionally (for tests). */
export function clearDirtyPhotoDays(
  days: readonly string[],
  path = SATELLITE_PHOTOS_DB
): void {
  if (days.length === 0 || !existsSync(path)) {
    return;
  }
  const db = openWritable(path, 30_000);
  try {
    db.run(SATELLITE_PHOTOS_SCHEMA);
    const del = db.query("delete from dirty_days where day = ?");
    db.transaction(() => {
      for (const day of days) {
        del.run(day);
      }
    })();
  } finally {
    db.close();
  }
}
