import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { clock, DAY } from "../../core/clock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { openReadOnly, openWritable } from "../../core/sqlite";
import { fromAppleS } from "../shared/normalize";

// Life's reading of each photo, one or two sentences (the glossary's description): written by the describer on the
// Mac (`host/watcher/describe-photos.ts`) or imported from the one-off cloud run, read back into the photo-days (`readPhotos`).
// Derived state, rebuildable at the cost of a model run, so not memory: a pass writes for hours outside the memory lock.
// The prompt is part of a row's key; a row of any version holds its photo, so a new version describes new photos only.

/** The prompt the rows are written with: `prompts/<name>.md`. */
export const PHOTO_DESCRIPTION_PROMPT = "photo-description.v2";
/** Every version of it, as a `like` pattern: what was described under any version still shows. */
const ANY_VERSION = "photo-description.v%";
export const DESCRIPTIONS = join(
  LIFE_STATE_DIR,
  "memory",
  "photo-descriptions.sqlite"
);
/** A failed photo is tried again after this long; one with no image (Photos may fetch it from iCloud) after a week. */
const RETRY_FAILED = DAY;
const RETRY_NO_IMAGE = 7 * DAY;

/** `no-image`: Photos holds no image of it on this Mac to read. */
type Outcome = "described" | "failed" | "no-image";

/** Stable cross-library identifiers for a photo asset (`ZCLOUDASSETGUID` and exact metadata fingerprint). */
export interface PhotoIdentity {
  cloudGuid?: string;
  fingerprint?: string;
}

export interface PhotoIdentityFields {
  cloudGuid: string | null;
  date: number;
  height: number | null;
  originalFileSize: number | null;
  originalFilename: string | null;
  width: number | null;
}

const cleanText = (v: string | null | undefined) => {
  const s = v?.trim();
  return s !== undefined && s !== "" ? s : undefined;
};

const positiveInt = (v: number | null | undefined) =>
  typeof v === "number" && Number.isFinite(v) && v > 0
    ? Math.trunc(v)
    : undefined;

/**
 * Deterministic cross-library identity from `Photos.sqlite`: iCloud `ZCLOUDASSETGUID` plus an exact metadata fingerprint
 * (`originalFilename|createdAtMs|width|height|originalFileSize`) that requires all five fields so unrelated same-day
 * photos never collide.
 */
export function photoIdentityOf(r: PhotoIdentityFields): PhotoIdentity {
  const cloudGuid = cleanText(r.cloudGuid);
  const name = cleanText(r.originalFilename);
  const width = positiveInt(r.width);
  const height = positiveInt(r.height);
  const size = positiveInt(r.originalFileSize);
  const fingerprint =
    name !== undefined &&
    Number.isFinite(r.date) &&
    r.date > 0 &&
    width !== undefined &&
    height !== undefined &&
    size !== undefined
      ? `${name}|${Math.round(fromAppleS(r.date).getTime())}|${width}|${height}|${size}`
      : undefined;
  return {
    ...(cloudGuid !== undefined ? { cloudGuid } : {}),
    ...(fingerprint !== undefined ? { fingerprint } : {}),
  };
}

export interface Description extends PhotoIdentity {
  /** Why it failed (`failed` only). */
  error?: string;
  /** The model that wrote it, as `<name>@<runner>`. */
  model: string;
  outcome: Outcome;
  /** Prompt version override (defaults to `PHOTO_DESCRIPTION_PROMPT`). */
  prompt?: string;
  /** Its words (`described` only). */
  text?: string;
  uuid: string;
}

/** A stored `described` row reusable across libraries when a moved library assigns a new local UUID. */
export interface DescribedMatch extends PhotoIdentity {
  model: string;
  prompt: string;
  text: string;
}

const SCHEMA = `create table if not exists descriptions (
  uuid text not null, prompt text not null, outcome text not null, text text, error text, model text not null, at text not null,
  cloud_guid text, fingerprint text,
  primary key (uuid, prompt)) without rowid`;

