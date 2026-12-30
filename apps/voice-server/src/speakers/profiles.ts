import { dotOf } from "@life/server/src/core/embedder";
import type { Db } from "@voice/db";
import type { Candidates } from "@voice/db/schema";

import type { Clip, EvidenceRow, Sample } from "../store/index";
import {
  evidenceRows,
  modelKey,
  profileCacheToken,
  samplesOf,
  strangerRows,
  voiceId,
} from "../store/index";
import type { Profiles } from "./decide";
import { centroid, decide, exemplarsOf, likeness, NO_PROFILES } from "./decide";
import { RECOGNITION } from "./recognition";

// What recognition reads of a sample.
export type VoiceSample = Pick<
  Sample,
  "durationSeconds" | "embedding" | "modelId" | "modelRevision" | "turnIndex"
>;

// Per-model profiles from each person's evidence and the strangers' references.
// Once the owner has at least one >=3 s sample for a model, their confirmed >=1.5 s clips count too.
export function weighProfiles(
  rows: EvidenceRow[],
  strangers: Clip[]
): ProfilesByModel {
  const establishedOwners = new Set(
    rows
      .filter(
        (r) => r.isOwner && r.durationSeconds >= RECOGNITION.minEvidenceSeconds
      )
      .map((r) => `${modelKey(r)}\0${r.personId}`)
  );
  const known = Map.groupBy(
    rows.filter(
      (r) =>
        r.durationSeconds >= RECOGNITION.minEvidenceSeconds ||
        (r.isOwner &&
          r.durationSeconds >= RECOGNITION.minTurnSeconds &&
          establishedOwners.has(`${modelKey(r)}\0${r.personId}`))
    ),
    modelKey
  );
  const unknown = Map.groupBy(
    strangers.filter(
      (r) => r.durationSeconds >= RECOGNITION.minEvidenceSeconds
    ),
    modelKey
  );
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

// Distinct people whose profile centroids are at least `threshold` alike, deduplicated across models (owner first).
export function closeProfilePairs(
  profiles: ProfilesByModel,
  threshold = RECOGNITION.samePersonThreshold
) {
  const best = new Map<
    string,
    { fromPersonId: string; intoPersonId: string; score: number }
  >();
  for (const model of profiles.values()) {
    const centroids = model.people.map((p) => ({
      isOwner: p.isOwner,
      personId: p.personId,
      vector: centroid(p.exemplars),
    }));
    for (let i = 0; i < centroids.length; i += 1) {
      const a = centroids[i];
      if (!a) {
        continue;
      }
      for (let j = i + 1; j < centroids.length; j += 1) {
        const b = centroids[j];
        if (!b || a.personId === b.personId) {
          continue;
        }
        const score = dotOf(a.vector, b.vector);
        if (score < threshold) {
          continue;
        }
        const [into, from] =
          a.isOwner || (!b.isOwner && a.personId < b.personId)
            ? [a, b]
            : [b, a];
        const key = `${into.personId}:${from.personId}`;
        const prev = best.get(key);
        if (!prev || score > prev.score) {
          best.set(key, {
            fromPersonId: from.personId,
            intoPersonId: into.personId,
            score,
          });
        }
      }
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score);
}

const cachedProfilesByDb = new WeakMap<
  Db,
  { profiles: ProfilesByModel; token: string }
>();

export const readProfiles = (db: Db): ProfilesByModel => {
  const token = profileCacheToken(db);
  if (token !== null) {
    const hit = cachedProfilesByDb.get(db);
    if (hit?.token === token) {
      return hit.profiles;
    }
  }
  const profiles = weighProfiles(evidenceRows(db), strangerRows(db));
  if (token !== null) {
    cachedProfilesByDb.set(db, { profiles, token });
  }
  return profiles;
};

// One queue build shares decoded samples and profiles between suggestions, clips and projection.
export function readSpeakerProfiles(db: Db, profiles = readProfiles(db)) {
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

const majorityModelOf = (
  speakerSamples: VoiceSample[]
): [string, VoiceSample[]] | undefined => {
  let best: [string, VoiceSample[]] | undefined;
  let bestSeconds = -1;
  for (const entry of Map.groupBy(speakerSamples, modelKey)) {
    const seconds = entry[1].reduce((sum, s) => sum + s.durationSeconds, 0);
    if (
      !best ||
      seconds > bestSeconds ||
      (seconds === bestSeconds && entry[1].length > best[1].length)
    ) {
      best = entry;
      bestSeconds = seconds;
    }
  }
  return best;
};

// One model's samples (the model with the most clean speech) and their centroid once clean speech reaches minSpeakerSeconds.
export function speakerVoice(speakerSamples: VoiceSample[]) {
  const picked = majorityModelOf(speakerSamples);
  const model = picked?.[0] ?? "";
  const samples = picked?.[1] ?? [];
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
