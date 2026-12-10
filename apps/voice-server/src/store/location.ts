import type { Db } from "@voice/db";
import { locationHistory } from "@voice/db/schema";
import { and, asc, gte, isNotNull, lt, lte, sql } from "drizzle-orm";

export const namedFixes = (db: Db, from: number, to: number) =>
  db
    .select({
      accuracyM: locationHistory.accuracyM,
      at: locationHistory.observedAt,
      name: locationHistory.placeName,
    })
    .from(locationHistory)
    .where(
      and(
        isNotNull(locationHistory.placeName),
        gte(locationHistory.observedAt, new Date(from)),
        lte(locationHistory.observedAt, new Date(to))
      )
    )
    .orderBy(asc(locationHistory.observedAt))
    .all();

export function insertLocationFixes(
  tx: Db,
  values: (typeof locationHistory.$inferInsert)[]
) {
  return tx
    .insert(locationHistory)
    .values(values)
    .onConflictDoUpdate({
      set: { placeName: sql`excluded.place_name` },
      setWhere: sql`${locationHistory.placeName} is null and excluded.place_name is not null`,
      target: [locationHistory.observedAt, locationHistory.source],
    })
    .returning({
      at: locationHistory.observedAt,
      name: locationHistory.placeName,
    })
    .all();
}

export function insertLocationVisits(
  db: Db,
  values: (typeof locationHistory.$inferInsert)[]
) {
  return db
    .insert(locationHistory)
    .values(values)
    .onConflictDoUpdate({
      set: {
        accuracyM: sql`excluded.accuracy_m`,
        arrivedAt: sql`excluded.arrived_at`,
        departedAt: sql`excluded.departed_at`,
        latitude: sql`excluded.latitude`,
        longitude: sql`excluded.longitude`,
      },
      target: [locationHistory.observedAt, locationHistory.source],
    })
    .returning({ id: locationHistory.id })
    .all();
}

export function namedFixConversations(
  tx: Pick<Db, "all">,
  named: { at: Date; name: string | null }[],
  slack: number
) {
  return tx.all<{ id: string }>(sql`
    select distinct c.id from conversations c
    join json_each(${JSON.stringify(named.map((f) => f.at.getTime()))}) f
      on f.value between c.capture_started_at - ${slack}
        and c.capture_ended_at + ${slack}
    where c.retired_at is null`);
}

export function locationRowsBetween(db: Db, from: number, to: number) {
  return db
    .select()
    .from(locationHistory)
    .where(
      and(
        gte(locationHistory.observedAt, new Date(from)),
        lt(locationHistory.observedAt, new Date(to))
      )
    )
    .orderBy(asc(locationHistory.observedAt))
    .all();
}

export function namedLocationCircles(db: Db) {
  return db
    .selectDistinct({
      latitude: sql<number>`round(${locationHistory.latitude}, 4)`,
      longitude: sql<number>`round(${locationHistory.longitude}, 4)`,
      name: locationHistory.placeName,
    })
    .from(locationHistory)
    .where(isNotNull(locationHistory.placeName))
    .all();
}

export const commitLocationFixes = <T>(db: Db, decide: (tx: Db) => T) =>
  db.transaction(decide);
