import { isMeasuredCopy } from "../core/clock";
import { readSettings, type Settings } from "../core/settings";
import {
  voiceServerMissing,
  writeVoiceServer,
} from "../sources/voice-server/voice-server-call";

// Syncs Life's settings that voice follows (`engine`, `voice.transcriber`, and setup's `language-mode`) to the voice
// server's `PUT /switches` endpoint.

/** Voice's engines: voice follows Life's `engine` when it is one of them. */
const VOICE_ENGINES = new Set<string>(["claude", "codex"]);
/** Voice's language modes, its `transcriber` switch (`apps/voice/apps/server/openapi.json`, `Switches`). */
export const LANGUAGE_MODES = ["scribe", "speech", "local"] as const;

/** Writes `body` to voice's `/switches`, retrying while voice comes up; returns the last error on failure. */
async function writeVoiceSwitches(
  body: Record<string, unknown>,
  { tries = 30, waitMs = 2000 } = {}
): Promise<Error | undefined> {
  for (let n = 1; ; n += 1) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: one try after another
      await writeVoiceServer({
        body,
        method: "PUT",
        path: "/switches",
        timeoutS: 10,
      });
      return undefined;
    } catch (e) {
      if (n >= tries || isMeasuredCopy()) {
        return e as Error;
      }
      await Bun.sleep(waitMs);
    }
  }
}

/**
 * Reconciles voice's `engine` (and any pinned `voice.transcriber`) from `current` settings, best-effort: never throws
 * when voice is not set up or not answering (called after `engine` changes and when voice starts).
 */
export async function reconcileVoiceSwitches(
  current: Settings = readSettings(),
  opts?: { tries?: number; waitMs?: number }
): Promise<boolean> {
  if (voiceServerMissing()) {
    return false;
  }
  const engine = current.engine ?? "claude";
  const body: Record<string, unknown> = {
    ...(VOICE_ENGINES.has(engine) && { engine }),
    ...(current.voice?.transcriber && {
      transcriber: current.voice.transcriber,
    }),
  };
  return (
    Object.keys(body).length > 0 &&
    (await writeVoiceSwitches(body, opts)) === undefined
  );
}

/** Setup's languages, into voice's own switch through its REST contract; voice has just started, so it retries briefly. */
export async function setLanguageMode(mode: string) {
  const err = await writeVoiceSwitches({ transcriber: mode });
  if (err) {
    console.error(`voice: ${err.message}`);
    return 1;
  }
  console.log(`voice: language mode ${mode}`);
  return 0;
}
