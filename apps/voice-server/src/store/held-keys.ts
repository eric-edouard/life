// What the files of the holding store are called: `holding/<id>.ogg` a recording, `holding/pages/…` a thin phone's raw pages.
import type { Db } from "@voice/db";
import { rawPages } from "@voice/db/schema";
import { and, eq, sql } from "drizzle-orm";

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
