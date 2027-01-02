// Voice profiles: each person's evidence and the strangers' references, per model, and how a
// speaker's samples match them (decide.ts).
import type { Db } from "@voice/db";
import {
  speakerAssignments as assignments,
  ownerVoice,
  people,
  voiceProfiles,
  voiceSamples,
} from "@voice/db/schema";
import { and, eq, gte, isNull, or, sql } from "drizzle-orm";

import type { Vector } from "../../shared/index";
import { logChange } from "../housekeeping/change-log";
import { coveredByRow, speakerSample } from "./assignments";

const profileCacheConnections = new WeakSet<Db>();

const isInTransaction = (db: Db): boolean => {
  if (!("$client" in db)) {
    return true;
  }
  const { $client } = db;
  return (
    typeof $client === "object" &&
    $client !== null &&
    "inTransaction" in $client &&
    $client.inTransaction === true
  );
};

// Connection-scoped temp triggers bump a version counter on every profile-input write (including
// in-place updates and deletes outside change_log). Combined with PRAGMA data_version, cross-
// connection writes also invalidate; open transactions and read-only connections bypass caching.
const PROFILE_CACHE_SETUP = [
  "create temp table if not exists _profile_cache_version (id integer primary key check (id = 1), v integer not null)",
  "insert or ignore into _profile_cache_version (id, v) values (1, 0)",
  ...[
    ["people", "insert"],
    ["people", "update"],
    ["people", "delete"],
    ["owner_voice", "insert"],
    ["owner_voice", "update"],
    ["owner_voice", "delete"],
    ["voice_profiles", "insert"],
    ["voice_profiles", "update"],
    ["voice_profiles", "delete"],
    ["speaker_assignments", "insert"],
    ["speaker_assignments", "update"],
    ["speaker_assignments", "delete"],
    ["voice_samples", "update"],
    ["voice_samples", "delete"],
  ].map(
    ([table, op]) =>
      `create temp trigger if not exists _profile_cache_${table}_${op} after ${op} on ${table} begin update temp._profile_cache_version set v = v + 1 where id = 1; end`
  ),
  "create temp trigger if not exists _profile_cache_voice_samples_stranger_insert after insert on voice_samples when exists (select 1 from speaker_assignments where source = 'owner' and status = 'unknown' and candidates is null and job_id = new.job_id) begin update temp._profile_cache_version set v = v + 1 where id = 1; end",
  "create temp trigger if not exists _profile_cache_change_log_person after insert on change_log when new.kind = 'person' begin update temp._profile_cache_version set v = v + 1 where id = 1; end",
];

export function profileCacheToken(db: Db): string | null {
  if (isInTransaction(db)) {
    return null;
  }
  try {
    if (!profileCacheConnections.has(db)) {
      for (const stmt of PROFILE_CACHE_SETUP) {
        db.run(sql.raw(stmt));
      }
      profileCacheConnections.add(db);
    }
    const [row] = db.all<{ v: number }>(
      sql`select v from temp._profile_cache_version where id = 1`
    );
    const [dv] = db.all<{ data_version: number }>(sql`pragma data_version`);
    if (row === undefined || dv === undefined) {
      return null;
    }
    return `${dv.data_version}:${row.v}`;
  } catch {
    // Read-only connections or databases without temp write access cleanly skip caching.
    profileCacheConnections.delete(db);
    return null;
  }
}

export interface EvidenceRow {
  conversationId: string;
  durationSeconds: number;
  embedding: Vector;
  isOwner: boolean;
  modelId: string;
  modelRevision: string;
  personId: string;
  sampleId: string;
}

export type Clip = Pick<
  EvidenceRow,
  | "conversationId"
  | "durationSeconds"
  | "embedding"
  | "modelId"
  | "modelRevision"
>;

// The evidence that counts, one row per clip: its voice and whose it is.
const transcriptEvidence = (db: Db) =>
  db
    .select({
      conversationId: voiceSamples.conversationId,
      durationSeconds: voiceSamples.durationSeconds,
      embedding: voiceSamples.embedding,
      isOwner: people.isOwner,
      modelId: voiceSamples.modelId,
      modelRevision: voiceSamples.modelRevision,
      personId: voiceProfiles.personId,
      sampleId: voiceSamples.id,
    })
    .from(voiceProfiles)
    .innerJoin(voiceSamples, eq(voiceSamples.id, voiceProfiles.sampleId))
    .innerJoin(people, eq(people.id, voiceProfiles.personId));

// isRejected's owner unknown subset supplies negative references; media is expired instead.
export const strangerRows = (db: Db): Clip[] =>
  db
    .select({
      conversationId: voiceSamples.conversationId,
      durationSeconds: voiceSamples.durationSeconds,
      embedding: voiceSamples.embedding,
      modelId: voiceSamples.modelId,
      modelRevision: voiceSamples.modelRevision,
    })
    .from(voiceSamples)
    .innerJoin(
      assignments,
      and(
        coveredByRow,
        eq(assignments.source, "owner"),
        eq(assignments.status, "unknown"),
        isNull(assignments.candidates)
      )
    )
    .all();

