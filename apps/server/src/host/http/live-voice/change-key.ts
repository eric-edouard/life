import {
  LIVE_VOICE_PROVIDERS,
  readLiveVoiceKeys,
  writeLiveVoiceKeys,
} from "../../../core/live-voice-providers";
import type { LiveVoiceProvider } from "../../../core/live-voice-providers";
import { notDone } from "../../../core/refused";
import { GEMINI_KEY_CHECK } from "./gemini";
import { OPENAI_KEY_CHECK } from "./openai";

// Privacy: a key he adds is sent once to its own provider (api.openai.com or generativelanguage.googleapis.com) to check
// it works, and with each conversation.

const KEY_CHECKS = { gemini: GEMINI_KEY_CHECK, openai: OPENAI_KEY_CHECK };
const KEY_CHECK_TIMEOUT_MS = 10_000;

/** Keeps `key` once its provider takes it, and says whether it is that provider's first. */
export async function addLiveVoiceKey(
  provider: LiveVoiceProvider,
  key: string,
  ask: typeof fetch = fetch
): Promise<{ isFirst: boolean }> {
  const { company } = LIVE_VOICE_PROVIDERS[provider];
  const { headers, url } = KEY_CHECKS[provider](key);
  let answer: Response;
  try {
    answer = await ask(url, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(KEY_CHECK_TIMEOUT_MS),
    });
  } catch {
    throw notDone(`${company} could not be reached. Try again in a moment.`);
  }
  // Google answers 400 to a wrong key. A 403 or 404 can be a key limited to talking, which works.
  if (answer.status === 401 || answer.status === 400) {
    throw notDone(`${company} refused this key. Copy it again and paste it.`);
  }
  if (answer.status >= 500) {
    throw notDone(`${company} did not answer. Try again in a moment.`);
  }
  const held = readLiveVoiceKeys();
  writeLiveVoiceKeys({ ...held, [provider]: key });
  return { isFirst: held[provider] === undefined };
}

export function removeLiveVoiceKey(provider: LiveVoiceProvider): void {
  const { [provider]: _removed, ...rest } = readLiveVoiceKeys();
  writeLiveVoiceKeys(rest);
}
