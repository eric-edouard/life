import type { Db } from "@voice/db";
import { people, voiceProfiles } from "@voice/db/schema";
import { eq, inArray } from "drizzle-orm";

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

export const writePersonName = <T>(
  db: Db,
  decide: (tx: Parameters<Parameters<Db["transaction"]>[0]>[0]) => T
) => db.transaction(decide);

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

export const writeOwnerAnswer = <T>(
  db: Db,
  decide: (tx: Parameters<Parameters<Db["transaction"]>[0]>[0]) => T
) => db.transaction(decide);
export const writeMergedPerson = <T>(
  db: Db,
  decide: (tx: Parameters<Parameters<Db["transaction"]>[0]>[0]) => T
) => db.transaction(decide);
