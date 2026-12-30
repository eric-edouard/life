// Zero-dependency Bun stdio JSON-RPC live_voice plugin for OpenAI Realtime (ChatGPT Live).
// Privacy: sends microphone audio, recent exchanges with Life, what lands in the Life chat meanwhile, the names a name said aloud sounds like and Life answers to api.openai.com during a live voice conversation; turn off by disabling or removing the chatgpt-live plugin.

import { createInterface } from "node:readline";

export const REALTIME_MODEL = "gpt-realtime-2.1";
const TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe";
const DEFAULT_WS_BASE = "wss://api.openai.com";
const REALTIME_PATH = "/v1/realtime";

const MAX_PCM_CHUNK_BYTES = 60 * 1024;
const SOFT_TICK_INTERVAL_MS = 2_600;
const QUIET_BEFORE_TICK_MS = 1_500;
const ASK_LIFE_HEARD_WAIT_MS = 150;
const MAX_EXCHANGE_CHARS = 8_000;
const GOODBYE_DRAIN_MS = 8_000;
const SETUP_TIMEOUT_MS = 12_000;
const SAMPLE_TIMEOUT_MS = 12_000;
const PCM_BYTES_PER_MS_24K = 48; // 24 kHz * 2 bytes/sample / 1000 ms

const PLAYBACK_SPEEDS: Record<string, number> = {
  Faster: 1.15,
  Fastest: 1.3,
  Normal: 1,
  Slower: 0.85,
};

export const ISO_LANGUAGE_MAP: Record<string, string> = {
  Arabic: "ar",
  Dutch: "nl",
  "English (UK)": "en",
  "English (US)": "en",
  French: "fr",
  German: "de",
  Hindi: "hi",
  Italian: "it",
  Japanese: "ja",
  Korean: "ko",
  "Mandarin Chinese": "zh",
  Polish: "pl",
  "Portuguese (Brazil)": "pt",
  Russian: "ru",
  Spanish: "es",
  Swedish: "sv",
  Thai: "th",
  Turkish: "tr",
  Vietnamese: "vi",
};

export interface ListedVoice {
  detail?: string;
  gender?: "female" | "male" | "neutral";
  id: string;
  name: string;
}

/** OpenAI names no genders: these are how each voice sounds, judged from its own samples. */
export const OPENAI_REALTIME_VOICES: readonly ListedVoice[] = [
  {
    detail: "Natural and expressive (recommended)",
    gender: "female",
    id: "marin",
    name: "Marin",
  },
  {
    detail: "Warm and steady (recommended)",
    gender: "male",
    id: "cedar",
    name: "Cedar",
  },
  {
    detail: "Balanced and neutral",
    gender: "neutral",
    id: "alloy",
    name: "Alloy",
  },
  {
    detail: "Clear and confident",
    gender: "male",
    id: "ash",
    name: "Ash",
  },
  {
    detail: "Soft and melodic",
    gender: "male",
    id: "ballad",
    name: "Ballad",
  },
  {
    detail: "Warm and friendly",
    gender: "female",
    id: "coral",
    name: "Coral",
  },
  {
    detail: "Smooth and resonant",
    gender: "male",
    id: "echo",
    name: "Echo",
  },
  {
    detail: "Calm and measured",
    gender: "female",
    id: "sage",
    name: "Sage",
  },
  {
    detail: "Bright and airy",
    gender: "female",
    id: "shimmer",
    name: "Shimmer",
  },
  {
    detail: "Lively and versatile",
    gender: "male",
    id: "verse",
    name: "Verse",
  },
];

export interface RealtimeSettings {
  language: string;
  softTicks: boolean;
  speed: string;
  voice: string;
}

export interface RealtimeIO {
  askLifeHeardWaitMs?: number;
  callHost: (method: string, params: unknown) => Promise<unknown>;
  goodbyeDrainMs?: number;
  notify: (method: string, params: unknown) => void;
  now?: () => number;
  onTurnComplete?: () => void;
  quietBeforeTickMs?: number;
  tickIntervalMs?: number;
  wsBase?: string;
}

/** 40 ms Hann-windowed 392 Hz sine tone at 24 kHz 16-bit mono PCM (peak 0.018 full scale). */
export function buildSoftTickPcm(): string {
  const rate = 24_000;
  const totalSamples = Math.floor((rate * 40) / 1000);
  const out = Buffer.alloc(totalSamples * 2);
  const peak = Math.round(32_767 * 0.018);
  for (let i = 0; i < totalSamples; i += 1) {
    const env = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (totalSamples - 1)));
    const val = Math.round(
      peak * env * Math.sin((2 * Math.PI * 392 * i) / rate)
    );
    out.writeInt16LE(val, i * 2);
  }
  return out.toString("base64");
}

const SOFT_TICK_PCM = buildSoftTickPcm();
const textDecoder = new TextDecoder();

