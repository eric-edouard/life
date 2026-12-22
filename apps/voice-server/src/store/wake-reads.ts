import type { Db } from "@voice/db";
import { events, transcriptionJobs, turns } from "@voice/db/schema";
import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";

/** The newest phone detector telemetry (health, candidates, loaded model), capped to keep scans bounded. */
export function wakeShadowEvents(db: Db, limit: number) {
  return db
    .select({
      at: events.at,
      fields: events.fields,
      name: events.name,
    })
    .from(events)
    .where(
      inArray(events.name, [
        "hey_life.shadow.health",
        "hey_life.shadow.candidate",
        "hey_life.shadow.loaded",
      ])
    )
    .orderBy(desc(events.at))
    .limit(limit)
    .all();
}

/** Completed jobs finished by `settledBefore` whose capture overlaps `[from, to]` (epoch ms). */
export function settledCompletedJobs(
  db: Db,
  settledBefore: Date,
  from: Date,
  to: Date
) {
  return db
    .select({
      captureEnd: transcriptionJobs.captureEnd,
      captureStart: transcriptionJobs.captureStart,
      completedAt: transcriptionJobs.completedAt,
      id: transcriptionJobs.id,
      objectKey: transcriptionJobs.objectKey,
      sourceId: transcriptionJobs.sourceId,
    })
    .from(transcriptionJobs)
    .where(
      and(
        eq(transcriptionJobs.state, "completed"),
        lte(transcriptionJobs.completedAt, settledBefore),
        // The phone's detector heard the Pendant, never a computer's call.
        sql`coalesce(${transcriptionJobs.sourceId}, '') not like 'computer:%'`,
        gte(transcriptionJobs.captureEnd, from),
        lte(transcriptionJobs.captureStart, to)
      )
    )
    .all();
}

export function turnsOfJobs(db: Db, jobIds: string[]) {
  return db.select().from(turns).where(inArray(turns.jobId, jobIds)).all();
}

/** The audio keys and maps of these jobs, for cutting wake clips out of them. */
export function jobAudioOf(db: Db, jobIds: string[]) {
  return db
    .select({
      id: transcriptionJobs.id,
      map: transcriptionJobs.map,
      objectKey: transcriptionJobs.objectKey,
      preparedDurationSeconds: transcriptionJobs.preparedDurationSeconds,
    })
    .from(transcriptionJobs)
    .where(inArray(transcriptionJobs.id, jobIds))
    .all();
}
