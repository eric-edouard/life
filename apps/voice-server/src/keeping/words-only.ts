// Lets the audio go of what only the words are kept of (docs/plans/2026-12-28-recording-privacy.md, D10): once the job is
// transcribed and its voices were read, or after 7 days whatever stopped that, so a fault never keeps it for good. Until then
// it is in the holding store, which no backup reads.
import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";

import { cutOggOpus, oggOpusSeconds } from "../cut/index";
import { RECOGNITION, sampleRange } from "../speakers/index";
import type { AudioStore, PersonClip } from "../store/index";
import {
  everKeptWordsOnly,
  forgetJobAudio,
  jobsWithHeldAudio,
  loadTranscript,
  nearbyAssignmentSamples,
  record,
  reportError,
} from "../store/index";

const GIVE_UP_MS = 7 * 86_400_000;
const CLIP_SECONDS = 10;

// The longest clean turn of each person surely in a job (the owner's answers and direct matches, as nearby naming takes
// them), up to 10 seconds of it.
function clipsOf(db: Db, jobId: string, audio: Uint8Array): PersonClip[] {
  const parsed = loadTranscript(db, jobId)?.parsed;
  const samples = nearbyAssignmentSamples(
    db,
    [jobId],
    RECOGNITION.nearbyReference,
    RECOGNITION.margin
  );
  return [
    ...Map.groupBy(samples, ({ assignment }) => assignment.personId),
  ].flatMap(([personId, own]) => {
    const [best] = own
      .map(({ sample }) => sample)
      .toSorted((a, b) => b.durationSeconds - a.durationSeconds);
    const range = parsed && best && sampleRange(parsed, best.turnIndex);
    if (personId === null || !range) {
      return [];
    }
    const [start, end] = range;
    const cut = cutOggOpus(audio, [
      [start, Math.min(end, start + CLIP_SECONDS)],
    ]);
    const durationSeconds = cut && oggOpusSeconds(cut.audio);
    return cut && durationSeconds !== null
      ? [
          {
            audio: cut.audio,
            durationSeconds,
            // The whole turn's, as it was read.
            embeddings: [best.embedding],
            modelId: best.modelId,
            modelRevision: best.modelRevision,
            personId,
          },
        ]
      : [];
  });
}

/** One round over the audio that waits. `isListening`: whether voices are read here at all. */
export async function letGoOfHeardAudio(
  db: Db,
  audio: AudioStore,
  isListening: boolean
) {
  if (!everKeptWordsOnly()) {
    return;
  }
  for (const { createdAt, id, key, state, voicesReadAt } of jobsWithHeldAudio(
    db
  )) {
    const isHeard =
      state === "completed" && (voicesReadAt !== null || !isListening);
    const isOver = clock().getTime() - createdAt.getTime() >= GIVE_UP_MS;
    // One being sent settles first.
    if (key === null || state === "submitted" || !(isHeard || isOver)) {
      continue;
    }
    const bytes = await audio.get(key).catch((error: unknown) => {
      reportError(db, "words only audio read", error);
      return null;
    });
    forgetJobAudio(db, { id, key }, bytes ? clipsOf(db, id, bytes) : []);
    // One that fails is swept later (store/holding-sweep.ts).
    await audio
      .delete(key)
      .catch((error: unknown) =>
        reportError(db, "words only audio delete", error)
      );
    record(db, "audio.let_go", { job: id, ok: isHeard });
  }
}
