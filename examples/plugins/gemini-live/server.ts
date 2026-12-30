// Zero-dependency Bun stdio JSON-RPC live_voice plugin for Google Gemini Live.
// Privacy: sends microphone audio, recent exchanges with Life, what lands in the Life chat meanwhile, the names a name said aloud sounds like and Life answers to generativelanguage.googleapis.com during a live voice conversation; turn off by disabling or removing the gemini-live plugin.

import { createInterface } from "node:readline";

const MODEL = "models/gemini-live-1";
const DEFAULT_API_BASE = "https://generativelanguage.googleapis.com";
const DEFAULT_WS_BASE = "wss://generativelanguage.googleapis.com";
const BIDI_PATH =
  "/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

const MAX_PCM_CHUNK_BYTES = 60 * 1024;
const SOFT_TICK_INTERVAL_MS = 2_600;
const QUIET_BEFORE_TICK_MS = 1_500;
const ASK_LIFE_HEARD_WAIT_MS = 150;
const MAX_EXCHANGE_CHARS = 8_000;
const GOODBYE_DRAIN_MS = 8_000;
const SETUP_TIMEOUT_MS = 12_000;
const SAMPLE_TIMEOUT_MS = 12_000;
const PCM_BYTES_PER_MS_24K = 48; // 24,000 samples/s * 2 bytes / 1000 ms

const SPEED_MAP: Record<string, number> = {
  Faster: 1.15,
  Fastest: 1.3,
  Normal: 1,
  Slower: 0.85,
};

export const LANGUAGE_CODE_MAP: Record<string, string> = {
  Arabic: "ar-XA",
  Dutch: "nl-NL",
  "English (UK)": "en-GB",
  "English (US)": "en-US",
  French: "fr-FR",
  German: "de-DE",
  Hindi: "hi-IN",
  Italian: "it-IT",
  Japanese: "ja-JP",
  Korean: "ko-KR",
  "Mandarin Chinese": "cmn-CN",
  Polish: "pl-PL",
  "Portuguese (Brazil)": "pt-BR",
  Russian: "ru-RU",
  Spanish: "es-419",
  Swedish: "sv-SE",
  Thai: "th-TH",
  Turkish: "tr-TR",
  Vietnamese: "vi-VN",
};

const FALLBACK_VOICES = [
  { detail: "Breezy and light", id: "aoede", name: "Aoede" },
  { detail: "Bright and upbeat", id: "puck", name: "Puck" },
  { detail: "Informative and calm", id: "charon", name: "Charon" },
  { detail: "Firm and clear", id: "kore", name: "Kore" },
  { detail: "Excitable and warm", id: "fenrir", name: "Fenrir" },
  { detail: "Youthful and lively", id: "leda", name: "Leda" },
  { detail: "Steady and deep", id: "orus", name: "Orus" },
  { detail: "Bright and expressive", id: "zephyr", name: "Zephyr" },
];

export interface PluginSettings {
  language: string;
  softTicks: boolean;
  speed: string;
  voice: string;
}

export interface LiveVoiceIO {
  apiBase?: string;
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

/** Generates a 40 ms quiet Hann-windowed 392 Hz sine tone at 24 kHz 16-bit mono PCM (peak 0.018 full scale). */
export function buildSoftTickPcm(): string {
  const sampleRate = 24_000;
  const durationMs = 40;
  const samples = Math.floor((sampleRate * durationMs) / 1000);
  const buf = Buffer.alloc(samples * 2);
  const amplitude = Math.round(32_767 * 0.018);
  const freq = 392;
  for (let i = 0; i < samples; i += 1) {
    const window = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (samples - 1)));
    const sample = Math.round(
      amplitude * window * Math.sin((2 * Math.PI * freq * i) / sampleRate)
    );
    buf.writeInt16LE(sample, i * 2);
  }
  return buf.toString("base64");
}

const SOFT_TICK_PCM = buildSoftTickPcm();

