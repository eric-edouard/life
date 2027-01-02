// Whose voice each turn of a live clip is, checked on this computer alone. Shared by every ask spoken near the pendant.
import type { Db } from "@voice/db";

import type { ProfilesByModel } from "../../speakers/index";
import {
  IDENTITY_SAMPLE_RATE,
  isClearlyNotOwner,
  ownerTurnOf,
  RECOGNITION,
} from "../../speakers/index";
import { modelKey, record } from "../../store/index";
import type {
  Embedding,
  IdentityConfig,
  TranscriptionConfig,
} from "../../transcribe/index";
import {
  effectiveTranscriber,
  isSpeechServiceTranscribing,
  warmSpeechService,
} from "../../transcribe/index";

/** How far before `from` a quiet range still holds the audio: the preview's own slack (`SPAN_SLACK_MS`). */
export const QUIET_SLACK_MS = 1000;

/** Minimum 16 kHz samples for `cleanClipRange` on a live ask (1.5 s, `RECOGNITION.minTurnSeconds`). */
export const MIN_CLEAN_SAMPLES = Math.round(
  RECOGNITION.minTurnSeconds * IDENTITY_SAMPLE_RATE
);

/** Minimum 16 kHz samples strictly for a wake-marked greeting turn (1.0 s, matching `excerpts.ts` `WAKE_EXCERPT`). */
export const WAKE_MIN_CLEAN_SAMPLES = Math.round(1 * IDENTITY_SAMPLE_RATE);

export interface CandidateSample {
  range: [number, number];
  turnIndex: number;
}

/** Whether this computer can check whose words they are: its own speech service hears words, and he chose it over MAI. */
export const isVoiceCheckLocal = (
  config: IdentityConfig & TranscriptionConfig
): boolean =>
  effectiveTranscriber(config) !== "mai" && isSpeechServiceTranscribing(config);

/**
 * Loads the models a check uses while he still talks. Unloaded after 5 idle minutes, they would
 * else load once he stops, inside the few seconds his phone waits for the verdict. Logs how long it took.
 */
export async function warmVoiceCheck({
  config,
  db,
}: {
  config: IdentityConfig & TranscriptionConfig;
  db: Db;
}): Promise<void> {
  if (!isVoiceCheckLocal(config)) {
    return;
  }
  const start = performance.now();
  const said = await warmSpeechService(config);
  record(db, "hey_life.warmed", {
    ...("error" in said && { error: said.error }),
    ms: Math.round(performance.now() - start),
  });
}

/** The sampled turns by whose voice they are. A sampled turn in neither set is unsure. */
export interface TurnVoices {
  embeddedTurns: Set<number>;
  othersTurns: Set<number>;
  ownerTurns: Set<number>;
}

export function turnVoicesOf(
  candidates: readonly CandidateSample[],
  embeddings: readonly (Embedding | null)[],
  profiles: ProfilesByModel
): TurnVoices | { why: "no_clean_sample" | "no_profile" } {
  const present = embeddings.filter((e): e is Embedding => e !== null);
  if (present.length === 0) {
    return { why: "no_clean_sample" };
  }
  const models = new Set(present.map(modelKey));
  const [model] = models;
  const voices = model === undefined ? undefined : profiles.get(model);
  if (models.size !== 1 || voices?.people.some((p) => p.isOwner) !== true) {
    return { why: "no_profile" };
  }
  const embeddedTurns = new Set<number>();
  const ownerTurns = new Set<number>();
  const othersTurns = new Set<number>();
  for (const [i, candidate] of candidates.entries()) {
    const e = embeddings[i];
    if (e !== null && e !== undefined) {
      embeddedTurns.add(candidate.turnIndex);
      if (ownerTurnOf(e.embedding, e.durationSeconds, voices) !== null) {
        ownerTurns.add(candidate.turnIndex);
      } else if (isClearlyNotOwner(e.embedding, voices)) {
        othersTurns.add(candidate.turnIndex);
      }
    }
  }
  return { embeddedTurns, othersTurns, ownerTurns };
}
