// Who a speaker sounds like, against the people's profiles: the names a card offers, closest
// first, and whether a name he gave is a recheck.

import { clock, DAY } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";

import type { ProfilesByModel } from "../speakers/index";
import {
  NO_PROFILES,
  profilesWithout,
  RECOGNITION,
  rankPeople,
  readProfiles,
  soundsLikeOf,
  speakerVoice,
} from "../speakers/index";
import {
  liveConversationsIn,
  newestTurns,
  RECENT_TURNS,
  speakerRowsByVoice,
  speakerSamplesByVoice,
  voiceId,
  voiceLabelsIn,
} from "../store/index";

// Whether a speaker he named is a recheck, from its own samples: one model's, against that
// model's profiles without `conversations`. The queue and the voice eval read this.
export function recheckOf(
  samples: Parameters<typeof speakerVoice>[0],
  namedPersonId: string,
  profiles: ProfilesByModel,
  conversations: Set<string>
) {
  const voice = speakerVoice(samples);
  return soundsLikeOf(
    voice.samples.map((s) => s.embedding),
    namedPersonId,
    profilesWithout(profiles.get(voice.model) ?? NO_PROFILES, conversations)
      .people
  );
}

// Everyone, the most like the speaker first, with their likeness and lead; none when it is too short to judge.
// Only an order for his names, so its own conversations count (a recheck judges without them).
export function rankedOf(
  samples: Parameters<typeof speakerVoice>[0],
  profiles: ProfilesByModel
) {
  const voice = speakerVoice(samples);
  return voice.vector
    ? rankPeople(
        voice.vector,
        (profiles.get(voice.model) ?? NO_PROFILES).people
      )
    : [];
}

// Whether a card's voice is likely the person it names by its sound alone (`GET /naming-queue`'s `isLikely`): they are
// the nearest person, at `likelyThreshold` and `margin` ahead of everyone else. One signal among those Life counts.
export function isLikelyOf(
  ranked: ReturnType<typeof rankedOf>,
  personId: string | null
) {
  const [them] = ranked;
  return (
    them?.personId === personId &&
    them.score >= RECOGNITION.likelyThreshold &&
    them.margin >= RECOGNITION.margin
  );
}

// How many people a voice's likeness names.
const LIKENESS_PEOPLE = 2;

// For `GET /speakers/voices`: every speaker label of the jobs with a turn starting in [from, to),
// who answered it, and whom it sounds like. Read-only. Profiles are read once for the whole call
// (every evidence clip: the one costly step); a label is ranked without the exemplars of the
// conversations over the span and of its own samples, so a voice never meets itself.
export function readSpeakerVoices(db: Db, from: Date, to: Date) {
  const labels = voiceLabelsIn(db, from, to).flatMap((t) =>
    t.speakerLabel === null ? [] : [{ jobId: t.jobId, label: t.speakerLabel }]
  );
  if (labels.length === 0) {
    return [];
  }
  const jobIds = [...new Set(labels.map((l) => l.jobId))];
  const rows = speakerRowsByVoice(db, jobIds);
  const samples = speakerSamplesByVoice(db, jobIds);
  // The live conversations over the span (a query per job through `conversation_jobs` took 3 ms each).
  const spans = new Set(liveConversationsIn(db, from, to).map((c) => c.id));
  const profiles = readProfiles(db);
  return labels
    .map(({ jobId, label }) => {
      const key = voiceId(jobId, label);
      const row = rows.get(key);
      const own = samples.get(key) ?? [];
      const voice = speakerVoice(own);
      const without = new Set([...spans, ...own.map((s) => s.conversationId)]);
      const likeness = voice.vector
        ? rankPeople(
            voice.vector,
            profilesWithout(profiles.get(voice.model) ?? NO_PROFILES, without)
              .people
          )
            .filter((p) => p.score >= RECOGNITION.likenessThreshold)
            .slice(0, LIKENESS_PEOPLE)
            .map((p) => ({ personId: p.personId, score: p.score }))
        : [];
      const basis = basisOf(row);
      return {
        basis,
        jobId,
        likeness,
        mixed: row?.mixed === true || Boolean(row?.candidates),
        personId: row?.personId ?? null,
        speakerLabel: label,
        status: row?.status ?? null,
      };
    })
    .sort((a, b) =>
      voiceId(a.jobId, a.speakerLabel).localeCompare(
        voiceId(b.jobId, b.speakerLabel)
      )
    );
}

// Whom each voice of the newest turns sounds like, the nearest first, for the phone's Pendant page
// (reads/latest-turns.ts). Every profile is read for it: in the naming worker, never in a request.
export function readRecentLikeness(db: Db) {
  const now = clock();
  const rows = newestTurns(
    db,
    [new Date(now.getTime() - DAY), now],
    RECENT_TURNS
  );
  const oldest = rows.at(-1);
  return oldest
    ? readSpeakerVoices(db, oldest.startAt, now).flatMap((v) => {
        const [nearest] = v.likeness;
        return nearest
          ? [{ ...nearest, voice: voiceId(v.jobId, v.speakerLabel) }]
          : [];
      })
    : [];
}

// Who named a label: the owner, or the voice server by sound (a person); otherwise nobody.
function basisOf(row: { personId: string | null; source: string } | undefined) {
  if (row?.source === "owner") {
    return "owner" as const;
  }
  return row?.source === "recognized" &&
    row.personId !== null &&
    row.personId !== ""
    ? ("recognized" as const)
    : null;
}