const LOCALE_PREFIX_RE = /^[a-z]{2,3}-[a-z0-9]{2,4}-/i;
const TRAILING_DIGITS_RE = /-\d+$/;
const utf8Decoder = new TextDecoder();

function titleCase(id: string): string {
  return id.length === 0 ? id : `${id[0]?.toUpperCase() ?? ""}${id.slice(1)}`;
}

export interface RawGeminiVoice {
  description?: string;
  displayName?: string;
  display_name?: string;
  gender?: string;
  id?: string;
  language_code?: string;
  name?: string;
  pitch?: string;
}

/** One voice as Life shows it (`liveVoice.voices`). */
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

const AGE_RE = /\b(\d{1,3})-year-old\b/;
const PLACE_RE = /\bfrom (?:the )?([^.,]+)[^.]*\./i;
const SOUND_RE = /\b(?:voice is|voice has|sounds|tone is) ([^.]+)\.?\s*$/i;
const GENDERS = ["female", "male", "neutral"] as const;
const PITCHES = ["high", "low", "medium"] as const;

/**
 * Every Gemini voice. The named ones ("Aoede") speak any language. The others are made for one, and Google numbers them
 * ("Authoritative Advisor 7"), so each is named by how its description says it sounds.
 */
export function listGeminiVoices(
  rawVoices: readonly RawGeminiVoice[]
): ListedVoice[] {
  const seen = new Set<string>();
  return rawVoices.flatMap((item) => {
    const rawId = (item.id ?? item.name ?? "").replace(/^voices\//, "").trim();
    const id = rawId.toLowerCase();
    if (id.length === 0 || seen.has(id)) return [];
    const isLocalized = LOCALE_PREFIX_RE.test(id);
    // An older take of a named voice ("aoede-2").
    if (!isLocalized && TRAILING_DIGITS_RE.test(id)) return [];
    seen.add(id);
    const description = item.description?.trim() ?? "";
    const displayName = (item.display_name ?? item.displayName)?.trim() ?? "";
    const gender = GENDERS.find((g) => g === item.gender?.toLowerCase());
    const pitch = PITCHES.find((p) => p === item.pitch?.toLowerCase());
    const traits = {
      ...(gender === undefined ? {} : { gender }),
      ...(pitch === undefined ? {} : { pitch }),
    };
    const ownName = displayName.length > 0 ? displayName : titleCase(rawId);
    if (!isLocalized) {
      // "Soft, calm, and soothing voice with a higher pitch. Recommended for…"
      const detail = description.split(" voice")[0]?.slice(0, 200) ?? "";
      return [
        {
          ...traits,
          ...(detail.length > 0 ? { detail } : {}),
          id,
          name: ownName,
        },
      ];
    }
    const age = Number(AGE_RE.exec(description)?.[1] ?? 0);
    const place = PLACE_RE.exec(description)?.[1]?.trim().slice(0, 60) ?? "";
    const sound = SOUND_RE.exec(description)?.[1]?.trim().slice(0, 120) ?? "";
    return [
      {
        ...traits,
        ...(age > 0 && age <= 120 ? { age } : {}),
        id,
        language: item.language_code ?? id.split("-").slice(0, 2).join("-"),
        name: sound.length > 0 ? titleCase(sound) : ownName,
        ...(place.length > 0 ? { place } : {}),
      },
    ];
  });
}

/** The language a voice is made for, in English ("French"); none for a voice that speaks any. */
export function languageOfVoice(voiceId: string): string | undefined {
  return LOCALE_PREFIX_RE.test(voiceId)
    ? new Intl.DisplayNames("en", { type: "language" }).of(
        voiceId.split("-")[0] ?? ""
      )
    : undefined;
}

function splitPcmBase64(b64: string): string[] {
  const raw = Buffer.from(b64, "base64");
  if (raw.byteLength === 0) return [];
  if (raw.byteLength <= MAX_PCM_CHUNK_BYTES) return [b64];
  const chunks: string[] = [];
  for (let offset = 0; offset < raw.byteLength; offset += MAX_PCM_CHUNK_BYTES) {
    const slice = raw.subarray(
      offset,
      Math.min(raw.byteLength, offset + MAX_PCM_CHUNK_BYTES)
    );
    if (slice.byteLength >= 2) {
      chunks.push(
        slice
          .subarray(0, slice.byteLength - (slice.byteLength % 2))
          .toString("base64")
      );
    }
  }
  return chunks;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function voiceNameForGemini(voiceId: string): string {
  const trimmed = voiceId.trim();
  if (trimmed.length === 0) return "Aoede";
  if (trimmed.includes("-")) return trimmed;
  return titleCase(trimmed);
}

function decodeWsMessageSync(
  data: unknown
): Record<string, unknown> | undefined {
  try {
    let text: string;
    if (typeof data === "string") {
      text = data;
    } else if (data instanceof ArrayBuffer) {
      text = utf8Decoder.decode(data);
    } else if (ArrayBuffer.isView(data)) {
      text = utf8Decoder.decode(data);
    } else {
      return undefined;
    }
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export class GeminiLiveSession {
  private readonly apiKey: string;
  private closed = false;
  private readonly conversation: string;
  private currentHeard = "";
  private currentSaid = "";
  private goodbyeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly greets: boolean;
  private heardConsumedLen = 0;
  private readonly instructions: string;
  private readonly io: LiveVoiceIO;
  private isModelSpeaking = false;
  private pendingAsks = 0;
  private pendingGoodbye = false;
  private playbackEndMs = 0;
  private quietUntilMs = 0;
  private renewing = false;
  private resumptionHandle: string | undefined;
  private sawVoiceSinceHeard = false;
  private readonly settings: PluginSettings;
  private socket: WebSocket | null = null;
  private readonly speed: number;
  private tickTimer: ReturnType<typeof setInterval> | undefined;
  /** News from his chat that came while the voice spoke: given to it once it stops. */
  private readonly waitingNews: string[] = [];
  /** What he said that this turn answers, set when the voice first speaks in it. */
  private turnHeard: string | undefined;
  /** Whether this turn asked Life, so Life's own entry holds it. */
  private turnAsked = false;
  /** Whether this turn tells an answer of Life's, already in his chat. */
  private turnTellsAnswer = false;
  private nextTurnTellsAnswer = false;

  constructor(params: {
    apiKey: string;
    conversation: string;
    greets: boolean;
    instructions: string;
    io: LiveVoiceIO;
    settings: PluginSettings;
  }) {
    this.apiKey = params.apiKey;
    this.conversation = params.conversation;
    this.greets = params.greets;
    this.instructions = params.instructions;
    this.io = params.io;
    this.settings = params.settings;
    this.speed = SPEED_MAP[params.settings.speed] ?? 1;
  }

  private nowMs(): number {
    return this.io.now?.() ?? Date.now();
  }

  private bumpQuiet(untilMs: number): void {
    if (untilMs > this.quietUntilMs) {
      this.quietUntilMs = untilMs;
    }
  }

  private buildSetupPayload(): Record<string, unknown> {
    const languageCode = LANGUAGE_CODE_MAP[this.settings.language];
    const languageLine =
      this.settings.language !== "Automatic"
        ? `\n\nPrimary language/accent: ${this.settings.language}.`
        : "";
    return {
      setup: {
        contextWindowCompression: { slidingWindow: {} },
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            ...(languageCode !== undefined ? { languageCode } : {}),
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: voiceNameForGemini(this.settings.voice),
              },
            },
          },
          thinkingConfig: { thinkingLevel: "MINIMAL" },
        },
        // No `customVocabulary`: a hint the transcriber can write down as his words.
        inputAudioTranscription: {},
        model: MODEL,
        outputAudioTranscription: {},
        realtimeInputConfig: {
          activityHandling: "START_OF_ACTIVITY_INTERRUPTS",
          automaticActivityDetection: {
            endOfSpeechSensitivity: "END_SENSITIVITY_HIGH",
            prefixPaddingMs: 200,
            silenceDurationMs: 550,
            startOfSpeechSensitivity: "START_SENSITIVITY_HIGH",
          },
        },
        sessionResumption:
          this.resumptionHandle !== undefined
            ? { handle: this.resumptionHandle }
            : {},
        systemInstruction: {
          parts: [{ text: `${this.instructions}${languageLine}` }],
        },
        tools: [
          {
            functionDeclarations: [
              {
                behavior: "NON_BLOCKING",
                description:
                  "Ask Life a question or pass a request from the user to Life.",
                name: "ask_life",
                parameters: {
                  properties: {
                    words: {
                      description:
                        "The user's question or request, as you understood it. Life also gets the transcript.",
                      type: "STRING",
                    },
                  },
                  required: ["words"],
                  type: "OBJECT",
                },
              },
              {
                // Blocking: it answers in milliseconds, and the voice needs the name before it goes on.
                description:
                  "Look up the name of a person, organization or project the user said, as you heard it. Answers at once with the known names that sound like it, best first.",
                name: "look_up_name",
                parameters: {
                  properties: {
                    name: {
                      description: "The name as you heard it.",
                      type: "STRING",
                    },
                  },
                  required: ["name"],
                  type: "OBJECT",
                },
              },
              {
                behavior: "NON_BLOCKING",
                description:
                  "End the voice conversation after saying a brief goodbye.",
                name: "end_conversation",
                parameters: {
                  properties: {},
                  type: "OBJECT",
                },
              },
            ],
          },
        ],
      },
    };
  }

  private wsUrl(): string {
    const base = (this.io.wsBase ?? DEFAULT_WS_BASE).replace(/\/$/, "");
    return `${base}${BIDI_PATH}?key=${encodeURIComponent(this.apiKey)}`;
  }

  async start(): Promise<{ speed: number }> {
    await this.connectSocket(false);
    if (this.greets && !this.closed) {
      this.sendJson({
        clientContent: {
          turnComplete: true,
          turns: [
            {
              parts: [
                {
                  text: "Greet the user briefly to start the voice conversation.",
                },
              ],
              role: "user",
            },
          ],
        },
      });
    }
    return { speed: this.speed };
  }

  private connectSocket(isRenewal: boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl());
      ws.binaryType = "arraybuffer";
      let setupDone = false;
      const timer = setTimeout(() => {
        if (!setupDone) {
          ws.close();
          reject(new Error("Gemini Live setup timed out"));
        }
      }, SETUP_TIMEOUT_MS);

      ws.addEventListener("open", () => {
        ws.send(JSON.stringify(this.buildSetupPayload()));
      });

      ws.addEventListener("message", (event) => {
        const parsed = decodeWsMessageSync(event.data);
        if (parsed === undefined) return;
        if (!setupDone && "setupComplete" in parsed) {
          setupDone = true;
          clearTimeout(timer);
          const old = this.socket;
          this.socket = ws;
          this.renewing = false;
          if (isRenewal && old !== null && old !== ws) {
            try {
              old.close();
            } catch {
              // Already closed.
            }
          }
          resolve();
          return;
        }
        if (this.socket === ws) {
          this.handleServerMessage(parsed);
        }
      });

      ws.addEventListener("error", () => {
        if (!setupDone) {
          clearTimeout(timer);
          reject(new Error("Gemini Live socket error"));
        }
      });

      ws.addEventListener("close", () => {
        clearTimeout(timer);
        if (!setupDone) {
          reject(new Error("Gemini Live socket closed before setup"));
          return;
        }
        if (this.closed || this.socket !== ws) return;
        if (this.pendingGoodbye) {
          this.finishAndNotify("goodbye");
          return;
        }
        if (this.resumptionHandle !== undefined && !this.renewing) {
          void this.renewSession();
          return;
        }
        this.finishAndNotify("provider");
      });
    });
  }

  private async renewSession(): Promise<void> {
    if (this.closed || this.renewing) return;
    this.renewing = true;
    try {
      await this.connectSocket(true);
    } catch {
      this.renewing = false;
      this.finishAndNotify("provider", "Voice connection ended.");
    }
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (this.closed || this.socket === null) return;
    if (this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(payload));
    }
  }

  hear(pcm: string): void {
    if (this.closed) return;
    this.sendJson({
      realtimeInput: {
        audio: {
          data: pcm,
          mimeType: "audio/pcm;rate=16000",
        },
      },
    });
  }

  read(text: string): void {
    if (this.closed) return;
    const quietMs = this.io.quietBeforeTickMs ?? QUIET_BEFORE_TICK_MS;
    this.bumpQuiet(this.nowMs() + quietMs);
    this.currentHeard = text;
    this.heardConsumedLen = 0;
    this.sawVoiceSinceHeard = false;
    this.sendJson({
      clientContent: {
        turnComplete: true,
        turns: [{ parts: [{ text }], role: "user" }],
      },
    });
  }

  /** Gives the voice what landed in his chat, for it to know and not to answer (`turnComplete: false` makes no sound). */
  context(text: string): void {
    if (this.closed) return;
    if (this.isModelSpeaking) {
      this.waitingNews.push(text);
      return;
    }
    this.sendJson({
      clientContent: {
        turnComplete: false,
        turns: [{ parts: [{ text: `[Chat]\n${text}` }], role: "user" }],
      },
    });
  }

  private noteVoice(): void {
    this.sawVoiceSinceHeard = true;
    this.turnHeard ??= this.currentHeard.trim();
  }

  /** Marks Life's answer as what the voice tells next: this turn, or the one after when it is already speaking. */
  private noteAnswerGiven(): void {
    if (this.isModelSpeaking) this.nextTurnTellsAnswer = true;
    else this.turnTellsAnswer = true;
  }

  /** Ends a turn, spoken out or cut off: what the voice answered by itself goes to Life, once, then the turn is forgotten. */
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
    // A cut turn completes a second time, with nothing spoken: the answer is still to be told.
    if (spoke) {
      this.turnTellsAnswer = this.nextTurnTellsAnswer;
      this.nextTurnTellsAnswer = false;
    }
    for (const text of this.waitingNews.splice(0)) this.context(text);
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
    reason: "goodbye" | "provider" | "failed",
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

  private handleServerMessage(msg: Record<string, unknown>): void {
    if (this.closed) return;
    const now = this.nowMs();
    const quietMs = this.io.quietBeforeTickMs ?? QUIET_BEFORE_TICK_MS;

    const resumption = msg.sessionResumptionUpdate;
    if (
      isRecord(resumption) &&
      resumption.resumable !== false &&
      typeof resumption.newHandle === "string" &&
      resumption.newHandle.length > 0
    ) {
      this.resumptionHandle = resumption.newHandle;
    }

    if (
      "goAway" in msg &&
      this.resumptionHandle !== undefined &&
      !this.renewing
    ) {
      void this.renewSession();
    }

    const toolCall = msg.toolCall;
    if (isRecord(toolCall) && Array.isArray(toolCall.functionCalls)) {
      for (const call of toolCall.functionCalls) {
        if (!isRecord(call)) continue;
        const callId = typeof call.id === "string" ? call.id : "";
        const name = typeof call.name === "string" ? call.name : "";
        const args = isRecord(call.args) ? call.args : {};
        if (name === "ask_life") {
          this.turnAsked = true;
          void this.handleAskLifeCall(callId, args);
        } else if (name === "look_up_name") {
          void this.handleLookUpNameCall(callId, args);
        } else if (name === "end_conversation") {
          this.handleEndConversationCall(callId);
        }
      }
    }

    const content = msg.serverContent;
    if (!isRecord(content)) return;

    if (content.interrupted === true) {
      this.endTurn();
      this.playbackEndMs = now;
      this.bumpQuiet(now + quietMs);
      this.io.notify("liveVoice.interrupted", {
        conversation: this.conversation,
      });
    }

    const inputTx = content.inputTranscription;
    if (
      isRecord(inputTx) &&
      typeof inputTx.text === "string" &&
      inputTx.text.length > 0
    ) {
      if (this.sawVoiceSinceHeard) {
        this.currentHeard = "";
        this.heardConsumedLen = 0;
        this.sawVoiceSinceHeard = false;
      }
      this.currentHeard += inputTx.text;
      this.bumpQuiet(now + quietMs);
      this.io.notify("liveVoice.heard", {
        conversation: this.conversation,
        text: this.currentHeard.trim(),
      });
    }

    const outputTx = content.outputTranscription;
    if (
      isRecord(outputTx) &&
      typeof outputTx.text === "string" &&
      outputTx.text.length > 0
    ) {
      this.noteVoice();
      this.currentSaid += outputTx.text;
      this.bumpQuiet(now + quietMs);
      this.io.notify("liveVoice.said", {
        conversation: this.conversation,
        text: this.currentSaid.trim(),
      });
    }

    const modelTurn = content.modelTurn;
    if (isRecord(modelTurn) && Array.isArray(modelTurn.parts)) {
      for (const part of modelTurn.parts) {
        if (!isRecord(part) || !isRecord(part.inlineData)) continue;
        const data = part.inlineData.data;
        if (typeof data !== "string" || data.length === 0) continue;
        this.isModelSpeaking = true;
        this.noteVoice();
        const pcmBytes = Buffer.from(data, "base64").byteLength;
        const playMs = pcmBytes / PCM_BYTES_PER_MS_24K / this.speed;
        this.playbackEndMs = Math.max(now, this.playbackEndMs) + playMs;
        this.bumpQuiet(this.playbackEndMs + quietMs);
        for (const chunk of splitPcmBase64(data)) {
          this.io.notify("liveVoice.sound", {
            conversation: this.conversation,
            pcm: chunk,
          });
        }
      }
    }

    if (content.turnComplete === true) {
      // Words he said over the voice open the next turn: only answered ones are forgotten.
      if (this.sawVoiceSinceHeard || this.turnAsked) {
        this.currentHeard = "";
        this.heardConsumedLen = 0;
        this.sawVoiceSinceHeard = false;
      }
      this.endTurn();
      this.io.onTurnComplete?.();
      if (this.pendingGoodbye) {
        this.finishAndNotify("goodbye");
      }
    }
  }

  private async handleLookUpNameCall(
    callId: string,
    args: Record<string, unknown>
  ): Promise<void> {
    let found: Record<string, unknown>;
    try {
      const result = await this.io.callHost("host.lookUpName", {
        conversation: this.conversation,
        name: args.name,
      });
      found = isRecord(result) ? result : { names: [] };
    } catch (error) {
      found = { error: error instanceof Error ? error.message : String(error) };
    }
    if (this.closed) return;
    this.sendJson({
      toolResponse: {
        functionResponses: [
          { id: callId, name: "look_up_name", response: found },
        ],
      },
    });
  }

  private async handleAskLifeCall(
    callId: string,
    args: Record<string, unknown>
  ): Promise<void> {
    // Wait briefly for trailing inputTranscription pieces of the same turn to land.
    const waitMs = this.io.askLifeHeardWaitMs ?? ASK_LIFE_HEARD_WAIT_MS;
    if (waitMs > 0) {
      await Bun.sleep(waitMs);
    }
    if (this.closed) return;

    const modelWords = typeof args.words === "string" ? args.words.trim() : "";
    const freshHeard = this.currentHeard.slice(this.heardConsumedLen).trim();
    const wholeHeard = this.currentHeard.trim();
    const heard = freshHeard.length > 0 ? freshHeard : wholeHeard;
    this.heardConsumedLen = this.currentHeard.length;
    const words = heard.length > 0 ? heard : modelWords;

    if (words.length === 0) {
      this.sendJson({
        toolResponse: {
          functionResponses: [
            {
              id: callId,
              name: "ask_life",
              response: { error: "No words to ask Life." },
              scheduling: "WHEN_IDLE",
            },
          ],
        },
      });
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
      const responsePayload = isRecord(result)
        ? result
        : {
            result:
              typeof result === "string"
                ? result
                : JSON.stringify(result ?? ""),
          };
      this.noteAnswerGiven();
      this.sendJson({
        toolResponse: {
          functionResponses: [
            {
              id: callId,
              name: "ask_life",
              response: responsePayload,
              scheduling: "WHEN_IDLE",
            },
          ],
        },
      });
    } catch (error) {
      this.noteAnswerGiven();
      this.sendJson({
        toolResponse: {
          functionResponses: [
            {
              id: callId,
              name: "ask_life",
              response: {
                error: error instanceof Error ? error.message : String(error),
              },
              scheduling: "WHEN_IDLE",
            },
          ],
        },
      });
    } finally {
      this.pendingAsks = Math.max(0, this.pendingAsks - 1);
      if (this.pendingAsks === 0) {
        this.stopTicks();
      }
    }
  }

  private handleEndConversationCall(callId: string): void {
    this.pendingGoodbye = true;
    this.sendJson({
      toolResponse: {
        functionResponses: [
          {
            id: callId,
            name: "end_conversation",
            response: { ok: true },
            scheduling: "SILENT",
          },
        ],
      },
    });
    if (this.goodbyeTimer === undefined) {
      const drainMs = this.io.goodbyeDrainMs ?? GOODBYE_DRAIN_MS;
      this.goodbyeTimer = setTimeout(() => {
        this.finishAndNotify("goodbye");
      }, drainMs);
      this.goodbyeTimer.unref();
    }
  }
}

