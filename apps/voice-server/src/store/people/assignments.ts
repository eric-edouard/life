import { clock, DAY } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import type { Candidates } from "@voice/db/schema";
import {
  speakerAssignments as assignments,
  conversationJobs,
  conversations as conversationRows,
  people,
  speakerAssignments,
  turns as turnRows,
  turns,
  voiceProfiles,
  voiceSamples,
} from "@voice/db/schema";
import type { Column, SQL } from "drizzle-orm";
import {
  and,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm";

import { logChange, turnKey } from "../housekeeping/change-log";
import { isJobHeldSql } from "../jobs/held-jobs";

// A split row is a recognized, unnamed turn in a candidate group, not a label or owner row.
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
    source: a.source,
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
      .set({
        candidateId,
        status:
          candidateId !== null && candidateId !== "" ? "candidate" : "unknown",
      })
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

// The live conversations whose words these jobs' voices or these people speak.
export function voicedIn(db: Db, jobIds: string[], personIds: string[]) {
  if (jobIds.length === 0 && personIds.length === 0) {
    return [];
  }
  // The people's jobs as ids first: matched against a subquery, SQLite builds the whole view instead
  // of seeking each job's turns.
  const named = db
    .selectDistinct({ jobId: speakerAssignments.jobId })
    .from(speakerAssignments)
    .where(inArray(speakerAssignments.personId, personIds))
    .all()
    .map((r) => r.jobId);
  const ids = [...new Set([...jobIds, ...named])];
  if (ids.length === 0) {
    return [];
  }
  const rows = db
    .selectDistinct({ id: conversationJobs.conversationId })
    .from(conversationJobs)
    .where(inArray(conversationJobs.jobId, ids))
    .all();
  return rows.map((r) => r.id);
}

// Deletes non-evidence embeddings: effective owner media rows now, retired jobs after a day.
// Other samples and recognized labels stay; audio and transcripts are never removed.
export function expireVoiceSamples(db: Db) {
  return db.transaction((tx) => {
    const days = (n: number) => clock().getTime() - n * DAY;
    const removed = tx.all<{ id: string; jobId: string }>(sql`
    delete from ${voiceSamples} as s
    where not exists (select 1 from ${voiceProfiles} p where p.sample_id = s.id)
      and (
        (s.created_at < ${days(1)}
          and not ${isJobHeldSql(sql`s.job_id`)})
        or exists (
          select 1 from ${assignments} a
          where a.job_id = s.job_id and a.speaker_label = s.speaker_label
            and a.source = 'owner' and a.status = 'media' and a.candidates is null
            and (a.turn_index = s.turn_index or (a.turn_index is null
              and not exists (select 1 from ${assignments} t
                where t.job_id = s.job_id and t.turn_index = s.turn_index))))
      )
    returning id, job_id as "jobId"`);
    if (removed.length) {
      logChange(tx, "assignment", [...new Set(removed.map((r) => r.jobId))]);
    }
    return removed.length;
  });
}

// Replaces the owner row for a speaker or turn and returns its covered samples.
// The caller applies their evidence and recognition policy in the same transaction.
export function writeOwnerAssignment(
  tx: Db,
  scope: {
    candidates: Candidates | null;
    jobId: string;
    personId: string | null;
    speakerLabel: string;
    status: Assignment["status"];
    turnIndex: number | null;
  }
) {
  const { jobId, personId, speakerLabel, status, turnIndex } = scope;
  const scoped = and(
    eq(assignments.jobId, jobId),
    eq(assignments.speakerLabel, speakerLabel),
    turnIndex === null
      ? isNull(assignments.turnIndex)
      : eq(assignments.turnIndex, turnIndex)
  );
  tx.delete(assignments).where(scoped).run();
  const [row] = tx
    .insert(assignments)
    .values({
      candidates: scope.candidates,
      jobId,
      personId,
      source: "owner",
      speakerLabel,
      status,
      turnIndex,
    })
    .returning({ id: assignments.id })
    .all();
  const samples = tx
    .select({ id: voiceSamples.id })
    .from(voiceSamples)
    .innerJoin(assignments, coveredByRow)
    .where(eq(assignments.id, row?.id ?? ""))
    .all();
  return samples;
}

export function mergeSpeakerAssignments(
  tx: Db,
  intoId: string,
  fromId: string
) {
  const moved = tx
    .update(assignments)
    .set({ personId: intoId })
    .where(eq(assignments.personId, fromId))
    .returning({ jobId: assignments.jobId })
    .all();
  // A voice of several people holds them under the id they merged into, once.
  const several = tx
    .select({ candidates: assignments.candidates, id: assignments.id })
    .from(assignments)
    .where(
      sql`exists (select 1 from json_each(${assignments.candidates}, '$.people') where value = ${fromId})`
    )
    .all();
  for (const { candidates, id } of several) {
    if (!candidates) {
      continue;
    }
    const ids = candidates.people.map((p) => (p === fromId ? intoId : p));
    tx.update(assignments)
      .set({
        candidates: { ...candidates, people: [...new Set(ids)].sort() },
      })
      .where(eq(assignments.id, id))
      .run();
  }
  return moved;
}

export function readNamedVoiceSamples(db: Db, pointsPerPersonModel: number) {
  const partition = sql`partition by ${assignments.personId}, ${voiceSamples.modelId}, ${voiceSamples.modelRevision}`;
  const ranked = db.$with("named_samples").as(
    db
      .select({
        basis: assignments.source,
        id: voiceSamples.id,
        ordinal:
          sql<number>`row_number() over (${partition} order by ${turns.startAt}, ${voiceSamples.id})`.as(
            "ordinal"
          ),
        personId: assignments.personId,
        total: sql<number>`count(*) over (${partition})`.as("total"),
      })
      .from(voiceSamples)
      .innerJoin(assignments, coveredByRow)
      .innerJoin(
        turns,
        and(
          eq(turns.jobId, voiceSamples.jobId),
          eq(turns.turnIndex, voiceSamples.turnIndex)
        )
      )
      .where(
        and(
          eq(assignments.status, "person"),
          isNotNull(assignments.personId),
          isNull(assignments.candidates)
        )
      )
  );
  const intervals = pointsPerPersonModel - 1;
  // Rank metadata first: decode embeddings only at floor(i * (total - 1) / intervals).
  const named = db
    .with(ranked)
    .select({
      basis: ranked.basis,
      personId: ranked.personId,
      sample: voiceSamples,
    })
    .from(ranked)
    .innerJoin(voiceSamples, eq(voiceSamples.id, ranked.id))
    .where(
      or(
        lte(ranked.total, pointsPerPersonModel),
        eq(ranked.ordinal, ranked.total),
        sql`cast((${ranked.ordinal} * ${intervals} + ${ranked.total} - 2) / (${ranked.total} - 1) as integer)
        > cast(((${ranked.ordinal} - 1) * ${intervals} + ${ranked.total} - 2) / (${ranked.total} - 1) as integer)`
      )
    )
    .orderBy(sql`${ranked.ordinal}`, voiceSamples.id)
    .all();

  return named;
}

export const jobAssignmentRows = (db: Db, jobId: string) =>
  assignmentRows(db, eq(assignments.jobId, jobId));

export function voiceLabelsIn(db: Db, from: Date, to: Date) {
  return db
    .selectDistinct({ jobId: turns.jobId, speakerLabel: turns.speakerLabel })
    .from(turns)
    .where(and(gte(turns.startAt, from), lt(turns.startAt, to)))
    .all();
}

export function liveConversationsIn(db: Db, from: Date, to: Date) {
  return db
    .select({ id: conversationRows.id })
    .from(conversationRows)
    .where(
      and(
        lt(conversationRows.captureStartedAt, to),
        gt(conversationRows.captureEndedAt, from),
        isNull(conversationRows.retiredAt)
      )
    )
    .all();
}

export function conversationsHoldingJob(db: Db, jobId: string) {
  return db
    .select()
    .from(conversationJobs)
    .where(eq(conversationJobs.jobId, jobId))
    .all();
}

export function clipTurnRefs(
  db: Db,
  voices: { jobId: string; speakerLabel: string }[],
  limit: number
) {
  return db
    .select({ jobId: turnRows.jobId, turnIndex: turnRows.turnIndex })
    .from(turnRows)
    .where(
      and(
        or(
          ...voices.map((v) =>
            and(
              eq(turnRows.jobId, v.jobId),
              eq(turnRows.speakerLabel, v.speakerLabel)
            )
          )
        ),
        // Same own-row exclusion as readOwnTurns, before word ordering and LIMIT.
        ofItsSpeaker(turnRows.jobId, turnRows.turnIndex)
      )
    )
    .orderBy(desc(sql`json_array_length(${turnRows.words})`))
    .limit(limit)
    .all();
}

// Non-expired samples of unnamed, open voices in [since, until) for one model, newest first up to `limit`.
export function openVoiceSamplesIn(
  db: Db,
  [since, until]: [Date, Date],
  model: { modelId: string; modelRevision: string },
  limit = 200
) {
  return db
    .select({ sample: voiceSamples })
    .from(voiceSamples)
    .innerJoin(
      turns,
      and(
        eq(turns.jobId, voiceSamples.jobId),
        eq(turns.turnIndex, voiceSamples.turnIndex)
      )
    )
    .where(
      and(
        gte(turns.startAt, since),
        lt(turns.startAt, until),
        eq(voiceSamples.modelId, model.modelId),
        eq(voiceSamples.modelRevision, model.modelRevision),
        speakerSample,
        sql`not exists (
          select 1 from ${assignments} a
          where a.job_id = ${voiceSamples.jobId}
            and a.speaker_label = ${voiceSamples.speakerLabel}
            and a.turn_index is null
            and (
              a.person_id is not null
              or a.source = 'owner'
              or a.status in ('stranger', 'media')
              or a.mixed = 1
            )
        )`
      )
    )
    .orderBy(desc(turns.startAt), desc(turns.turnIndex))
    .limit(limit)
    .all()
    .map((r) => r.sample);
}