/**
 * Upsamples 16 kHz 16-bit little-endian mono PCM to 24 kHz (exact 2:3 ratio) via linear interpolation.
 * Pass `prevSample` from the end of the previous chunk to keep boundaries smooth.
 */
export function upsample16kTo24k(
  pcm16kBase64: string,
  prevSample?: number
): { lastSample: number | undefined; pcm24kBase64: string } {
  const src = Buffer.from(pcm16kBase64, "base64");
  const inCount = Math.floor(src.byteLength / 2);
  if (inCount === 0) {
    return { lastSample: prevSample, pcm24kBase64: "" };
  }
  const outCount = Math.floor((inCount * 3) / 2);
  if (outCount === 0) {
    return { lastSample: src.readInt16LE(0), pcm24kBase64: "" };
  }
  const dst = Buffer.alloc(outCount * 2);
  const readSample = (idx: number): number => {
    if (idx < 0) return prevSample ?? src.readInt16LE(0);
    if (idx >= inCount) return src.readInt16LE((inCount - 1) * 2);
    return src.readInt16LE(idx * 2);
  };
  for (let o = 0; o < outCount; o += 1) {
    const pos = (o * 2) / 3;
    const base = Math.floor(pos);
    const frac = pos - base;
    const a = readSample(base);
    const b = readSample(base + 1);
    const interpolated = Math.round(a + (b - a) * frac);
    dst.writeInt16LE(Math.max(-32_768, Math.min(32_767, interpolated)), o * 2);
  }
  return {
    lastSample: src.readInt16LE((inCount - 1) * 2),
    pcm24kBase64: dst.toString("base64"),
  };
}