const IDENTITY_INDEXES = `
  create index if not exists descriptions_by_cloud_guid on descriptions (cloud_guid, prompt) where cloud_guid is not null;
  create index if not exists descriptions_by_fingerprint on descriptions (fingerprint, prompt) where fingerprint is not null`;

function tableColumns(db: Database) {
  return new Set(
    db
      .query<{ name: string }, []>("pragma table_info(descriptions)")
      .all()
      .map((c) => c.name)
  );
}

function hasIdentityColumns(db: Database) {
  const cols = tableColumns(db);
  return cols.has("cloud_guid") && cols.has("fingerprint");
}

function ensureSchema(db: Database) {
  db.run(SCHEMA);
  const cols = tableColumns(db);
  if (!cols.has("cloud_guid")) {
    db.run("alter table descriptions add column cloud_guid text");
  }
  if (!cols.has("fingerprint")) {
    db.run("alter table descriptions add column fingerprint text");
  }
  db.run(IDENTITY_INDEXES);
}

/** The rows read with `read`; none when the store is not made yet. */
function readRows<T>(read: (db: Database) => T, none: T, path: string) {
  if (!existsSync(path)) {
    return none;
  }
  const db = openReadOnly(path);
  try {
    return read(db);
  } finally {
    db.close();
  }
}

/** A stored `described` row's words and provenance (`model`, `prompt`). */
export interface DescribedPhoto {
  model: string;
  prompt: string;
  text: string;
}

/**
 * The descriptions (with their `model` and `prompt`) of these photos: matched by `uuid` first (any version of the
 * prompt), then by cross-library `cloudGuid` or `fingerprint` for `prompt` when `identities` is given.
 */
export function readDescriptionDetails(
  uuids: string[],
  path = DESCRIPTIONS,
  identities?: ReadonlyMap<string, PhotoIdentity>,
  prompt = PHOTO_DESCRIPTION_PROMPT
): Map<string, DescribedPhoto> {
  return readRows(
    (db) => {
      const found = new Map<string, DescribedPhoto>(
        db
          .query<
            { model: string; prompt: string; text: string; uuid: string },
            [string, string]
          >(
            "select uuid, model, prompt, text from descriptions where prompt like ? and outcome = 'described' and text is not null and uuid in (select value from json_each(?))"
          )
          .all(ANY_VERSION, JSON.stringify(uuids))
          .map((r) => [
            r.uuid,
            { model: r.model, prompt: r.prompt, text: r.text },
          ])
      );
      if (!identities || !hasIdentityColumns(db)) {
        return found;
      }
      const missing = uuids.filter((u) => !found.has(u));
      if (missing.length === 0) {
        return found;
      }
      const guids = [
        ...new Set(
          missing.flatMap((u) => {
            const g = identities.get(u)?.cloudGuid;
            return g !== undefined ? [g] : [];
          })
        ),
      ];
      const fingerprints = [
        ...new Set(
          missing.flatMap((u) => {
            const fp = identities.get(u)?.fingerprint;
            return fp !== undefined ? [fp] : [];
          })
        ),
      ];
      const byGuid =
        guids.length > 0
          ? new Map<string, DescribedPhoto>(
              db
                .query<
                  {
                    cloud_guid: string;
                    model: string;
                    prompt: string;
                    text: string;
                  },
                  [string, string]
                >(
                  "select cloud_guid, model, prompt, text from descriptions where prompt = ? and outcome = 'described' and text is not null and cloud_guid in (select value from json_each(?))"
                )
                .all(prompt, JSON.stringify(guids))
                .map((r) => [
                  r.cloud_guid,
                  { model: r.model, prompt: r.prompt, text: r.text },
                ])
            )
          : new Map<string, DescribedPhoto>();
      const byFp =
        fingerprints.length > 0
          ? new Map<string, DescribedPhoto>(
              db
                .query<
                  {
                    fingerprint: string;
                    model: string;
                    prompt: string;
                    text: string;
                  },
                  [string, string]
                >(
                  "select fingerprint, model, prompt, text from descriptions where prompt = ? and outcome = 'described' and text is not null and fingerprint in (select value from json_each(?))"
                )
                .all(prompt, JSON.stringify(fingerprints))
                .map((r) => [
                  r.fingerprint,
                  { model: r.model, prompt: r.prompt, text: r.text },
                ])
            )
          : new Map<string, DescribedPhoto>();
      for (const u of missing) {
        const id = identities.get(u);
        const row =
          (id?.cloudGuid !== undefined
            ? byGuid.get(id.cloudGuid)
            : undefined) ??
          (id?.fingerprint !== undefined
            ? byFp.get(id.fingerprint)
            : undefined);
        if (row !== undefined) {
          found.set(u, row);
        }
      }
      return found;
    },
    new Map<string, DescribedPhoto>(),
    path
  );
}

