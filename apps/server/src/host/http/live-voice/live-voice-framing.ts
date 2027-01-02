import type { z } from "zod";

import { sha256Hex } from "../../../core/hash";
import type {
  LiveVoiceNow,
  readLiveVoiceState,
} from "../../../core/live-voice-providers";
import {
  LIVE_VOICE_SAMPLE_RATE_HZ,
  LiveVoiceVoicesResponse,
} from "../../../wire/live-voice";
import type {
  LiveVoiceEvent,
  LiveVoiceExchange,
  LiveVoiceInfo,
  LiveVoiceEndRequest,
  LiveVoiceInputRequest,
  LiveVoiceScreenRequest,
} from "../../../wire/live-voice";
import type {
  MainSessionAnswer,
  MainSessionAsk,
  MainSessionLine,
} from "../../../wire/main-session-wire";
import type { LiveVoiceSessionParams, LiveVoiceUsage } from "./contract";
import { GeminiLiveSession, sampleGeminiVoice } from "./gemini";
import { fetchGeminiVoices } from "./gemini-voices";
import type { LiveVoiceContext } from "./live-voice-context";
import { OPENAI_VOICES, OpenAILiveSession, sampleOpenAIVoice } from "./openai";
import type { LiveVoiceSession } from "./session";

// Audio/WAV encoding, NDJSON event framing, provider session opening, and shared conversation types.

export interface LiveVoiceAuth {
  clientId: string;
  expiresAt?: number;
}

export interface LiveVoiceDeps {
  aliveMs?: number;
  askLife?: (
    ask: MainSessionAsk,
    report: (line: MainSessionLine) => void
  ) => Promise<MainSessionAnswer>;
  checkMs?: number;
  detachMs?: number;
  idleWordMs?: number;
  isOpenDraftCard?: (id: string) => boolean;
  isPaired?: (clientId: string) => boolean;
  keepExchange?: (exchange: LiveVoiceExchange) => Promise<void>;
  lookUpName?: (said: string) => Promise<string[]>;
  maxUnreadBytes?: number;
  newsMs?: number;
  noInputMs?: number;
  openSession?: (
    provider: LiveVoiceNow["provider"],
    params: LiveVoiceSessionParams
  ) => Pick<LiveVoiceSession, "context" | "end" | "hear" | "read" | "start">;
  provenMs?: number;
  readContext?: () => Promise<LiveVoiceContext>;
  readNews?: (conversation: string) => () => Promise<string | undefined>;
  readVoice?: typeof readLiveVoiceState;
}

export interface OpenedLiveVoice {
  body: ReadableStream<Uint8Array>;
  /** The client left this stream: the conversation waits for it. A stream already replaced changes nothing. */
  detach: () => void;
  id: string;
}

/** What the end reason alone does not tell, for the log. */
export type EndCause =
  | "device-sound"
  | "end-button"
  | "never-ready"
  | "unpaired"
  | "expired"
  | "no-connection"
  | "silence"
  | "voice-restarts";

export type VoiceSetup =
  | Extract<ReturnType<typeof readLiveVoiceState>, { setup: string }>
  | {
      keyDigest: string;
      provider: LiveVoiceNow["provider"];
      setup: "refused_key";
    };

export type VoiceEnd = Extract<LiveVoiceEvent, { kind: "ended" }>;

export interface LiveVoiceManager {
  end: (clientId: string, req: LiveVoiceEndRequest) => void;
  info: () => LiveVoiceInfo | null;
  input: (
    auth: LiveVoiceAuth,
    req: LiveVoiceInputRequest
  ) => "taken" | "repeated" | "ended";
  /** `resume`: the conversation this client had. Still held, it goes on; none open, a new one starts; another client's is never taken. */
  open: (
    auth: LiveVoiceAuth,
    greets: boolean,
    resume?: string
  ) => OpenedLiveVoice;
  sample: (voiceId: string) => Promise<Uint8Array>;
  /** What is on his screen now; false once the conversation has ended. */
  screen: (clientId: string, req: LiveVoiceScreenRequest) => boolean;
  voices: () => Promise<z.infer<typeof LiveVoiceVoicesResponse>>;
}

export const openProviderSession = (
  provider: LiveVoiceNow["provider"],
  params: LiveVoiceSessionParams
) =>
  provider === "openai"
    ? new OpenAILiveSession(params)
    : new GeminiLiveSession(params);

/** Wraps signed 16-bit little-endian mono PCM in a standard 44-byte RIFF/WAVE header. */
function encodePcmAsWav(
  pcm: Buffer,
  sampleRate = LIVE_VOICE_SAMPLE_RATE_HZ
): Uint8Array {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * 2;
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.byteLength, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.byteLength, 40);
  return new Uint8Array(Buffer.concat([header, pcm]));
}

export const sumLiveVoiceUsage = (
  a: LiveVoiceUsage,
  b: LiveVoiceUsage
): LiveVoiceUsage => ({
  audioIn: a.audioIn + b.audioIn,
  audioOut: a.audioOut + b.audioOut,
  cachedAudioIn: a.cachedAudioIn + b.cachedAudioIn,
  cachedTextIn: a.cachedTextIn + b.cachedTextIn,
  model: a.model,
  textIn: a.textIn + b.textIn,
  textOut: a.textOut + b.textOut,
});

const encoder = new TextEncoder();

