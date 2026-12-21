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

import type { Vector } from "../shared/index";
import { coveredByRow, speakerSample } from "./assignments";
import { logChange } from "./change-log";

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

const isSameOwnerClip = (
  a: Pick<Clip, "durationSeconds" | "embedding">,
  b: Pick<Clip, "durationSeconds" | "embedding">
) =>
  Math.abs(a.durationSeconds - b.durationSeconds) < 1e-3 &&
  a.embedding.length === b.embedding.length &&
  a.embedding.every(
    (value, i) => Math.abs(value - (b.embedding[i] ?? 0)) < 1e-5
  );

export function saveOwnerVoice(
  tx: Db,
  personId: string | undefined,
  clip: Omit<Clip, "conversationId">
) {
  const id =
    personId ??
    tx.insert(people).values({ isOwner: true, name: "Me" }).returning().get()
      .id;
  const existing = tx
    .select({
      durationSeconds: ownerVoice.durationSeconds,
      embedding: ownerVoice.embedding,
    })
    .from(ownerVoice)
    .where(
      and(
        eq(ownerVoice.personId, id),
        eq(ownerVoice.modelId, clip.modelId),
        eq(ownerVoice.modelRevision, clip.modelRevision)
      )
    )
    .all();
  if (existing.some((row) => isSameOwnerClip(row, clip))) {
    return { added: false, personId: id };
  }
  tx.insert(ownerVoice)
    .values({ ...clip, personId: id })
    .run();
  logChange(tx, "person", id);
  return { added: true, personId: id };
}
