import { existsSync, readFileSync, rmSync } from "node:fs";

import { z } from "zod";

import { notDone } from "../../core/refused";
import { SECRETS, writePrivate } from "../../core/secret";
import { settings } from "../../core/settings";
import type { Settings } from "../../core/settings-schema";
import type { LiveVoiceProviderView } from "../../wire/live-voice";
import type { LiveVoiceChoices, LiveVoiceProvider } from "./contract";
import { GEMINI_KEY_CHECK } from "./gemini";
import { OPENAI_KEY_CHECK } from "./openai";

// Which live voice he talks with, how he set it, and its keys. Privacy: a key he adds is sent once to its own provider
// (api.openai.com or generativelanguage.googleapis.com) to check it works, and with each conversation.

export const LIVE_VOICE_PROVIDERS = {
  gemini: {
    accent: "#8AB4F8",
    checkKey: GEMINI_KEY_CHECK,
    company: "Google",
    defaultVoice: "aoede",
    keyPage: "https://aistudio.google.com/apikey",
    name: "Gemini Live",
  },
  openai: {
    accent: "#0285FF",
    checkKey: OPENAI_KEY_CHECK,
    company: "OpenAI",
    defaultVoice: "marin",
    keyPage: "https://platform.openai.com/api-keys",
    name: "ChatGPT Live",
  },
} as const;

/** In the order he reads them, and the one used when he chose none. */
export const LIVE_VOICE_PROVIDER_IDS: readonly LiveVoiceProvider[] = [
  "openai",
  "gemini",
];

export const LiveVoiceKeys = z
  .object({
    gemini: z.string().min(1).optional(),
    openai: z.string().min(1).optional(),
  })
  .strict();
export type LiveVoiceKeys = z.infer<typeof LiveVoiceKeys>;

/** His keys; throws when the file is there and can't be read, so a writer never replaces what it did not see. */
export const readLiveVoiceKeys = (
  path = SECRETS.liveVoiceKeys
): LiveVoiceKeys => {
  if (!existsSync(path)) return {};
  let stored: unknown;
  try {
    stored = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // The parser's own message quotes the text, which is a key.
    throw new Error("The live voice keys can't be read.");
  }
  const keys = LiveVoiceKeys.safeParse(stored);
  if (!keys.success) throw new Error("The live voice keys can't be read.");
  return keys.data;
};

export const writeLiveVoiceKeys = (
  keys: LiveVoiceKeys,
  path = SECRETS.liveVoiceKeys
): void => {
  if (keys.gemini === undefined && keys.openai === undefined) {
    rmSync(path, { force: true });
    return;
  }
  writePrivate(path, `${JSON.stringify(keys)}\n`);
};

const readKeysIfReadable = (): LiveVoiceKeys => {
  try {
    return readLiveVoiceKeys();
  } catch {
    return {};
  }
};

export const liveVoiceChoicesOf = (
  provider: LiveVoiceProvider,
  current: Settings
): LiveVoiceChoices => ({
  language: "Automatic",
  softTicks: true,
  speed: "Normal",
  voice: LIVE_VOICE_PROVIDERS[provider].defaultVoice,
  ...current.liveVoice?.[provider],
});

/** The provider he talks with: the one he chose, else the first with a key. */
const chosenProviderOf = (
  current: Settings,
  keys: LiveVoiceKeys
): LiveVoiceProvider | undefined => {
  const chosen = current.liveVoice?.provider;
  if (chosen === "off") return undefined;
  const wanted =
    chosen ?? LIVE_VOICE_PROVIDER_IDS.find((id) => keys[id] !== undefined);
  return wanted !== undefined && keys[wanted] !== undefined
    ? wanted
    : undefined;
};

export interface LiveVoiceNow {
  apiKey: string;
  choices: LiveVoiceChoices;
  provider: LiveVoiceProvider;
}

/** The voice that would answer now; none without a key, or switched off. */
export const readLiveVoiceNow = (): LiveVoiceNow | undefined => {
  const keys = readKeysIfReadable();
  const current = settings();
  const provider = chosenProviderOf(current, keys);
  const apiKey = provider === undefined ? undefined : keys[provider];
  return provider === undefined || apiKey === undefined
    ? undefined
    : { apiKey, choices: liveVoiceChoicesOf(provider, current), provider };
};

/** Whether any provider has a key here, on or off. */
export const hasLiveVoiceKey = (): boolean =>
  Object.keys(readKeysIfReadable()).length > 0;

export const hasLiveVoice = (): boolean => readLiveVoiceNow() !== undefined;

/** Both providers as the Live voice page draws them. Never a key. */
export const readLiveVoiceProviders = (): LiveVoiceProviderView[] => {
  const keys = readKeysIfReadable();
  const on = chosenProviderOf(settings(), keys);
  return LIVE_VOICE_PROVIDER_IDS.map((id) => ({
    accent: LIVE_VOICE_PROVIDERS[id].accent,
    company: LIVE_VOICE_PROVIDERS[id].company,
    hasKey: keys[id] !== undefined,
    id,
    isOn: id === on,
    keyPage: LIVE_VOICE_PROVIDERS[id].keyPage,
    name: LIVE_VOICE_PROVIDERS[id].name,
  }));
};

const KEY_CHECK_TIMEOUT_MS = 10_000;

/** Keeps `key` once its provider takes it, and says whether it is that provider's first. */
export async function addLiveVoiceKey(
  provider: LiveVoiceProvider,
  key: string,
  ask: typeof fetch = fetch
): Promise<{ isFirst: boolean }> {
  const { checkKey, company } = LIVE_VOICE_PROVIDERS[provider];
  const { headers, url } = checkKey(key);
  let answer: Response;
  try {
    answer = await ask(url, {
      headers,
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
