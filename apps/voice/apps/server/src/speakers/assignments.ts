// Who each speaker or turn is: an assignment row per job's speaker label, or per turn the owner
// or recognition named on its own. Only owner actions create people or add voice evidence.
import type { Db } from "@voice/db";
import {
  speakerAssignments as assignments,
  people,
  voiceSamples,
} from "@voice/db/schema";
import {
  and,
  type Column,
  eq,
  inArray,
  isNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { turnRef } from "../change-log";

export type Assignment = typeof assignments.$inferSelect;

// Rejected for sampling or naming, not merely already named: candidates still need their clips.
export const isRejected = (
  assignment: Pick<Assignment, "source" | "status" | "candidates"> | undefined
) =>
  assignment?.status === "stranger" ||
  (assignment?.source === "owner" &&
    !assignment.candidates &&
    ["unknown", "media", "not_relevant"].includes(assignment.status));

// One job's speaker label: the same voice id in the queue, fetch and assign_speaker.
export const voiceId = (jobId: string, label: string | null) =>
  `${jobId}/${label ?? ""}`;

// One job's speaker: its turn's own row, else its label's row (turn null).
export const speakerOf = <
  R extends { speakerLabel: string; turnIndex: number | null },
>(
  rows: R[] | undefined,
  label: string | null,
  turn: number | null
) => {
  const mine = rows?.filter((r) => r.speakerLabel === label) ?? [];
  return (
    mine.find((r) => r.turnIndex === turn) ??
    mine.find((r) => r.turnIndex === null)
  );
};

// Turns with their own row belong to that row, never to their label's voice; SQL form: ofItsSpeaker.
export const readOwnTurns = (
  db: Db,
  rows = db.select().from(assignments).all()
) =>
  new Set(
    rows.flatMap((r) =>
      r.turnIndex === null ? [] : [turnRef(r.jobId, r.turnIndex)]
    )
  );

// Same rule as readOwnTurns; explicit identifiers keep SELECT from stripping the outer table.
export const ofItsSpeaker = (
  job: Column,
  turn: Column
) => sql<boolean>`not exists (select 1 from ${assignments} t
  where t.job_id = ${job.table}.${sql.identifier(job.name)}
  and t.turn_index = ${turn.table}.${sql.identifier(turn.name)})`;

export const speakerSample = ofItsSpeaker(
  voiceSamples.jobId,
  voiceSamples.turnIndex
);

// An assignment covers its turn, or its speaker's turns without their own row.
export const coveredByRow = and(
  eq(voiceSamples.jobId, assignments.jobId),
  eq(voiceSamples.speakerLabel, assignments.speakerLabel),
  or(
    eq(voiceSamples.turnIndex, assignments.turnIndex),
    and(isNull(assignments.turnIndex), speakerSample)
  )
);

// Each job's rows, by job.
export const assignmentsByJob = (db: Db, jobIds: Iterable<string>) =>
  Map.groupBy(
    assignmentRows(db, inArray(assignments.jobId, [...new Set(jobIds)])),
    (r) => r.jobId
  );

// Who each speaker or turn is, as the feed and the routes send it.
export function assignmentRows(db: Db, where: SQL) {
  const rows = db
    .select({ assignment: assignments, personName: people.name })
    .from(assignments)
    .leftJoin(people, eq(people.id, assignments.personId))
    .where(where)
    .orderBy(
      assignments.jobId,
      assignments.speakerLabel,
      sql`${assignments.turnIndex} asc nulls first`
    )
    .all();
  return rows.map(({ assignment: a, personName }) => ({
    jobId: a.jobId,
    personId: a.personId,
    personName,
    speakerLabel: a.speakerLabel,
    status: a.status,
    turnIndex: a.turnIndex,
  }));
}
