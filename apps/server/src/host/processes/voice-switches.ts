import { isMeasuredCopy } from "../../core/clock";
import type { Settings } from "../../core/settings";
import { settings } from "../../core/settings";
import { thrownErrorOf } from "../../core/thrown-error";
import { readEngine } from "../../models/llm";
import {
  voiceServerMissing,
  writeVoiceServer,
} from "../../voice-server/voice-server-call";
import { effectiveVoiceTranscriberOf } from "../platform/computer";

// Syncs Life's settings that voice follows (`engine`, explicit `voice.transcriber` and `voice.heyLifeTranscriber`) to the voice server's
// `PUT /switches` endpoint. Never infers cloud transcription from languages, legacy values, or credentials.

/** Voice's engines: voice follows Life's `engine` when it is one of them. */
const VOICE_ENGINES = new Set<string>(["claude", "codex", "openrouter"]);

/** Writes `body` to voice's `/switches`, retrying while voice comes up; returns the last error on failure. */
async function writeVoiceSwitches(
  body: Record<string, unknown>,
  { tries = 30, waitMs = 2000 } = {}
): Promise<Error | undefined> {
  for (let n = 1; ; n += 1) {
    try {
      await writeVoiceServer({
        body,
        method: "PUT",
        path: "/switches",
        timeoutS: 10,
      });
      return undefined;
    } catch (e) {
      if (n >= tries || isMeasuredCopy()) {
        return thrownErrorOf(e);
      }
      await Bun.sleep(waitMs);
    }
  }
}

/**
 * Reconciles voice's `engine` and effective `transcriber` switch from `current` settings, best-effort: never throws
 * when voice is not set up or not answering (called after `engine` changes and when voice starts). Unset or legacy
 * `voice.transcriber` always reconciles to `local`, never cloud.
 */
export async function reconcileVoiceSwitches(
  current: Settings = settings(),
  opts?: { capable?: boolean; tries?: number; waitMs?: number }
): Promise<boolean> {
  if (voiceServerMissing() !== undefined) {
    return false;
  }
  const engine = readEngine(current);
  const transcriber = effectiveVoiceTranscriberOf(
    current.voice?.transcriber,
    opts?.capable
  );
  const body: Record<string, unknown> = {
    ...(!current.aiDeferred && VOICE_ENGINES.has(engine) && { engine }),
    heyLifeCheck: current.voice?.heyLifeCheck ?? "wake",
    heyLifeTranscriber: current.voice?.heyLifeTranscriber ?? "local",
    transcriber,
  };
  return (await writeVoiceSwitches(body, opts)) === undefined;
}
