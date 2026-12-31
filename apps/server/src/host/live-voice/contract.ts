// What a live voice session needs from Life and tells it. The provider's socket and messages stay in its adapter.

export type LiveVoiceProvider = "gemini" | "openai";

/** How he set one provider's voice. */
export interface LiveVoiceChoices {
  language: string;
  softTicks: boolean;
  speed: string;
  voice: string;
}

/** One voice he can pick. */
export interface ListedVoice {
  age?: number;
  detail?: string;
  gender?: "female" | "male" | "neutral";
  id: string;
  language?: string;
  name: string;
  pitch?: "high" | "low" | "medium";
  place?: string;
}

/** Tokens the provider says it counted since its last report. */
export interface LiveVoiceUsage {
  audioIn: number;
  audioOut: number;
  cachedAudioIn: number;
  cachedTextIn: number;
  textIn: number;
  textOut: number;
}

export type LiveVoiceReport =
  | { heard: string; kind: "exchanged"; said: string }
  | {
      kind: "ended";
      message?: string;
      reason: "failed" | "goodbye" | "provider";
    }
  | { kind: "heard" | "said"; text: string }
  | { kind: "interrupted" }
  | { kind: "sound"; pcm: string }
  | { kind: "usage"; usage: LiveVoiceUsage };

export interface LiveVoiceIO {
  /** Life's answer, or why there is none, as the voice is given it. */
  askLife: (ask: {
    reading?: string;
    words: string;
  }) => Promise<Record<string, unknown>>;
  lookUpName: (name: unknown) => Promise<Record<string, unknown>>;
  report: (report: LiveVoiceReport) => void;
}

/** Waits a test shortens, and the provider's address it replaces. */
export interface LiveVoiceTimings {
  askLifeHeardWaitMs?: number;
  goodbyeDrainMs?: number;
  goodbyeHoldMs?: number;
  goodbyeTailMs?: number;
  now?: () => number;
  quietBeforeTickMs?: number;
  tickIntervalMs?: number;
  wsBase?: string;
}

export interface LiveVoiceSessionParams {
  apiKey: string;
  choices: LiveVoiceChoices;
  greets: boolean;
  instructions: string;
  io: LiveVoiceIO;
  onTurnComplete?: () => void;
  timings?: LiveVoiceTimings;
}