export async function fetchGeminiVoices(
  apiKey: string,
  apiBase = DEFAULT_API_BASE
): Promise<ListedVoice[]> {
  if (apiKey.length === 0) return FALLBACK_VOICES;
  try {
    const rawVoices: RawGeminiVoice[] = [];
    let pageToken = "";
    for (let page = 0; page < 5; page += 1) {
      const qs =
        pageToken.length > 0
          ? `?type=prebuilt&pageSize=1000&pageToken=${encodeURIComponent(pageToken)}`
          : "?type=prebuilt&pageSize=1000";
      const res = await fetch(
        `${apiBase.replace(/\/$/, "")}/v1beta/voices${qs}`,
        {
          headers: { "x-goog-api-key": apiKey },
          signal: AbortSignal.timeout(8_000),
        }
      );
      if (!res.ok) break;
      const body: unknown = await res.json();
      if (!isRecord(body) || !Array.isArray(body.voices)) break;
      for (const v of body.voices) {
        if (!isRecord(v)) continue;
        rawVoices.push({
          ...(typeof v.description === "string"
            ? { description: v.description }
            : {}),
          ...(typeof v.displayName === "string"
            ? { displayName: v.displayName }
            : {}),
          ...(typeof v.display_name === "string"
            ? { display_name: v.display_name }
            : {}),
          ...(typeof v.gender === "string" ? { gender: v.gender } : {}),
          ...(typeof v.id === "string" ? { id: v.id } : {}),
          ...(typeof v.language_code === "string"
            ? { language_code: v.language_code }
            : {}),
          ...(typeof v.name === "string" ? { name: v.name } : {}),
          ...(typeof v.pitch === "string" ? { pitch: v.pitch } : {}),
        });
      }
      const next =
        typeof body.next_page_token === "string"
          ? body.next_page_token
          : typeof body.nextPageToken === "string"
            ? body.nextPageToken
            : "";
      if (next.length === 0) break;
      pageToken = next;
    }
    const listed = listGeminiVoices(rawVoices);
    return listed.length > 0 ? listed : FALLBACK_VOICES;
  } catch {
    return FALLBACK_VOICES;
  }
}