/**
 * The words of these photos that have a description: matched by `uuid` first (any version of the prompt), then by
 * cross-library `cloudGuid` or `fingerprint` for `prompt` when `identities` is given.
 */
export function readDescriptions(
  uuids: string[],
  path = DESCRIPTIONS,
  identities?: ReadonlyMap<string, PhotoIdentity>,
  prompt = PHOTO_DESCRIPTION_PROMPT
) {
  return new Map(
    [...readDescriptionDetails(uuids, path, identities, prompt)].map(
      ([uuid, row]) => [uuid, row.text]
    )
  );
}

/**
 * Existing `described` rows for `prompt` indexed by `cloudGuid` and `fingerprint`, for cross-library matching when a
 * destination Photos library assigns fresh local UUIDs.
 */
export function readIdentityMatches(
  path = DESCRIPTIONS,
  prompt = PHOTO_DESCRIPTION_PROMPT
): {
  byCloudGuid: Map<string, DescribedMatch>;
  byFingerprint: Map<string, DescribedMatch>;
} {
  const empty = {
    byCloudGuid: new Map<string, DescribedMatch>(),
    byFingerprint: new Map<string, DescribedMatch>(),
  };
  return readRows(
    (db) => {
      if (!hasIdentityColumns(db)) {
        return empty;
      }
      const byCloudGuid = new Map<string, DescribedMatch>();
      const byFingerprint = new Map<string, DescribedMatch>();
      const rows = db
        .query<
          {
            cloud_guid: string | null;
            fingerprint: string | null;
            model: string;
            prompt: string;
            text: string;
          },
          [string]
        >(
          "select cloud_guid, fingerprint, model, prompt, text from descriptions where prompt = ? and outcome = 'described' and text is not null and (cloud_guid is not null or fingerprint is not null)"
        )
        .all(prompt);
      for (const r of rows) {
        const match: DescribedMatch = {
          ...(r.cloud_guid !== null ? { cloudGuid: r.cloud_guid } : {}),
          ...(r.fingerprint !== null ? { fingerprint: r.fingerprint } : {}),
          model: r.model,
          prompt: r.prompt,
          text: r.text,
        };
        if (r.cloud_guid !== null && !byCloudGuid.has(r.cloud_guid)) {
          byCloudGuid.set(r.cloud_guid, match);
        }
        if (r.fingerprint !== null && !byFingerprint.has(r.fingerprint)) {
          byFingerprint.set(r.fingerprint, match);
        }
      }
      return { byCloudGuid, byFingerprint };
    },
    empty,
    path
  );
}

/** UUIDs of described rows that carry neither `cloud_guid` nor `fingerprint` yet (candidates for local backfill). */
export function readUuidsMissingIdentity(path = DESCRIPTIONS): string[] {
  return readRows(
    (db) => {
      if (!hasIdentityColumns(db)) {
        return db
          .query<{ uuid: string }, []>(
            "select distinct uuid from descriptions where outcome = 'described'"
          )
          .all()
          .map((r) => r.uuid);
      }
      return db
        .query<{ uuid: string }, []>(
          "select distinct uuid from descriptions where outcome = 'described' and cloud_guid is null and fingerprint is null"
        )
        .all()
        .map((r) => r.uuid);
    },
    [],
    path
  );
}