const liveVoiceLineOf = (event: LiveVoiceEvent): Uint8Array =>
  encoder.encode(`${JSON.stringify(event)}\n`);

export const refusedLiveVoice = (
  id: string,
  ended: LiveVoiceEvent
): OpenedLiveVoice => ({
  body: new ReadableStream<Uint8Array>({
    start(ctrl) {
      ctrl.enqueue(liveVoiceLineOf(ended));
      ctrl.close();
    },
  }),
  detach: () => undefined,
  id,
});

interface LiveVoiceStream {
  attach: () => OpenedLiveVoice;
  closeSilent: () => void;
  closeWith: (ended: LiveVoiceEvent) => void;
  detach: (only?: ReadableStreamDefaultController<Uint8Array>) => void;
  emit: (event: LiveVoiceEvent) => void;
}

/** Manages the attachable NDJSON ReadableStream for one live voice conversation. */
export function createLiveVoiceStream({
  getReadyEvent,
  id,
  isEnded,
  maxUnreadBytes,
  onAttach,
  onDetached,
  onLostBeforeReady,
}: {
  getReadyEvent: () => LiveVoiceEvent | undefined;
  id: string;
  isEnded: () => boolean;
  maxUnreadBytes: number;
  onAttach: () => void;
  onDetached: () => void;
  onLostBeforeReady: () => void;
}): LiveVoiceStream {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;

  const detach = (only?: ReadableStreamDefaultController<Uint8Array>): void => {
    const lost = controller;
    if (lost === undefined || (only !== undefined && only !== lost)) return;
    if (isEnded()) return;
    if (getReadyEvent() === undefined) {
      onLostBeforeReady();
      return;
    }
    controller = undefined;
    try {
      lost.close();
    } catch {
      // Already closed.
    }
    onDetached();
  };

  const emit = (event: LiveVoiceEvent): void => {
    if (isEnded() || controller === undefined) return;
    if ((controller.desiredSize ?? 1) <= 0) {
      // Nobody reads it: a lost connection, which its phone takes up again.
      detach();
      return;
    }
    try {
      controller.enqueue(liveVoiceLineOf(event));
    } catch {
      // Stream closed by peer.
    }
  };

  const attach = (): OpenedLiveVoice => {
    detach();
    onAttach();
    let own: ReadableStreamDefaultController<Uint8Array> | undefined;
    const detachOwn = () => {
      if (own !== undefined) detach(own);
    };
    const body = new ReadableStream<Uint8Array>(
      {
        cancel: detachOwn,
        start(ctrl) {
          own = ctrl;
          controller = ctrl;
          const ready = getReadyEvent();
          if (ready !== undefined) emit(ready);
        },
      },
      new ByteLengthQueuingStrategy({ highWaterMark: maxUnreadBytes })
    );
    return { body, detach: detachOwn, id };
  };

  const closeWith = (ended: LiveVoiceEvent): void => {
    if (controller === undefined) return;
    try {
      controller.enqueue(liveVoiceLineOf(ended));
      controller.close();
    } catch {
      // Already closed.
    }
  };

  const closeSilent = (): void => {
    const lost = controller;
    controller = undefined;
    try {
      lost?.close();
    } catch {
      // Already closed.
    }
  };

  return { attach, closeSilent, closeWith, detach, emit };
}

/** Replays a stored end event for a phone resuming a conversation that already ended, clearing setup hints once repaired. */
export function resumeEndedEventOf(
  lastEnd: { ended: VoiceEnd; id: string; keyDigest?: string },
  clientId: string,
  isPaired: (clientId: string) => boolean,
  readVoice: typeof readLiveVoiceState
): VoiceEnd {
  const { ended, keyDigest } = lastEnd;
  if (ended.setup === "unpaired") {
    return isPaired(clientId) ? { kind: "ended", reason: "owner" } : ended;
  }
  if (ended.setup !== undefined) {
    // A phone can miss the end, then come back after the owner has repaired it elsewhere.
    const now = readVoice();
    const same =
      now !== undefined &&
      ("setup" in now
        ? now.setup === ended.setup &&
          ("provider" in now ? now.provider : undefined) === ended.provider
        : now.provider === ended.provider &&
          keyDigest === sha256Hex(now.apiKey));
    if (!same) {
      return { kind: "ended", reason: ended.reason };
    }
  }
  return ended;
}

export async function listLiveVoices(
  readVoice: typeof readLiveVoiceState
): Promise<z.infer<typeof LiveVoiceVoicesResponse>> {
  const now = readVoice();
  if (now === undefined || "setup" in now) {
    throw new Error("Live voice is turned off.");
  }
  return LiveVoiceVoicesResponse.parse({
    voices:
      now.provider === "openai"
        ? OPENAI_VOICES
        : await fetchGeminiVoices(now.apiKey),
  });
}

export async function sampleLiveVoice(
  readVoice: typeof readLiveVoiceState,
  voiceId: string
): Promise<Uint8Array> {
  const now = readVoice();
  if (now === undefined || "setup" in now) {
    throw new Error("Live voice is turned off.");
  }
  const { apiKey, provider } = now;
  const params = { apiKey, choices: { ...now.choices, voice: voiceId } };
  return encodePcmAsWav(
    provider === "openai"
      ? await sampleOpenAIVoice(params)
      : await sampleGeminiVoice(params)
  );
}
