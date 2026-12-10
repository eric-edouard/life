import type { Db } from "@voice/db";
import {
  speakerAssignments as assignments,
  people,
  speakerAssignments,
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
import { logChange, turnKey } from "./change-log";

/** Recognition splits alone need a separate voice-map read. */
export const readSplitAssignments = (db: Db) =>
  db
    .select()
    .from(speakerAssignments)
    .where(
      sql`${speakerAssignments.source} = 'recognized' and ${speakerAssignments.turnIndex} is not null and ${speakerAssignments.candidateId} is not null and ${speakerAssignments.personId} is null`
    )
    .all();

// Who each speaker or turn is: an assignment row per job's speaker label, or per turn the owner
// or recognition named on its own. Only owner actions create people or add voice evidence.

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
      r.turnIndex === null ? [] : [turnKey(r.jobId, r.turnIndex)]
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

export const splitVoiceSamples = (db: Db, splitRows: unknown[]) =>
  splitRows.length
    ? db
        .select()
        .from(voiceSamples)
        .where(
          // SQL form of isSplitRow: filter before decoding embeddings.
          sql`exists (select 1 from ${speakerAssignments} a where a.job_id = ${voiceSamples.jobId}
      and a.turn_index = ${voiceSamples.turnIndex} and a.source = 'recognized'
      and a.candidate_id is not null and a.person_id is null)`
        )
        .all()
    : [];

export const sampledTurnIndexes = (db: Db, jobId: string) =>
  new Set(
    db
      .select({ turnIndex: voiceSamples.turnIndex })
      .from(voiceSamples)
      .where(eq(voiceSamples.jobId, jobId))
      .all()
      .map((r) => r.turnIndex)
  );

export const speakerRowsByVoice = (db: Db, jobIds: string[]) =>
  new Map(
    db
      .select()
      .from(assignments)
      .where(
        and(inArray(assignments.jobId, jobIds), isNull(assignments.turnIndex))
      )
      .all()
      .map((r) => [voiceId(r.jobId, r.speakerLabel), r] as const)
  );

export const speakerSamplesByVoice = (db: Db, jobIds: string[]) =>
  Map.groupBy(
    db
      .select()
      .from(voiceSamples)
      .where(
        and(
          inArray(voiceSamples.jobId, jobIds),
          ofItsSpeaker(voiceSamples.jobId, voiceSamples.turnIndex)
        )
      )
      .all(),
    (s) => voiceId(s.jobId, s.speakerLabel)
  );

export const assignmentSamples = (db: Db, where: SQL | undefined) =>
  db
    .select({ assignment: assignments, sample: voiceSamples })
    .from(assignments)
    .innerJoin(voiceSamples, coveredByRow)
    .where(where)
    .all();

export const recognitionSamples = (tx: Db, jobId: string) =>
  tx
    .select({ clean: speakerSample, sample: voiceSamples })
    .from(voiceSamples)
    .where(eq(voiceSamples.jobId, jobId))
    .all();

/** All scopes for the given jobs; never an unrelated archive-wide read. */
export const readJobAssignments = (db: Db, ids: string[]) =>
  ids.length
    ? db.select().from(assignments).where(inArray(assignments.jobId, ids)).all()
    : [];
/** Replace only recognition-owned rows; owner corrections survive unchanged. */
export function replaceRecognizedAssignments(
  tx: Db,
  jobId: string,
  values: (typeof assignments.$inferInsert)[]
) {
  tx.delete(assignments)
    .where(
      and(
        eq(assignments.jobId, jobId),
        eq(assignments.source, "recognized"),
        eq(assignments.mixed, false)
      )
    )
    .run();
  if (values.length) {
    tx.insert(assignments).values(values).run();
  }
}
export function storeCandidateGroups(
  tx: Db,
  changes: { id: string; jobId: string }[],
  wanted: Map<string, string | null>
) {
  for (const row of changes) {
    const candidateId = wanted.get(row.id) ?? null;
    tx.update(assignments)
      .set({ candidateId, status: candidateId ? "candidate" : "unknown" })
      .where(eq(assignments.id, row.id))
      .run();
  }
  logChange(
    tx,
    "assignment",
    changes.map((r) => r.jobId)
  );
  return changes.length;
}
