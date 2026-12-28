// What the files of the holding store are called: `holding/<id>.ogg` a recording, `holding/pages/…` a thin phone's raw pages,
// `holding/fragments/…` and `holding/blocks/…` the audio of what only the words are kept of.
import type { Db } from "@voice/db";
import { rawPages, speechFragments, transcriptionJobs } from "@voice/db/schema";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

export const HELD = "holding";
/** Where the keys of raw pages kept in AUDIO_DIR start (`pagesKey`). */
export const PLAIN = "pages";
// As the partial index `raw_pages_held` says it, so a read of these pages never walks the others.
export const isHeldKey = sql.raw(
  "raw_pages.object_key >= 'holding/' and raw_pages.object_key < 'holding0'"
);

export const heldRawKeys = (db: Db) =>
  db
    .selectDistinct({ key: rawPages.objectKey })
    .from(rawPages)
    .where(isHeldKey)
    .all()
    .map(({ key }) => key);

/** Whether a key's file is in the holding store, which no export or backup reads. */
export const isInHolding = (key: string | null) =>
  key?.startsWith(`${HELD}/`) === true;
export const inHolding = (key: string) => `${HELD}/${key}`;
export const isInHoldingSql = (key: SQLiteColumn) =>
  and(gte(key, "holding/"), lt(key, "holding0"));

/** The audio of open fragments and of jobs that only words are kept of. */
export const heldSpeechKeys = (db: Db) =>
  [speechFragments, transcriptionJobs].flatMap((table) =>
    db
      .select({ key: table.objectKey })
      .from(table)
      .where(isInHoldingSql(table.objectKey))
      .all()
      .flatMap(({ key }) => key ?? [])
  );

/** Whether some page's row names a file under `holding/`. */
export const isNamed = (db: Db, key: string) =>
  Boolean(
    db
      .select({ page: rawPages.pageIndex })
      .from(rawPages)
      .where(and(isHeldKey, eq(rawPages.objectKey, key)))
      .limit(1)
      .get()
  );
