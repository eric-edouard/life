// One transcription connection and concurrency budget, supplied by wiring (tests supply local transports).
import type { AlertConfig } from "../push/index";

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
