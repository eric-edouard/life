import { z } from "zod";
import { isTimeZone } from "../../core/time-zone";
import { call, voiceServerMissing } from "./voice-server-call";

/** What Life reads of the voice server's `GET /status/live`: the Pendant and the phone as last reported, every field may be absent or null (untyped in the contract). */
export const VoiceServerStatus = z.object({
  pendant: z
    .object({
      batteryPercent: z.number().nullish(),
      connection: z.string().nullish(),
      knownAt: z.string().nullish(),
      recording: z.string().nullish(),
      recordingKnownAt: z.string().nullish(),
    })
    .nullish(),
  phoneHeartbeat: z
    .object({
      backlog: z.object({ pages: z.number().nullish() }).nullish(),
      build: z.object({ executableUUID: z.string().nullish() }).nullish(),
      focus: z.boolean().nullish(),
      observedAt: z.string().nullish(),
      onCall: z.boolean().nullish(),
      timeZone: z.string().nullish(),
    })
    .nullish(),
});
export const readVoiceServerStatus = async () =>
  VoiceServerStatus.parse(await call("/status/live", { timeoutS: 15 }));

/**
 * The phone's zone, from its newest heartbeat; null when the voice server is not set up or that heartbeat names no zone Intl
 * knows. Throws when the voice server can't be read.
 */
export async function readPhoneZone() {
  if (voiceServerMissing()) {
    return null;
  }
  const beat = (await readVoiceServerStatus()).phoneHeartbeat;
  return beat?.timeZone && isTimeZone(beat.timeZone) ? beat.timeZone : null;
}