export const samplesOf = (
  db: Db,
  voices: { jobId: string; speakerLabel: string }[]
) =>
  voices.length === 0
    ? []
    : db
        .select()
        .from(voiceSamples)
        .where(
          and(
            speakerSample,
            or(
              ...voices.map((v) =>
                and(
                  eq(voiceSamples.jobId, v.jobId),
                  eq(voiceSamples.speakerLabel, v.speakerLabel)
                )
              )
            )
          )
        )
        .all();

// A normal job/turn change affects its own samples/cards. Only owner evidence (including the
// stranger references), retained profiles or a person change can affect every voice's match.
export function profileInputsChanged(db: Db, since: number) {
  const [row] =
    db.all(sql`select 1 from change_log l where l.seq > ${since} and (
    l.kind = 'person' or (l.kind in ('job','assignment','turn') and exists (
      select 1 from speaker_assignments a where a.source = 'owner' and a.job_id =
        case when l.kind = 'turn' then substr(l.ref, 1, instr(l.ref, ':') - 1) else l.ref end
    )) or (l.kind in ('job','assignment','turn') and exists (
      select 1 from voice_profiles p join voice_samples s on s.id = p.sample_id where s.job_id =
        case when l.kind = 'turn' then substr(l.ref, 1, instr(l.ref, ':') - 1) else l.ref end
    ))) limit 1`);
  return row !== undefined;
}

// Setup is one independent exemplar. Its id groups it without inventing a conversation row.
export function evidenceRows(db: Db): EvidenceRow[] {
  const setup = db
    .select()
    .from(ownerVoice)
    .innerJoin(
      people,
      and(eq(ownerVoice.personId, people.id), eq(people.isOwner, true))
    )
    .all();
  return [
    ...transcriptEvidence(db).all(),
    ...setup.map(({ owner_voice: row }) => ({
      ...row,
      conversationId: row.id,
      sampleId: row.id,
      isOwner: true,
    })),
  ];
}

export const readOwnerIds = (db: Db) =>
  db
    .select({ id: people.id })
    .from(people)
    .where(eq(people.isOwner, true))
    .limit(2)
    .all()
    .map((r) => r.id);

export function ensureOwnerPerson(tx: Db, personId?: string) {
  if (personId !== undefined && personId !== "") {
    return personId;
  }
  const created = tx
    .insert(people)
    .values({ isOwner: true, name: "Me" })
    .returning()
    .get();
  logChange(tx, "person", created.id);
  return created.id;
}

// Status needs only one current reference and the exemplar count, never decode an entire history of embeddings.
export function readOwnerEvidence(
  db: Db,
  model: Pick<Clip, "modelId" | "modelRevision">,
  minimum: number
) {
  const owners = readOwnerIds(db);
  if (owners.length > 1) {
    return null;
  }
  const personId = owners[0];
  if (personId === undefined || personId === "") {
    return { exemplars: 0, personId, reference: undefined };
  }
  const setupRows = db
    .select()
    .from(ownerVoice)
    .where(
      and(
        eq(ownerVoice.personId, personId),
        eq(ownerVoice.modelId, model.modelId),
        eq(ownerVoice.modelRevision, model.modelRevision)
      )
    )
    .all();
  const transcriptConversations = db
    .selectDistinct({ conversationId: voiceSamples.conversationId })
    .from(voiceProfiles)
    .innerJoin(voiceSamples, eq(voiceSamples.id, voiceProfiles.sampleId))
    .where(
      and(
        eq(voiceProfiles.personId, personId),
        eq(voiceSamples.modelId, model.modelId),
        eq(voiceSamples.modelRevision, model.modelRevision),
        gte(voiceSamples.durationSeconds, minimum)
      )
    )
    .all();
  const reference =
    setupRows[0] ??
    transcriptEvidence(db)
      .where(
        and(
          eq(voiceProfiles.personId, personId),
          eq(voiceSamples.modelId, model.modelId),
          eq(voiceSamples.modelRevision, model.modelRevision),
          gte(voiceSamples.durationSeconds, minimum)
        )
      )
      .limit(1)
      .get();
  const exemplars = new Set([
    ...setupRows
      .filter((row) => row.durationSeconds >= minimum)
      .map((row) => row.id),
    ...transcriptConversations.map((row) => row.conversationId),
  ]).size;
  return { exemplars, personId, reference };
}

export function saveOwnerVoice(
  tx: Db,
  personId: string | undefined,
  clip: Omit<Clip, "conversationId">
) {
  const id =
    personId ??
    tx.insert(people).values({ isOwner: true, name: "Me" }).returning().get()
      .id;
  tx.insert(ownerVoice)
    .values({ ...clip, personId: id })
    .run();
  logChange(tx, "person", id);
  return id;
}