function chunkPcmBase64(b64: string): string[] {
  const bytes = Buffer.from(b64, "base64");
  if (bytes.byteLength < 2) return [];
  if (bytes.byteLength <= MAX_PCM_CHUNK_BYTES) return [b64];
  const parts: string[] = [];
  for (let pos = 0; pos < bytes.byteLength; pos += MAX_PCM_CHUNK_BYTES) {
    const end = Math.min(bytes.byteLength, pos + MAX_PCM_CHUNK_BYTES);
    const len = end - pos;
    const evenLen = len - (len % 2);
    if (evenLen >= 2) {
      parts.push(bytes.subarray(pos, pos + evenLen).toString("base64"));
    }
  }
  return parts;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseWsFrame(data: unknown): Record<string, unknown> | undefined {
  try {
    let raw: string;
    if (typeof data === "string") {
      raw = data;
    } else if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      raw = textDecoder.decode(data);
    } else {
      return undefined;
    }
    const parsed: unknown = JSON.parse(raw);
    return isObjectRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function normalizeVoiceId(voiceId: string): string {
  const lower = voiceId.trim().toLowerCase();
  return OPENAI_REALTIME_VOICES.some((v) => v.id === lower) ? lower : "marin";
}

export class ChatGPTLiveSession {
  private activeAudioContentIndex = 0;
  private activeAudioItemId: string | undefined;
  private activeAudioStartMs = 0;
  private activeAudioTotalMs = 0;
  private readonly apiKey: string;
  private closed = false;
  private committedHeardItemId: string | undefined;
  private readonly conversation: string;
  private currentHeard = "";
  private currentHeardItemId: string | undefined;
  private currentSaid = "";
  private goodbyeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly greets: boolean;
  private heardConsumedLen = 0;
  private readonly instructions: string;
  private readonly io: RealtimeIO;
  private isModelSpeaking = false;
  private lastInputSample: number | undefined;
  private nextTurnTellsAnswer = false;
  private pendingAsks = 0;
  private pendingGoodbye = false;
  private pendingResponseCreate = false;
  private pendingToolCalls: {
    callId: string;
    name: string;
    rawArgs: string;
  }[] = [];
  private playbackEndMs = 0;
  private quietUntilMs = 0;
  private responseActive = false;
  private sawVoiceSinceHeard = false;
  private readonly settings: RealtimeSettings;
  private socket: WebSocket | null = null;
  private readonly speed: number;
  private tickTimer: ReturnType<typeof setInterval> | undefined;
  private readonly transcriptsByItemId = new Map<string, string>();
  private turnAsked = false;
  private turnHeard: string | undefined;
  private turnTellsAnswer = false;
  private readonly waitingNews: string[] = [];

  constructor(params: {
    apiKey: string;
    conversation: string;
    greets: boolean;
    instructions: string;
    io: RealtimeIO;
    settings: RealtimeSettings;
  }) {
    this.apiKey = params.apiKey;
    this.conversation = params.conversation;
    this.greets = params.greets;
    this.instructions = params.instructions;
    this.io = params.io;
    this.settings = params.settings;
    this.speed = PLAYBACK_SPEEDS[params.settings.speed] ?? 1;
  }

  private nowMs(): number {
    return this.io.now?.() ?? Date.now();
  }

  private bumpQuiet(untilMs: number): void {
    if (untilMs > this.quietUntilMs) {
      this.quietUntilMs = untilMs;
    }
  }

  private buildSessionUpdate(): Record<string, unknown> {
    const isoLang = ISO_LANGUAGE_MAP[this.settings.language];
    const languageLine =
      this.settings.language !== "Automatic"
        ? `\n\nPrimary language/accent: ${this.settings.language}.`
        : "";
    // No `prompt`: on near silence the transcriber returns it as his words.
    const transcription: Record<string, unknown> = {
      model: TRANSCRIBE_MODEL,
      ...(isoLang !== undefined ? { language: isoLang } : {}),
    };
    return {
      session: {
        audio: {
          input: {
            format: { rate: 24_000, type: "audio/pcm" },
            transcription,
            turn_detection: {
              create_response: true,
              interrupt_response: true,
              prefix_padding_ms: 200,
              silence_duration_ms: 550,
              threshold: 0.5,
              type: "server_vad",
            },
          },
          output: {
            format: { rate: 24_000, type: "audio/pcm" },
            voice: normalizeVoiceId(this.settings.voice),
          },
        },
        instructions: `${this.instructions}${languageLine}`,
        model: REALTIME_MODEL,
        output_modalities: ["audio"],
        tools: [
          {
            description:
              "Ask Life a question or pass a request from the user to Life.",
            name: "ask_life",
            parameters: {
              properties: {
                words: {
                  description:
                    "The user's question or request, as you understood it. Life also gets the transcript.",
                  type: "string",
                },
              },
              required: ["words"],
              type: "object",
            },
            type: "function",
          },
          {
            description:
              "Look up the name of a person, organization or project the user said, as you heard it. Answers at once with the known names that sound like it, best first.",
            name: "look_up_name",
            parameters: {
              properties: {
                name: {
                  description: "The name as you heard it.",
                  type: "string",
                },
              },
              required: ["name"],
              type: "object",
            },
            type: "function",
          },
          {
            description:
              "End the voice conversation after saying a brief goodbye.",
            name: "end_conversation",
            parameters: {
              properties: {},
              type: "object",
            },
            type: "function",
          },
        ],
        type: "realtime",
      },
      type: "session.update",
    };
  }

  private wsUrl(): string {
    const base = (this.io.wsBase ?? DEFAULT_WS_BASE).replace(/\/$/, "");
    return `${base}${REALTIME_PATH}?model=${encodeURIComponent(REALTIME_MODEL)}`;
  }

  async start(): Promise<{ speed: number }> {
    await this.connectSocket();
    if (this.greets && !this.closed) {
      this.sendJson({
        item: {
          content: [
            {
              text: "Greet the user briefly to start the voice conversation.",
              type: "input_text",
            },
          ],
          role: "user",
          type: "message",
        },
        type: "conversation.item.create",
      });
      this.requestResponse();
    }
    return { speed: this.speed };
  }

  private connectSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(
        this.wsUrl(),
        // @ts-expect-error Bun WebSocket accepts `{ headers }` as second arg (DOM lib only types protocols).
        { headers: { Authorization: `Bearer ${this.apiKey}` } }
      );
      ws.binaryType = "arraybuffer";
      let setupDone = false;
      let sentUpdate = false;
      const timer = setTimeout(() => {
        if (!setupDone) {
          ws.close();
          reject(new Error("ChatGPT Live setup timed out"));
        }
      }, SETUP_TIMEOUT_MS);

      ws.addEventListener("message", (event) => {
        const msg = parseWsFrame(event.data);
        if (msg === undefined) return;
        const type = typeof msg.type === "string" ? msg.type : "";
        if (!setupDone) {
          if (type === "session.created" && !sentUpdate) {
            sentUpdate = true;
            ws.send(JSON.stringify(this.buildSessionUpdate()));
            return;
          }
          if (type === "session.updated") {
            setupDone = true;
            clearTimeout(timer);
            this.socket = ws;
            resolve();
            return;
          }
          if (type === "error") {
            clearTimeout(timer);
            const errObj = isObjectRecord(msg.error) ? msg.error : undefined;
            const errMsg =
              typeof errObj?.message === "string"
                ? errObj.message
                : "ChatGPT Live setup failed";
            ws.close();
            reject(new Error(errMsg));
            return;
          }
          return;
        }
        if (this.socket === ws) {
          this.handleServerEvent(msg);
        }
      });

      ws.addEventListener("error", () => {
        if (!setupDone) {
          clearTimeout(timer);
          reject(new Error("ChatGPT Live socket error"));
        }
      });

      ws.addEventListener("close", () => {
        clearTimeout(timer);
        if (!setupDone) {
          reject(new Error("ChatGPT Live socket closed before setup"));
          return;
        }
        if (this.closed || this.socket !== ws) return;
        if (this.pendingGoodbye) {
          this.finishAndNotify("goodbye");
          return;
        }
        this.finishAndNotify("provider");
      });
    });
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (this.closed || this.socket === null) return;
    if (this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(payload));
    }
  }

  private requestResponse(): void {
    if (this.closed) return;
    if (this.responseActive) {
      this.pendingResponseCreate = true;
      return;
    }
    this.pendingResponseCreate = false;
    this.sendJson({ type: "response.create" });
  }

  hear(pcm16kBase64: string): void {
    if (this.closed) return;
    const { lastSample, pcm24kBase64 } = upsample16kTo24k(
      pcm16kBase64,
      this.lastInputSample
    );
    this.lastInputSample = lastSample;
    if (pcm24kBase64.length === 0) return;
    this.sendJson({
      audio: pcm24kBase64,
      type: "input_audio_buffer.append",
    });
  }

  read(text: string): void {
    if (this.closed) return;
    const quietMs = this.io.quietBeforeTickMs ?? QUIET_BEFORE_TICK_MS;
    this.bumpQuiet(this.nowMs() + quietMs);
    this.currentHeard = text;
    this.committedHeardItemId = undefined;
    this.currentHeardItemId = undefined;
    this.heardConsumedLen = 0;
    this.sawVoiceSinceHeard = false;
    this.sendJson({
      item: {
        content: [{ text, type: "input_text" }],
        role: "user",
        type: "message",
      },
      type: "conversation.item.create",
    });
    this.requestResponse();
  }

  /** Injects what landed in his chat silently (without requesting a spoken response). */
  context(text: string): void {
    if (this.closed) return;
    if (this.isModelSpeaking || this.responseActive) {
      this.waitingNews.push(text);
      return;
    }
    this.sendJson({
      item: {
        content: [{ text: `[Chat]\n${text}`, type: "input_text" }],
        role: "user",
        type: "message",
      },
      type: "conversation.item.create",
    });
  }

  private noteVoice(): void {
    this.sawVoiceSinceHeard = true;
    this.turnHeard ??= this.currentHeard.trim();
  }

  private noteAnswerGiven(): void {
    if (this.isModelSpeaking) this.nextTurnTellsAnswer = true;
    else this.turnTellsAnswer = true;
  }

  private endTurn(): void {
    const heard = this.turnHeard ?? "";
    const said = this.currentSaid.trim();
    const spoke = this.isModelSpeaking || said.length > 0;
    if (
      heard.length > 0 &&
      said.length > 0 &&
      !this.turnAsked &&
      !this.turnTellsAnswer &&
      !this.pendingGoodbye
    ) {
      this.io.notify("liveVoice.exchanged", {
        conversation: this.conversation,
        heard: heard.slice(0, MAX_EXCHANGE_CHARS),
        said: said.slice(0, MAX_EXCHANGE_CHARS),
      });
    }
    this.isModelSpeaking = false;
    this.currentSaid = "";
    this.turnHeard = undefined;
    this.turnAsked = false;
    if (spoke) {
      this.turnTellsAnswer = this.nextTurnTellsAnswer;
      this.nextTurnTellsAnswer = false;
    }
    for (const item of this.waitingNews.splice(0)) {
      this.context(item);
    }
  }

  end(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopTicks();
    if (this.goodbyeTimer !== undefined) clearTimeout(this.goodbyeTimer);
    if (this.socket !== null) {
      try {
        this.socket.close();
      } catch {
        // Ignore close errors.
      }
      this.socket = null;
    }
  }

  private finishAndNotify(
    reason: "failed" | "goodbye" | "provider",
    message?: string
  ): void {
    if (this.closed) return;
    this.end();
    this.io.notify("liveVoice.ended", {
      conversation: this.conversation,
      ...(message !== undefined ? { message } : {}),
      reason,
    });
  }

  private startTicksIfNeeded(): void {
    if (!this.settings.softTicks || this.tickTimer !== undefined) return;
    const ms = this.io.tickIntervalMs ?? SOFT_TICK_INTERVAL_MS;
    this.tickTimer = setInterval(() => {
      if (
        this.closed ||
        this.pendingAsks <= 0 ||
        this.isModelSpeaking ||
        this.nowMs() < this.quietUntilMs
      ) {
        return;
      }
      this.io.notify("liveVoice.sound", {
        conversation: this.conversation,
        pcm: SOFT_TICK_PCM,
      });
    }, ms);
    this.tickTimer.unref();
  }

  private stopTicks(): void {
    if (this.tickTimer !== undefined) {
      clearInterval(this.tickTimer);
      this.tickTimer = undefined;
    }
  }

  private handleServerEvent(msg: Record<string, unknown>): void {
    if (this.closed) return;
    const type = typeof msg.type === "string" ? msg.type : "";
    const now = this.nowMs();
    const quietMs = this.io.quietBeforeTickMs ?? QUIET_BEFORE_TICK_MS;

    if (type === "input_audio_buffer.committed") {
      const itemId = typeof msg.item_id === "string" ? msg.item_id : undefined;
      if (itemId !== undefined && itemId !== this.committedHeardItemId) {
        this.committedHeardItemId = itemId;
        this.currentHeardItemId = itemId;
        this.currentHeard = this.transcriptsByItemId.get(itemId) ?? "";
        this.heardConsumedLen = 0;
        this.sawVoiceSinceHeard = false;
      }
      return;
    }

    if (type === "response.created") {
      this.responseActive = true;
      this.pendingToolCalls = [];
      return;
    }

    if (type === "input_audio_buffer.speech_started") {
      const hasBufferedAudio = now < this.playbackEndMs;
      if (this.isModelSpeaking || this.responseActive || hasBufferedAudio) {
        if (this.activeAudioItemId !== undefined && hasBufferedAudio) {
          const elapsedAudioMs = Math.max(
            0,
            (now - this.activeAudioStartMs) * this.speed
          );
          const audioEndMs = Math.min(
            Math.floor(this.activeAudioTotalMs),
            Math.floor(elapsedAudioMs)
          );
          this.sendJson({
            audio_end_ms: audioEndMs,
            content_index: this.activeAudioContentIndex,
            item_id: this.activeAudioItemId,
            type: "conversation.item.truncate",
          });
        }
        this.activeAudioItemId = undefined;
        this.activeAudioTotalMs = 0;
        if (this.isModelSpeaking || this.currentSaid.length > 0) {
          this.endTurn();
        }
        this.playbackEndMs = now;
        this.bumpQuiet(now + quietMs);
        this.io.notify("liveVoice.interrupted", {
          conversation: this.conversation,
        });
      }
      return;
    }

    if (type === "conversation.item.input_audio_transcription.delta") {
      const delta = typeof msg.delta === "string" ? msg.delta : "";
      if (delta.length === 0) return;
      const itemId = typeof msg.item_id === "string" ? msg.item_id : undefined;
      if (
        this.committedHeardItemId !== undefined &&
        itemId !== undefined &&
        itemId !== this.committedHeardItemId
      ) {
        return;
      }
      if (
        this.sawVoiceSinceHeard ||
        (itemId !== undefined &&
          this.currentHeardItemId !== undefined &&
          itemId !== this.currentHeardItemId)
      ) {
        this.currentHeard = "";
        this.heardConsumedLen = 0;
        this.sawVoiceSinceHeard = false;
      }
      this.currentHeardItemId = itemId;
      this.currentHeard += delta;
      this.bumpQuiet(now + quietMs);
      this.io.notify("liveVoice.heard", {
        conversation: this.conversation,
        text: this.currentHeard.trim(),
      });
      return;
    }

    if (type === "conversation.item.input_audio_transcription.completed") {
      const transcript =
        typeof msg.transcript === "string" ? msg.transcript.trim() : "";
      if (transcript.length === 0) return;
      const itemId = typeof msg.item_id === "string" ? msg.item_id : undefined;
      if (itemId !== undefined) {
        this.transcriptsByItemId.set(itemId, transcript);
        if (this.transcriptsByItemId.size > 16) {
          const oldest = this.transcriptsByItemId.keys().next().value;
          if (oldest !== undefined) this.transcriptsByItemId.delete(oldest);
        }
      }
      // Out-of-order completion for an older turn: cached above, never overwrites the committed turn.
      if (
        this.committedHeardItemId !== undefined &&
        itemId !== undefined &&
        itemId !== this.committedHeardItemId
      ) {
        return;
      }
      if (this.sawVoiceSinceHeard) {
        this.heardConsumedLen = 0;
        this.sawVoiceSinceHeard = false;
      }
      if (itemId !== undefined && itemId === this.currentHeardItemId) {
        this.currentHeard = transcript;
      } else {
        this.currentHeardItemId = itemId;
        this.currentHeard = transcript;
        this.heardConsumedLen = 0;
      }
      this.bumpQuiet(now + quietMs);
      this.io.notify("liveVoice.heard", {
        conversation: this.conversation,
        text: transcript,
      });
      return;
    }

    if (type === "response.output_audio_transcript.delta") {
      const delta = typeof msg.delta === "string" ? msg.delta : "";
      if (delta.length === 0) return;
      this.noteVoice();
      this.currentSaid += delta;
      this.bumpQuiet(now + quietMs);
      this.io.notify("liveVoice.said", {
        conversation: this.conversation,
        text: this.currentSaid.trim(),
      });
      return;
    }

    if (type === "response.output_audio.delta") {
      const delta = typeof msg.delta === "string" ? msg.delta : "";
      if (delta.length === 0) return;
      this.isModelSpeaking = true;
      this.noteVoice();
      const itemId = typeof msg.item_id === "string" ? msg.item_id : undefined;
      const contentIndex =
        typeof msg.content_index === "number" ? msg.content_index : 0;
      if (itemId !== undefined && itemId !== this.activeAudioItemId) {
        this.activeAudioItemId = itemId;
        this.activeAudioContentIndex = contentIndex;
        this.activeAudioStartMs = Math.max(now, this.playbackEndMs);
        this.activeAudioTotalMs = 0;
      }
      const pcmBytes = Buffer.from(delta, "base64").byteLength;
      const audioMs = pcmBytes / PCM_BYTES_PER_MS_24K;
      this.activeAudioTotalMs += audioMs;
      const playMs = audioMs / this.speed;
      this.playbackEndMs = Math.max(now, this.playbackEndMs) + playMs;
      this.bumpQuiet(this.playbackEndMs + quietMs);
      for (const chunk of chunkPcmBase64(delta)) {
        this.io.notify("liveVoice.sound", {
          conversation: this.conversation,
          pcm: chunk,
        });
      }
      return;
    }

    if (type === "response.function_call_arguments.done") {
      const callId = typeof msg.call_id === "string" ? msg.call_id : "";
      const name = typeof msg.name === "string" ? msg.name : "";
      const rawArgs = typeof msg.arguments === "string" ? msg.arguments : "";
      if (callId.length > 0 && name.length > 0) {
        this.pendingToolCalls.push({ callId, name, rawArgs });
      }
      return;
    }

    if (type === "response.done") {
      const resp = isObjectRecord(msg.response) ? msg.response : undefined;
      const status =
        typeof resp?.status === "string" ? resp.status : "completed";
      const calls = this.pendingToolCalls.splice(0);
      const spokeThisTurn =
        this.isModelSpeaking || this.currentSaid.trim().length > 0;
      const isCompleted = status === "completed";
      if (isCompleted && calls.some((c) => c.name === "ask_life")) {
        this.turnAsked = true;
      }
      const heardItemId = this.committedHeardItemId ?? this.currentHeardItemId;
      const freshHeard = this.currentHeard.slice(this.heardConsumedLen).trim();
      const wholeHeard = this.currentHeard.trim();
      const heardSnapshot = freshHeard.length > 0 ? freshHeard : wholeHeard;

      this.responseActive = false;
      if (
        isCompleted &&
        calls.length > 0 &&
        calls.every((c) => c.name === "look_up_name")
      ) {
        // The turn goes on with the name: his words stay for the ask or the answer it was looked up for.
        if (this.currentSaid.length > 0) this.currentSaid += " ";
        void this.lookUpNames(calls);
        return;
      }
      if (this.sawVoiceSinceHeard || this.turnAsked) {
        this.currentHeard = "";
        this.committedHeardItemId = undefined;
        this.currentHeardItemId = undefined;
        this.heardConsumedLen = 0;
        this.sawVoiceSinceHeard = false;
      }
      this.endTurn();
      this.io.onTurnComplete?.();

      if (isCompleted) {
        const lookUps = calls.filter((c) => c.name === "look_up_name");
        if (lookUps.length > 0) void this.lookUpNames(lookUps);
        for (const call of calls) {
          if (call.name === "ask_life") {
            void this.handleAskLifeCall(
              call.callId,
              call.rawArgs,
              heardSnapshot,
              heardItemId
            );
          } else if (call.name === "end_conversation") {
            this.handleEndConversationCall(call.callId, spokeThisTurn);
          }
        }
      }
      if (this.pendingGoodbye && spokeThisTurn) {
        this.finishAndNotify("goodbye");
        return;
      }
      if (this.pendingResponseCreate) {
        this.requestResponse();
      }
      return;
    }

    if (type === "error") {
      const errObj = isObjectRecord(msg.error) ? msg.error : undefined;
      const code = typeof errObj?.code === "string" ? errObj.code : "";
      // Ignore benign races when cancelling or overlapping a response.
      if (
        code === "response_cancel_not_active" ||
        code === "conversation_already_has_active_response"
      ) {
        return;
      }
      const message =
        typeof errObj?.message === "string"
          ? errObj.message
          : "ChatGPT Live error.";
      this.finishAndNotify("failed", message);
    }
  }

  /** Every name of one response, then one answer: never on the first name alone. */
  private async lookUpNames(
    calls: readonly { callId: string; rawArgs: string }[]
  ): Promise<void> {
    await Promise.all(
      calls.map(async ({ callId, rawArgs }) => {
        this.sendFunctionOutput(callId, await this.namesFound(rawArgs), false);
      })
    );
    this.requestResponse();
  }

  private async namesFound(rawArgs: string): Promise<Record<string, unknown>> {
    try {
      const args: unknown = JSON.parse(rawArgs);
      const result = await this.io.callHost("host.lookUpName", {
        conversation: this.conversation,
        name: isObjectRecord(args) ? args.name : undefined,
      });
      return isObjectRecord(result) ? result : { names: [] };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async handleAskLifeCall(
    callId: string,
    rawArgs: string,
    heardSnapshot: string,
    heardItemId: string | undefined
  ): Promise<void> {
    let modelWords: string;
    try {
      const parsed: unknown = JSON.parse(rawArgs);
      if (
        !isObjectRecord(parsed) ||
        typeof parsed.words !== "string" ||
        parsed.words.trim().length === 0
      ) {
        this.sendFunctionOutput(
          callId,
          { error: "Invalid arguments for ask_life." },
          true
        );
        return;
      }
      modelWords = parsed.words.trim();
    } catch {
      this.sendFunctionOutput(
        callId,
        { error: "Invalid arguments for ask_life." },
        true
      );
      return;
    }

    const waitMs = this.io.askLifeHeardWaitMs ?? ASK_LIFE_HEARD_WAIT_MS;
    if (waitMs > 0) {
      await Bun.sleep(waitMs);
    }
    if (this.closed) return;

    const lateCompleted =
      heardItemId !== undefined
        ? this.transcriptsByItemId.get(heardItemId)
        : undefined;
    const heard =
      lateCompleted !== undefined && lateCompleted.length > 0
        ? lateCompleted
        : heardSnapshot;
    const words = heard.length > 0 ? heard : modelWords;

    if (words.length === 0) {
      this.sendFunctionOutput(callId, { error: "No words to ask Life." }, true);
      return;
    }

    this.pendingAsks += 1;
    this.startTicksIfNeeded();
    try {
      const result = await this.io.callHost("host.askLife", {
        conversation: this.conversation,
        ...(modelWords.length > 0 && modelWords !== words
          ? { reading: modelWords.slice(0, 8000) }
          : {}),
        words,
      });
      const responsePayload = isObjectRecord(result)
        ? result
        : {
            result:
              typeof result === "string"
                ? result
                : JSON.stringify(result ?? ""),
          };
      this.noteAnswerGiven();
      this.sendFunctionOutput(callId, responsePayload, true);
    } catch (error) {
      this.noteAnswerGiven();
      this.sendFunctionOutput(
        callId,
        { error: error instanceof Error ? error.message : String(error) },
        true
      );
    } finally {
      this.pendingAsks = Math.max(0, this.pendingAsks - 1);
      if (this.pendingAsks === 0) {
        this.stopTicks();
      }
    }
  }

  private sendFunctionOutput(
    callId: string,
    payload: Record<string, unknown>,
    triggerResponse: boolean
  ): void {
    this.sendJson({
      item: {
        call_id: callId,
        output: JSON.stringify(payload),
        type: "function_call_output",
      },
      type: "conversation.item.create",
    });
    if (triggerResponse) {
      this.requestResponse();
    }
  }

  private handleEndConversationCall(
    callId: string,
    alreadySpoke: boolean
  ): void {
    this.pendingGoodbye = true;
    this.sendFunctionOutput(callId, { ok: true }, !alreadySpoke);
    if (this.goodbyeTimer === undefined) {
      const drainMs = this.io.goodbyeDrainMs ?? GOODBYE_DRAIN_MS;
      this.goodbyeTimer = setTimeout(() => {
        this.finishAndNotify("goodbye");
      }, drainMs);
      this.goodbyeTimer.unref();
    }
  }
}

export async function synthesizeOpenAISample(
  apiKey: string,
  voiceId: string,
  language = "Automatic",
  wsBase = DEFAULT_WS_BASE
): Promise<{ pcm: string; sampleRate: number }> {
  const chunks: Buffer[] = [];
  let finishSample: (() => void) | undefined;
  const done = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, SAMPLE_TIMEOUT_MS);
    finishSample = () => {
      clearTimeout(timer);
      resolve();
    };
  });

  const langPrompt =
    language !== "Automatic"
      ? `Speak in ${language}. Say this line naturally, translated:`
      : "Say this line naturally:";
  const sampleLine =
    "Hi, it's me. Your train is at ten, and there's still time for a coffee.";

  const session = new ChatGPTLiveSession({
    apiKey,
    conversation: "sample",
    greets: false,
    instructions: `You are demonstrating your voice. ${langPrompt} "${sampleLine}"`,
    io: {
      callHost: () => Promise.reject(new Error("sample cannot call host")),
      notify: (method, params) => {
        if (
          method === "liveVoice.sound" &&
          isObjectRecord(params) &&
          typeof params.pcm === "string"
        ) {
          chunks.push(Buffer.from(params.pcm, "base64"));
        }
      },
      onTurnComplete: () => {
        finishSample?.();
      },
      wsBase,
    },
    settings: {
      language,
      softTicks: false,
      speed: "Normal",
      voice: voiceId,
    },
  });
  try {
    await session.start();
    session.read(`${langPrompt} "${sampleLine}"`);
    await done;
  } finally {
    session.end();
  }
  const combined = Buffer.concat(chunks);
  if (combined.byteLength === 0) {
    throw new Error("OpenAI returned no sample audio");
  }
  return { pcm: combined.toString("base64"), sampleRate: 24_000 };
}

