import { existsSync, readFileSync, rmSync } from "node:fs";

import { z } from "zod";

import { SECRETS, writePrivate } from "./secret";
import { settings } from "./settings";
import type {
  LiveVoiceChoices as StoredChoices,
  Settings,
} from "./settings-schema";

// Which live voice he talks with, how he set it, and its keys, in a private file of their own.

export type LiveVoiceProvider = "gemini" | "openai";

/** How he set one provider's voice, its defaults filled in. */
export type LiveVoiceChoices = Required<StoredChoices>;

export const LIVE_VOICE_PROVIDERS = {
  gemini: {
    accent: "#8AB4F8",
    company: "Google",
    defaultVoice: "aoede",
    keyPage: "https://aistudio.google.com/apikey",
    name: "Gemini Live",
  },
  openai: {
    accent: "#0285FF",
    company: "OpenAI",
    defaultVoice: "marin",
    keyPage: "https://platform.openai.com/api-keys",
    name: "ChatGPT Live",
  },
} as const;

/** What each company runs, priced by the same names (`LIVE_VOICE_PRICES`). `hearing` writes down his words for ChatGPT. */
export const LIVE_VOICE_MODELS = {
  gemini: "gemini-live-1",
  hearing: "gpt-4o-mini-transcribe",
  openai: "gpt-realtime-2.1",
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
export const readLiveVoiceProviders = () => {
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
