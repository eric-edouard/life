import { z } from "zod";

import { isTimeZone } from "../core/time-zone";
import { call, voiceServerMissing } from "./voice-server-call";

const looseString = () => z.string().nullish();

/** The owner's voice-server switches (`GET /switches`, `PUT /switches`, `LiveStatus.switches`). */
export const VoiceSwitches = z.object({
  ai: z.boolean(),
  engine: z.enum(["claude", "codex", "openrouter"]),
  heyLife: z.boolean(),
  heyLifeCheck: z.enum(["wake", "everything"]),
  heyLifeTranscriber: z.enum(["local", "mai"]),
  openAppAfterMinutes: z.int().min(0).max(1440),
  transcriber: z.enum(["local", "hybrid", "mai"]),
  transcription: z.boolean(),
});

/** The owner's voice-server keyterms (`GET /vocabulary`, `PUT /vocabulary`). */
export const VoiceVocabulary = z.object({
  terms: z.array(z.string()),
});

/** What Life reads of the voice server's `GET /status/live`: the Pendant and the phones as last reported, every field may be absent or null. */
export const VoiceServerStatus = z.object({
  pendant: z
    .object({
      batteryPercent: z.number().nullish(),
      connection: looseString(),
      knownAt: looseString(),
      recording: looseString(),
      recordingKnownAt: looseString(),
    })
    .nullish(),
  // Each phone's own newest report, newest first.
  phoneHeartbeats: z
    .array(
      z.object({
        backlog: z.object({ pages: z.number().nullish() }).nullish(),
        build: z
          .object({
            appBuild: looseString(),
            device: looseString(),
            executableUUID: looseString(),
          })
          .nullish(),
        focus: z.boolean().nullish(),
        observedAt: looseString(),
        onCall: z.boolean().nullish(),
        timeZone: looseString(),
        // Why speech may be late, as the phone reported it (counts and codes only): passed on as data, judged by the reader.
        uploads: z
          .object({
            failedJobs: z.number().nullish(),
            failing: z.boolean().nullish(),
            heardThrough: looseString(),
            heavyWorkAllowed: z.boolean().nullish(),
            lastErrorStatus: z.number().nullish(),
            storedThrough: looseString(),
            unsentSeconds: z.number().nullish(),
          })
          .nullish(),
      })
    )
    .nullish(),
  // The build each phone runs, and since when.
  phones: z
    .array(
      z.object({
        build: looseString(),
        model: looseString(),
        runningSince: looseString(),
        seenAt: looseString(),
      })
    )
    .nullish(),
});
export const readVoiceServerStatus = async () =>
  VoiceServerStatus.parse(await call("/status/live", { timeoutS: 15 }));

/**
 * The phone's zone, from its newest heartbeat; null when the voice server is not set up or that heartbeat names no zone Intl
 * knows. Throws when the voice server can't be read, or gives no heartbeats at all (another build's, mid-update).
 */
export async function readPhoneZone() {
  if (voiceServerMissing() !== undefined) {
    return null;
  }
  const { phoneHeartbeats } = await readVoiceServerStatus();
  if (!phoneHeartbeats) {
    throw new Error("The voice server gave no phone heartbeats");
  }
  const [beat] = phoneHeartbeats;
  return beat?.timeZone !== undefined &&
    beat.timeZone !== null &&
    beat.timeZone !== "" &&
    isTimeZone(beat.timeZone)
    ? beat.timeZone
    : null;
}
