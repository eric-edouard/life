// One transcription connection and concurrency budget, supplied by wiring (tests supply local transports), and the
// policy on it: which transcriber runs, and why audio may not go to MAI now. The provider files only ask it.
import type { AlertConfig } from "../push/index";
import type { Switches } from "../store/index";
import { switches } from "../store/index";

export type CloudSpeechScope = "hybrid" | "mai";
export interface MaiTransport {
  baseUrl: string;
  slots: number;
}
export interface IdentityConfig {
  IDENTITY_SECRET?: string;
  // "off" when the speech service only recognizes voices: it then hears no words.
  IDENTITY_TRANSCRIPTION?: "off" | "on";
  IDENTITY_URL?: string;
}
export interface TranscriptionConfig extends IdentityConfig, AlertConfig {
  LIFE_CLOUD_SPEECH_SCOPE?: CloudSpeechScope;
  mai: MaiTransport;
  OPENROUTER_API_KEY?: string;
  remoteDictationGranted?: boolean;
  // The host's grant for his Hey Life choice `mai` (LIFE_WAKE_CLIP_GRANTED): the wake clip alone to MAI.
  wakeClipGranted?: boolean;
}

const isCloudChoice = (mode: string): mode is "hybrid" | "mai" =>
  mode === "hybrid" || mode === "mai";

const isCloudGranted = (config: TranscriptionConfig, mode: "hybrid" | "mai") =>
  Boolean(config.OPENROUTER_API_KEY) && config.LIFE_CLOUD_SPEECH_SCOPE === mode;

/** Effective transcriber mode for this config: `"local"` unless the DB switch, API key, and host grant all match `"hybrid"` or `"mai"`. */
export const effectiveTranscriber = (
  config: TranscriptionConfig
): Switches["transcriber"] => {
  const mode = switches().transcriber;
  return isCloudChoice(mode) && isCloudGranted(config, mode) ? mode : "local";
};

/** What a MAI send is for: the transcriber's `hybrid` turns or `mai` whole recording, or a `wake` clip. */
export type MaiUse = CloudSpeechScope | "wake";

/**
 * Why MAI cannot be called now for every use in `required`, or null when each is explicitly authorized: by switch,
 * host ceiling and key for the transcriber's; by `wakeClipDisallowed` for a wake clip.
 */
export function maiDisallowed(
  config: TranscriptionConfig,
  required?: MaiUse | MaiUse[]
): string | null {
  const uses = Array.isArray(required) ? required : [required];
  if (uses.length === 0) {
    return "no MAI use is named";
  }
  for (const use of uses) {
    const why =
      use === "wake"
        ? wakeClipDisallowed(config)
        : transcriberDisallowed(config, use);
    if (why !== null) {
      return why;
    }
  }
  return null;
}

/**
 * Why a marked job's wake clip cannot go to MAI now: his `heyLife` and `heyLifeTranscriber` (`mai`) switches, and
 * the host's own grant (`LIFE_WAKE_CLIP_GRANTED`, given only for that choice) with the key. Null when all hold.
 */
export function wakeClipDisallowed(config: TranscriptionConfig): string | null {
  if (!switches().transcription) {
    return "transcription is switched off";
  }
  if (!switches().heyLife) {
    return "Hey Life is off";
  }
  if (switches().heyLifeTranscriber !== "mai") {
    return "Hey Life transcriber is local: audio stays on the Mac";
  }
  if (config.wakeClipGranted !== true) {
    return "the wake clip's cloud send is not granted";
  }
  if (
    config.OPENROUTER_API_KEY === undefined ||
    config.OPENROUTER_API_KEY === ""
  ) {
    return "OpenRouter API key is not set";
  }
  return null;
}

function transcriberDisallowed(
  config: TranscriptionConfig,
  required?: CloudSpeechScope
): string | null {
  if (!switches().transcription) {
    return "transcription is switched off";
  }
  const mode = switches().transcriber;
  if (!isCloudChoice(mode)) {
    return "transcriber is local: audio stays on the Mac";
  }
  if (
    config.OPENROUTER_API_KEY === undefined ||
    config.OPENROUTER_API_KEY === ""
  ) {
    return "OpenRouter API key is not set";
  }
  if (config.LIFE_CLOUD_SPEECH_SCOPE === undefined) {
    return "cloud speech scope is not granted";
  }
  if (config.LIFE_CLOUD_SPEECH_SCOPE !== mode) {
    return "cloud speech scope does not match transcriber";
  }
  if (required && mode !== required) {
    return "transcription choice changed";
  }
  return null;
}

/** Why remote composer dictation via MAI cannot be called now, or undefined when explicitly granted by the host. */
export const remoteDictationDisallowed = (
  config: TranscriptionConfig
):
  | "remote dictation is not granted"
  | "OpenRouter API key is not set"
  | undefined => {
  if (config.remoteDictationGranted !== true) {
    return "remote dictation is not granted";
  }
  if (
    config.OPENROUTER_API_KEY === undefined ||
    config.OPENROUTER_API_KEY === ""
  ) {
    return "OpenRouter API key is not set";
  }
  return undefined;
};
