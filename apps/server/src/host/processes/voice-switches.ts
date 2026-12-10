import { isMeasuredCopy } from "../../core/clock";
import type { Settings } from "../../core/settings";
import { settings } from "../../core/settings";
import { readOwnerLanguages } from "../../memory/identity/languages";
import { readEngine } from "../../models/llm";
import {
  voiceServerMissing,
  writeVoiceServer,
} from "../../sources/voice-server/voice-server-call";
import { automaticLanguageModeOf } from "../setup/computer";

// Syncs Life's settings that voice follows (`engine`, `voice.transcriber`, and owner languages) to the voice
// server's `PUT /switches` endpoint.

/** Voice's engines: voice follows Life's `engine` when it is one of them. */
const VOICE_ENGINES = new Set<string>(["claude", "codex"]);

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
 * Reconciles voice's `engine` and the pinned or automatic transcriber from `current` settings, best-effort: never throws
 * when voice is not set up or not answering (called after `engine` changes and when voice starts).
 */
export async function reconcileVoiceSwitches(
  current: Settings = settings(),
  opts?: { tries?: number; waitMs?: number }
): Promise<boolean> {
  if (voiceServerMissing()) {
    return false;
  }
  const engine = readEngine(current);
  const languages = readOwnerLanguages();
  const transcriber =
    current.voice?.transcriber ??
    (languages?.length ? automaticLanguageModeOf(languages) : undefined);
  const body: Record<string, unknown> = {
    ...(VOICE_ENGINES.has(engine) && { engine }),
    ...(transcriber && { transcriber }),
  };
  return (
    Object.keys(body).length > 0 &&
    (await writeVoiceSwitches(body, opts)) === undefined
  );
}
