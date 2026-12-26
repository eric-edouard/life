import type { Db } from "@voice/db";
import { people, samePersonDismissed, voiceProfiles } from "@voice/db/schema";
import { and, eq, inArray } from "drizzle-orm";

export function readOwnerPerson(db: Db) {
  return db.query.people.findFirst({ where: eq(people.isOwner, true) }).sync();
}

export function readPeople(db: Db) {
  return db.select().from(people).all();
}

export function readPeopleByIds(db: Db, ids: string[]) {
  return db.select().from(people).where(inArray(people.id, ids)).all();
}

export function readPeopleByName(db: Db) {
  return db.select().from(people).orderBy(people.name).all();
}

export function personById(db: Db, id: string) {
  return db.select().from(people).where(eq(people.id, id)).get();
}

export function updatePersonName(
  tx: Db,
  id: string,
  values: Partial<typeof people.$inferInsert>
) {
  return tx
    .update(people)
    .set(values)
    .where(eq(people.id, id))
    .returning()
    .get();
}

export function existingPerson(db: Db, personId: string) {
  return db
    .select({ id: people.id })
    .from(people)
    .where(eq(people.id, personId))
    .get();
}

export function createNamedPerson(db: Db, values: typeof people.$inferInsert) {
  return db.insert(people).values(values).onConflictDoNothing().run();
}

export function mergingPeople(tx: Db, intoId: string, fromId: string) {
  return tx
    .select()
    .from(people)
    .where(inArray(people.id, [intoId, fromId]))
    .all();
}

export function mergePersonNames(
  tx: Db,
  intoId: string,
  values: Partial<typeof people.$inferInsert>
) {
  return tx
    .update(people)
    .set(values)
    .where(eq(people.id, intoId))
    .returning()
    .get();
}

export function moveVoiceProfiles(
  tx: Db,
  fromId: string,
  values: Partial<typeof voiceProfiles.$inferInsert>
) {
  return tx
    .update(voiceProfiles)
    .set(values)
    .where(eq(voiceProfiles.personId, fromId))
    .run();
}

export function deleteMergedPerson(tx: Db, fromId: string) {
  return tx.delete(people).where(eq(people.id, fromId)).run();
}

export function readDismissedSamePersonPairs(
  db: Db,
  personIds: string[]
): Set<string> {
  if (personIds.length === 0) {
    return new Set();
  }
  const rows = db
    .select()
    .from(samePersonDismissed)
    .where(
      and(
        inArray(samePersonDismissed.intoPersonId, personIds),
        inArray(samePersonDismissed.fromPersonId, personIds)
      )
    )
    .all();
  return new Set(rows.map((r) => `${r.intoPersonId}:${r.fromPersonId}`));
}

export function dismissSamePersonPair(
  tx: Db,
  intoPersonId: string,
  fromPersonId: string
) {
  return tx
    .insert(samePersonDismissed)
    .values({ fromPersonId, intoPersonId })
    .onConflictDoNothing()
    .run();
}