export async function synthesizeGeminiSample(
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

  // A voice made for one language is heard in it, whatever he set.
  const spoken = languageOfVoice(voiceId) ?? language;
  const langPrompt =
    spoken !== "Automatic"
      ? `Speak in ${spoken}. Say this line naturally, translated:`
      : "Say this line naturally:";
  const sampleLine =
    "Hi, it's me. Your train is at ten, and there's still time for a coffee.";

  const session = new GeminiLiveSession({
    apiKey,
    conversation: "sample",
    greets: false,
    instructions: `You are demonstrating your voice. ${langPrompt} "${sampleLine}"`,
    io: {
      callHost: () => Promise.reject(new Error("sample cannot call host")),
      notify: (method, params) => {
        if (
          method === "liveVoice.sound" &&
          isRecord(params) &&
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
    throw new Error("Gemini returned no sample audio");
  }
  return { pcm: combined.toString("base64"), sampleRate: 24_000 };
}

function runStdioServer(): void {
  let settings: PluginSettings = {
    language: "Automatic",
    softTicks: true,
    speed: "Normal",
    voice: "aoede",
  };
  let active: GeminiLiveSession | null = null;
  let nextHostId = 1;
  const pendingHost = new Map<
    string,
    { reject: (err: Error) => void; resolve: (value: unknown) => void }
  >();

  const send = (msg: Record<string, unknown>): void => {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
  };

  const callHost = (method: string, params: unknown): Promise<unknown> => {
    const id = `gl_${nextHostId++}`;
    return new Promise((resolve, reject) => {
      pendingHost.set(id, { reject, resolve });
      send({ id, method, params });
    });
  };

  const notify = (method: string, params: unknown): void => {
    send({ method, params });
  };

  const apiKey = (): string => (process.env.GEMINI_API_KEY ?? "").trim();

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
    if (!isRecord(msg)) return;

    if (msg.method === undefined && typeof msg.id === "string") {
      const entry = pendingHost.get(msg.id);
      if (entry !== undefined) {
        pendingHost.delete(msg.id);
        if (isRecord(msg.error) && typeof msg.error.message === "string") {
          entry.reject(new Error(msg.error.message));
        } else {
          entry.resolve(msg.result);
        }
      }
      return;
    }

    const method = typeof msg.method === "string" ? msg.method : "";
    const id = msg.id;
    const params = isRecord(msg.params) ? msg.params : {};

    const respond = (result: unknown): void => {
      if (id !== undefined) send({ id, result });
    };
    const fail = (message: string): void => {
      if (id !== undefined) send({ error: { code: -32_000, message }, id });
    };

    if (method === "initialize") {
      const rawSettings = isRecord(params.settings) ? params.settings : {};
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
          typeof rawSettings.voice === "string" ? rawSettings.voice : "aoede",
      };
      respond({ id: "gemini-live", name: "Gemini Live" });
      return;
    }

    if (method === "liveVoice.voices") {
      void fetchGeminiVoices(apiKey())
        .then((voices) => respond({ voices }))
        .catch((err: unknown) =>
          fail(err instanceof Error ? err.message : String(err))
        );
      return;
    }

    if (method === "liveVoice.sample") {
      const voiceId =
        typeof params.voice === "string" ? params.voice : settings.voice;
      if (apiKey().length === 0) {
        fail("GEMINI_API_KEY is not set.");
        return;
      }
      void synthesizeGeminiSample(apiKey(), voiceId, settings.language)
        .then((sample) => respond(sample))
        .catch((err: unknown) =>
          fail(err instanceof Error ? err.message : String(err))
        );
      return;
    }

    if (method === "liveVoice.start") {
      const key = apiKey();
      if (key.length === 0) {
        fail("GEMINI_API_KEY is not set.");
        return;
      }
      active?.end();
      const conversation =
        typeof params.conversation === "string" ? params.conversation : "";
      const instructions =
        typeof params.instructions === "string" ? params.instructions : "";
      const greets = params.greets === true;
      const session = new GeminiLiveSession({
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
