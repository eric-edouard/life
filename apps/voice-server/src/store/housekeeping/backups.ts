import type { Db } from "@voice/db";
import { backupFiles } from "@voice/db/schema";
import { and, asc, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";

export function archiveKeptOn(db: Db, date: string) {
  return db
    .select({ key: backupFiles.key })
    .from(backupFiles)
    .where(and(eq(backupFiles.kind, "archive"), eq(backupFiles.name, date)))
    .get();
}

export function backupHeld(db: Db, key: string) {
  return db
    .select({
      coldSnapshotId: backupFiles.coldSnapshotId,
      key: backupFiles.key,
      prunedAt: backupFiles.prunedAt,
    })
    .from(backupFiles)
    .where(eq(backupFiles.key, key))
    .get();
}

export function backupsForSource(db: Db, sourceId: string) {
  return db
    .select()
    .from(backupFiles)
    .where(eq(backupFiles.sourceId, sourceId))
    .orderBy(backupFiles.name)
    .all();
}

export function packCounts(db: Db) {
  return db.all<{ bytes: number; count: number }>(
    sql`select count(*) as count, coalesce(sum(bytes), 0) as bytes
      from backup_files where kind = 'pack'`
  );
}

export function latestSourceSnapshot(db: Db) {
  return db.all<{ at: number | null }>(
    sql`select max(created_at) as at from backup_files where kind = 'source_db'`
  );
}

export function resticKeptOn(db: Db, date: string) {
  return db
    .select({ key: backupFiles.key })
    .from(backupFiles)
    .where(and(eq(backupFiles.kind, "restic"), eq(backupFiles.name, date)))
    .get();
}

export function latestResticSnapshot(db: Db) {
  return db
    .select({ at: backupFiles.createdAt })
    .from(backupFiles)
    .where(eq(backupFiles.kind, "restic"))
    .get();
}

export function insertBackup(tx: Db, values: typeof backupFiles.$inferInsert) {
  return tx.insert(backupFiles).values(values).onConflictDoNothing().run();
}

export function sameSourceBackups(
  tx: Db,
  sourceId: string,
  kind: (typeof backupFiles.$inferSelect)["kind"]
) {
  return (
    tx
      .select({ key: backupFiles.key, name: backupFiles.name })
      .from(backupFiles)
      .where(
        and(eq(backupFiles.sourceId, sourceId), eq(backupFiles.kind, kind))
      )
      // Newest first within a date: rowid breaks a tie in the same millisecond.
      .orderBy(
        desc(backupFiles.name),
        desc(backupFiles.createdAt),
        desc(sql`rowid`)
      )
      .all()
  );
}

export function deleteBackupRows(tx: Db, keys: string[]) {
  return tx.delete(backupFiles).where(inArray(backupFiles.key, keys)).run();
}

export function dueColdPacks(db: Db, olderThan: Date, limit: number) {
  return db
    .select({
      bytes: backupFiles.bytes,
      createdAt: backupFiles.createdAt,
      key: backupFiles.key,
      sha256: backupFiles.sha256,
    })
    .from(backupFiles)
    .where(
      and(
        eq(backupFiles.kind, "pack"),
        isNull(backupFiles.prunedAt),
        lt(backupFiles.createdAt, olderThan)
      )
    )
    .orderBy(asc(backupFiles.createdAt))
    .limit(limit)
    .all();
}

export function markPacksColdPruned(
  db: Db,
  keys: string[],
  snapshotId: string,
  prunedAt: Date
): string[] {
  if (keys.length === 0) {
    return [];
  }
  return db.transaction((tx) =>
    tx
      .update(backupFiles)
      .set({ coldSnapshotId: snapshotId, prunedAt })
      .where(
        and(
          inArray(backupFiles.key, keys),
          eq(backupFiles.kind, "pack"),
          isNull(backupFiles.prunedAt)
        )
      )
      .returning({ key: backupFiles.key })
      .all()
      .map((row) => row.key)
  );
}

export function recordResticSnapshot(
  db: Db,
  summary: { snapshot_id: string; data_added?: number },
  name: string
) {
  return db.transaction((tx) => {
    tx.delete(backupFiles).where(eq(backupFiles.kind, "restic")).run();
    tx.insert(backupFiles)
      .values({
        bytes: summary.data_added ?? 0,
        key: `restic/${summary.snapshot_id}`,
        kind: "restic",
        name,
        sha256: summary.snapshot_id,
        sourceId: "server",
      })
      .run();
  });
}
