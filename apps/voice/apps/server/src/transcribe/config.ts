// One transcription connection and concurrency budget, supplied by wiring (tests supply local transports).
import type { AlertConfig } from "../push/index";
export interface ScribeTransport {
  baseUrl: string;
  slots: number;
}
export interface IdentityConfig {
  IDENTITY_SECRET?: string;
  IDENTITY_URL?: string;
}
export interface TranscriptionConfig extends IdentityConfig, AlertConfig {
  ELEVENLABS_API_KEY?: string;
  ELEVENLABS_WEBHOOK_ID?: string;
  ELEVENLABS_WEBHOOK_SECRET?: string;
  scribe: ScribeTransport;
}