/** Backfills missing `cloud_guid` and `fingerprint` values on existing rows by `uuid`. Returns the number of rows updated. */
export function updateDescriptionIdentities(
  rows: ({ uuid: string } & PhotoIdentity)[],
  path = DESCRIPTIONS
): number {
  const usable = rows.filter(
    (r) => r.cloudGuid !== undefined || r.fingerprint !== undefined
  );
  if (usable.length === 0 || !existsSync(path)) {
    return 0;
  }
  const db = openWritable(path, 30_000);
  try {
    ensureSchema(db);
    const patch = db.query(
      `update descriptions
          set cloud_guid = coalesce(cloud_guid, ?),
              fingerprint = coalesce(fingerprint, ?)
        where uuid = ?
          and ((? is not null and cloud_guid is null) or (? is not null and fingerprint is null))`
    );
    let updated = 0;
    db.transaction(() => {
      for (const r of usable) {
        const g = r.cloudGuid ?? null;
        const fp = r.fingerprint ?? null;
        updated += patch.run(g, fp, r.uuid, g, fp).changes;
      }
    })();
    return updated;
  } finally {
    db.close();
  }
}

/**
 * The photos with nothing left to try: described, or failed or without an image within their retry time. Every other
 * photo is waiting.
 */
export function readHandled(path = DESCRIPTIONS) {
  const since = (ms: number) => new Date(clock().getTime() - ms).toISOString();
  return readRows(
    (db) =>
      new Set(
        db
          .query<{ uuid: string }, [string, string, string]>(
            `select uuid from descriptions where prompt like ? and (outcome = 'described'
              or (outcome = 'failed' and at > ?) or (outcome = 'no-image' and at > ?))`
          )
          .all(ANY_VERSION, since(RETRY_FAILED), since(RETRY_NO_IMAGE))
          .map((r) => r.uuid)
      ),
    new Set<string>(),
    path
  );
}

/**
 * The one writer: the Mac's pass and the cloud import. A described photo is never written over (what the Mac described
 * stays); a failed one or one with no image is, by the next try.
 */
export function writeDescriptions(rows: Description[], path = DESCRIPTIONS) {
  if (rows.length === 0) {
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  const db = openWritable(path, 30_000);
  try {
    ensureSchema(db);
    const put = db.query(
      `insert into descriptions (uuid, prompt, outcome, text, error, model, at, cloud_guid, fingerprint)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (uuid, prompt) do update set
         outcome = case when descriptions.outcome = 'described' then descriptions.outcome else excluded.outcome end,
         text = case when descriptions.outcome = 'described' then descriptions.text else excluded.text end,
         error = case when descriptions.outcome = 'described' then descriptions.error else excluded.error end,
         model = case when descriptions.outcome = 'described' then descriptions.model else excluded.model end,
         at = case when descriptions.outcome = 'described' then descriptions.at else excluded.at end,
         cloud_guid = coalesce(descriptions.cloud_guid, excluded.cloud_guid),
         fingerprint = coalesce(descriptions.fingerprint, excluded.fingerprint)`
    );
    const at = clock().toISOString();
    db.transaction(() => {
      for (const r of rows) {
        put.run(
          r.uuid,
          r.prompt ?? PHOTO_DESCRIPTION_PROMPT,
          r.outcome,
          r.text ?? null,
          r.error ?? null,
          r.model,
          at,
          r.cloudGuid ?? null,
          r.fingerprint ?? null
        );
      }
    })();
  } finally {
    db.close();
  }
}

/** Deletes primary-owned sentinel rows (`model = 'primary' and text is null`) while keeping all local descriptions. */
export function purgePrimarySentinelDescriptions(path = DESCRIPTIONS): number {
  if (!existsSync(path)) {
    return 0;
  }
  const db = openWritable(path, 30_000);
  try {
    ensureSchema(db);
    return db
      .query(
        "delete from descriptions where model = 'primary' and text is null"
      )
      .run().changes;
  } finally {
    db.close();
  }
}
