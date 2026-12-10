// Voice profiles: each person's evidence and the strangers' references, per model, and how a
// speaker's samples match them (decide.ts).
import type { Db } from "@voice/db";
import {
  speakerAssignments as assignments,
  type Candidates,
  people,
  voiceProfiles,
  voiceSamples,
} from "@voice/db/schema";
import { and, eq, isNull, or } from "drizzle-orm";
import {
  centroid,
  decide,
  exemplarsOf,
  likeness,
  NO_PROFILES,
  type Profiles,
} from "../shared/decide";
import { RECOGNITION } from "../shared/recognition";
import type { Vector } from "../shared/voice-vectors";
import { coveredByRow, speakerSample, voiceId } from "./assignments";
import { modelKey, type Sample } from "./samples";

// What recognition reads of a sample.
type VoiceSample = Pick<
  Sample,
  "durationSeconds" | "embedding" | "modelId" | "modelRevision" | "turnIndex"
>;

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

type Clip = Pick<
  EvidenceRow,
  | "conversationId"
  | "durationSeconds"
  | "embedding"
  | "modelId"
  | "modelRevision"
>;

// Per-model profiles from each person's evidence and the strangers' references.
export function weighProfiles(
  rows: EvidenceRow[],
  strangers: Clip[]
): ProfilesByModel {
  const byModel = <T extends Clip>(clips: T[]) =>
    Map.groupBy(
      clips.filter((r) => r.durationSeconds >= RECOGNITION.minEvidenceSeconds),
      modelKey
    );
  const known = byModel(rows);
  const unknown = byModel(strangers);
  return new Map(
    [...new Set([...known.keys(), ...unknown.keys()])].map((model) => {
      const references = exemplarsOf(unknown.get(model) ?? []);
      return [
        model,
        {
          people: [
            ...Map.groupBy(known.get(model) ?? [], (r) => r.personId).values(),
          ].map((clips) => ({
            ...exemplarsOf(clips),
            isOwner: clips[0]?.isOwner ?? false,
            personId: clips[0]?.personId ?? "",
          })),
          strangerConversations: references.conversations,
          strangers: references.exemplars,
        },
      ] as const;
    })
  );
}
export type ProfilesByModel = Map<string, Profiles>;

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

export const readProfiles = (db: Db): ProfilesByModel =>
  weighProfiles(evidenceRows(db), strangerRows(db));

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

const samplesOf = (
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

// One queue build shares decoded samples and profiles between suggestions, clips and projection.
export function readSpeakerProfiles(db: Db) {
  const profiles = readProfiles(db);
  const kept = new Map<string, Sample[]>();
  const samples = (voices: { jobId: string; speakerLabel: string }[]) => {
    const missing = voices.filter(
      (v) => !kept.has(voiceId(v.jobId, v.speakerLabel))
    );
    const found = Map.groupBy(samplesOf(db, missing), (s) =>
      voiceId(s.jobId, s.speakerLabel)
    );
    for (const v of missing) {
      const key = voiceId(v.jobId, v.speakerLabel);
      kept.set(key, found.get(key) ?? []);
    }
    return [
      ...new Set(voices.map((v) => kept.get(voiceId(v.jobId, v.speakerLabel)))),
    ].flatMap((rows) => rows ?? []);
  };
  return {
    match: (voices: { jobId: string; speakerLabel: string }[]) =>
      match(samples(voices), profiles).personId,
    profiles,
    rank(
      voices: { jobId: string; speakerLabel: string }[],
      personId: string | null
    ) {
      const [model] = [...Map.groupBy(samples(voices), modelKey)].sort(
        (a, b) => b[1].length - a[1].length
      );
      if (!model) {
        return [];
      }
      const [key, same] = model;
      const exemplars = (profiles.get(key) ?? NO_PROFILES).people.find(
        (p) => p.personId === personId
      )?.exemplars ?? [centroid(same.map((s) => s.embedding))];
      return same
        .map((sample) => ({
          sample,
          score: likeness(sample.embedding, exemplars),
        }))
        .sort((a, b) => b.score - a.score);
    },
    samples,
  };
}

// One model's samples and their centroid once clean speech reaches minSpeakerSeconds.
export function speakerVoice(speakerSamples: VoiceSample[]) {
  const model = speakerSamples[0] ? modelKey(speakerSamples[0]) : "";
  const samples = speakerSamples.filter((s) => modelKey(s) === model);
  const seconds = samples.reduce((sum, s) => sum + s.durationSeconds, 0);
  const vector =
    samples.length > 0 && seconds >= RECOGNITION.minSpeakerSeconds
      ? centroid(samples.map((s) => s.embedding))
      : null;
  return { model, samples, vector };
}

// Who a speaker is, and its turns that are someone else's (decide.ts `decide`), from its
// samples of one model.
export function match(
  speakerSamples: VoiceSample[],
  profiles: ProfilesByModel,
  candidates?: Candidates | null
) {
  const voice = speakerVoice(speakerSamples);
  return {
    ...decide(voice, profiles.get(voice.model) ?? NO_PROFILES, candidates),
    model: voice.vector ? voice.model : null,
  };
}
