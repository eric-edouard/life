import type { Db } from "@voice/db";
import { voiceNoteHearings } from "@voice/db/schema/voice-note-hearings";
import { eq } from "drizzle-orm";

export function saveHeardNote(
  db: Db,
  key: string,
  values: Partial<typeof voiceNoteHearings.$inferInsert>
) {
  return db
    .update(voiceNoteHearings)
    .set(values)
    .where(eq(voiceNoteHearings.key, key))
    .run();
}

export function claimNewHearing(
  db: Db,
  values: typeof voiceNoteHearings.$inferInsert
) {
  return db
    .insert(voiceNoteHearings)
    .values(values)
    .onConflictDoNothing()
    .returning()
    .all();
}

export function deleteUnsentHearing(db: Db, key: string) {
  return db
    .delete(voiceNoteHearings)
    .where(eq(voiceNoteHearings.key, key))
    .run();
}

export function readHeardNote(db: Db, key: string) {
  return db
    .select()
    .from(voiceNoteHearings)
    .where(eq(voiceNoteHearings.key, key))
    .get();
}
