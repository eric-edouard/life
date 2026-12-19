// Voice profiles: each person's evidence and the strangers' references, per model, and how a
// speaker's samples match them (decide.ts).
import type { Db } from "@voice/db";
import {
  speakerAssignments as assignments,
  people,
  voiceProfiles,
  voiceSamples,
} from "@voice/db/schema";
import { and, eq, isNull, or, sql } from "drizzle-orm";

import type { Vector } from "../shared/index";
import { coveredByRow, speakerSample } from "./assignments";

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
export const evidenceRows = (db: Db) =>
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
    .innerJoin(people, eq(people.id, voiceProfiles.personId))
    .all();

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