function runStdioServer(): void {
  let settings: RealtimeSettings = {
    language: "Automatic",
    softTicks: true,
    speed: "Normal",
    voice: "marin",
  };
  let active: ChatGPTLiveSession | null = null;
  let nextHostId = 1;
  const pendingHost = new Map<
    string,
    { reject: (err: Error) => void; resolve: (value: unknown) => void }
  >();

  const send = (msg: Record<string, unknown>): void => {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
  };

  const callHost = (method: string, params: unknown): Promise<unknown> => {
    const id = `oai_${nextHostId++}`;
    return new Promise((resolve, reject) => {
      pendingHost.set(id, { reject, resolve });
      send({ id, method, params });
    });
  };

  const notify = (method: string, params: unknown): void => {
    send({ method, params });
  };

  const apiKey = (): string => (process.env.OPENAI_API_KEY ?? "").trim();

  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;
    let msg: unknown;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (!isObjectRecord(msg)) return;

    if (msg.method === undefined && typeof msg.id === "string") {
      const entry = pendingHost.get(msg.id);
      if (entry !== undefined) {
        pendingHost.delete(msg.id);
        if (
          isObjectRecord(msg.error) &&
          typeof msg.error.message === "string"
        ) {
          entry.reject(new Error(msg.error.message));
        } else {
          entry.resolve(msg.result);
        }
      }
      return;
    }

    const method = typeof msg.method === "string" ? msg.method : "";
    const id = msg.id;
    const params = isObjectRecord(msg.params) ? msg.params : {};

    const respond = (result: unknown): void => {
      if (id !== undefined) send({ id, result });
    };
    const fail = (message: string): void => {
      if (id !== undefined) send({ error: { code: -32_000, message }, id });
    };

    if (method === "initialize") {
      const rawSettings = isObjectRecord(params.settings)
        ? params.settings
        : {};
      settings = {
        language:
          typeof rawSettings.language === "string"
            ? rawSettings.language
            : "Automatic",
        softTicks:
          typeof rawSettings.softTicks === "boolean"
            ? rawSettings.softTicks
            : true,
        speed:
          typeof rawSettings.speed === "string" ? rawSettings.speed : "Normal",
        voice:
          typeof rawSettings.voice === "string" ? rawSettings.voice : "marin",
      };
      respond({ id: "chatgpt-live", name: "ChatGPT Live" });
      return;
    }

    if (method === "liveVoice.voices") {
      respond({ voices: OPENAI_REALTIME_VOICES });
      return;
    }

    if (method === "liveVoice.sample") {
      const voiceId =
        typeof params.voice === "string" ? params.voice : settings.voice;
      if (apiKey().length === 0) {
        fail("OPENAI_API_KEY is not set.");
        return;
      }
      void synthesizeOpenAISample(apiKey(), voiceId, settings.language)
        .then((sample) => respond(sample))
        .catch((err: unknown) =>
          fail(err instanceof Error ? err.message : String(err))
        );
      return;
    }

    if (method === "liveVoice.start") {
      const key = apiKey();
      if (key.length === 0) {
        fail("OPENAI_API_KEY is not set.");
        return;
      }
      active?.end();
      const conversation =
        typeof params.conversation === "string" ? params.conversation : "";
      const instructions =
        typeof params.instructions === "string" ? params.instructions : "";
      const greets = params.greets === true;
      const session = new ChatGPTLiveSession({
        apiKey: key,
        conversation,
        greets,
        instructions,
        io: { callHost, notify },
        settings,
      });
      active = session;
      void session
        .start()
        .then((res) => respond(res))
        .catch((err: unknown) =>
          fail(err instanceof Error ? err.message : String(err))
        );
      return;
    }

    if (method === "liveVoice.hear") {
      if (typeof params.pcm === "string") {
        active?.hear(params.pcm);
      }
      return;
    }

    if (method === "liveVoice.context") {
      if (typeof params.text === "string") {
        active?.context(params.text);
      }
      return;
    }

    if (method === "liveVoice.read") {
      if (typeof params.text === "string") {
        active?.read(params.text);
      }
      return;
    }

    if (method === "liveVoice.end") {
      active?.end();
      active = null;
      return;
    }

    if (id !== undefined) {
      fail(`unknown method "${method}"`);
    }
  });

  rl.on("close", () => {
    active?.end();
    process.exit(0);
  });
}

if (import.meta.main) {
  runStdioServer();
}
