import { z } from "@hono/zod-openapi";
import type { Db } from "@voice/db";
import { record, switches } from "../store/index";
import type { TranscriptionConfig } from "./config";
import { fetchRealtimeToken } from "./elevenlabs";
import { scribeDisallowed } from "./speech-service";

export const LiveWordsToken = z
  .object({ token: z.string().min(1) })
  .openapi("LiveWordsToken");

export async function liveWordsToken(db: Db, config: TranscriptionConfig) {
  const disallowed = scribeDisallowed(config);
  if (
    switches().dictationHeard !== "instant" ||
    disallowed ||
    !config.ELEVENLABS_API_KEY
  ) {
    return {
      kind: "off" as const,
      message: disallowed ?? "instant dictation is off",
    };
  }
  const response = await fetchRealtimeToken(config);
  const body = response?.ok
    ? LiveWordsToken.safeParse(await response.json().catch(() => null))
    : null;
  if (body?.success) {
    return { kind: "token" as const, token: body.data.token };
  }
  record(db, "live_words.token_failed", {});
  return {
    kind: "failed" as const,
    message: "ElevenLabs gave no live-words token",
  };
}
