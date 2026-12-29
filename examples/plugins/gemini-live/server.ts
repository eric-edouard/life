// Zero-dependency Bun stdio JSON-RPC live_voice plugin for Google Gemini Live.
// Privacy: sends microphone audio, recent Life context, contact names and Life answers to generativelanguage.googleapis.com during a live voice conversation; turn off by disabling or removing the gemini-live plugin.

import { createInterface } from "node:readline";

const MODEL = "models/gemini-live-1";
const DEFAULT_API_BASE = "https://generativelanguage.googleapis.com";
const DEFAULT_WS_BASE = "wss://generativelanguage.googleapis.com";
const BIDI_PATH =
  "/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

const MAX_PCM_CHUNK_BYTES = 60 * 1024;
const SOFT_TICK_INTERVAL_MS = 2_600;
const GOODBYE_DRAIN_MS = 2_000;
const SETUP_TIMEOUT_MS = 15_000;
const SAMPLE_TIMEOUT_MS = 12_000;

const SPEED_MAP: Record<string, number> = {
  Faster: 1.15,
  Fastest: 1.3,
  Normal: 1,
  Slower: 0.85,
};

const LANGUAGE_LOCALE_PREFIX: Record<string, string> = {
  Arabic: "ar-",
  Dutch: "nl-",
  "English (UK)": "en-gb-",
  "English (US)": "en-us-",
  French: "fr-",
  German: "de-",
  Hindi: "hi-",
  Italian: "it-",
  Japanese: "ja-",
  Korean: "ko-",
  "Mandarin Chinese": "cmn-",
  Polish: "pl-",
  "Portuguese (Brazil)": "pt-br-",
  Russian: "ru-",
  Spanish: "es-",
  Swedish: "sv-",
  Thai: "th-",
  Turkish: "tr-",
  Vietnamese: "vi-",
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
  callHost: (method: string, params: unknown) => Promise<unknown>;
  notify: (method: string, params: unknown) => void;
  tickIntervalMs?: number;
  wsBase?: string;
}

/** Generates a 25 ms quiet Hann-windowed 520 Hz sine tone at 24 kHz 16-bit mono PCM. */
export function buildSoftTickPcm(): string {
  const sampleRate = 24_000;
  const durationMs = 25;
  const samples = Math.floor((sampleRate * durationMs) / 1000);
  const buf = Buffer.alloc(samples * 2);
  const amplitude = 360;
  const freq = 520;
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

const LOCALE_PREFIX_RE = /^[a-z]{2,3}-[a-z]{2}-/i;
const TRAILING_DIGITS_RE = /-\d+$/;

function titleCase(id: string): string {
  return id.length === 0 ? id : `${id[0]?.toUpperCase() ?? ""}${id.slice(1)}`;
}

/** Filters Gemini prebuilt voices to the main non-numbered voices plus the chosen language's locale voices. */
export function filterGeminiVoices(
  rawVoices: readonly {
    description?: string;
    displayName?: string;
    display_name?: string;
    id?: string;
    name?: string;
  }[],
  language: string
): { detail?: string; id: string; name: string }[] {
  const localePrefix = LANGUAGE_LOCALE_PREFIX[language]?.toLowerCase();
  const seen = new Set<string>();
  const base: { detail?: string; id: string; name: string }[] = [];
  const localized: { detail?: string; id: string; name: string }[] = [];

  for (const item of rawVoices) {
    const rawName = (item.id ?? item.name ?? "")
      .replace(/^voices\//, "")
      .trim();
    if (rawName.length === 0 || TRAILING_DIGITS_RE.test(rawName)) continue;
    const id = rawName.toLowerCase();
    if (seen.has(id)) continue;
    const isLocalized = LOCALE_PREFIX_RE.test(id);
    const displayName = (item.display_name ?? item.displayName)?.trim();
    if (!isLocalized) {
      seen.add(id);
      base.push({
        ...(item.description !== undefined && item.description.length > 0
          ? { detail: item.description.slice(0, 200) }
          : {}),
        id,
        name:
          displayName !== undefined && displayName.length > 0
            ? displayName
            : titleCase(id),
      });
    } else if (localePrefix !== undefined && id.startsWith(localePrefix)) {
      seen.add(id);
      localized.push({
        ...(item.description !== undefined && item.description.length > 0
          ? { detail: item.description.slice(0, 200) }
          : {}),
        id,
        name:
          displayName !== undefined && displayName.length > 0
            ? displayName
            : rawName,
      });
    }
  }
  return [...base, ...localized].slice(0, 100);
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

export class GeminiLiveSession {
  private readonly apiKey: string;
  private closed = false;
  private readonly conversation: string;
  private currentHeard = "";
  private currentSaid = "";
  private goodbyeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly greets: boolean;
  private readonly instructions: string;
  private readonly io: LiveVoiceIO;
  private isModelSpeaking = false;
  private lastHeardForAsk = "";
  private readonly names: readonly string[];
  private pendingAsks = 0;
  private pendingGoodbye = false;
  private renewing = false;
  private resumptionHandle: string | undefined;
  private readonly settings: PluginSettings;
  private socket: WebSocket | null = null;
  private tickTimer: ReturnType<typeof setInterval> | undefined;

  constructor(params: {
    apiKey: string;
    conversation: string;
    greets: boolean;
    instructions: string;
    io: LiveVoiceIO;
    names: readonly string[];
    settings: PluginSettings;
  }) {
    this.apiKey = params.apiKey;
    this.conversation = params.conversation;
    this.greets = params.greets;
    this.instructions = params.instructions;
    this.io = params.io;
    this.names = params.names.slice(0, 100);
    this.settings = params.settings;
  }

  private buildSetupPayload(): Record<string, unknown> {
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
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: voiceNameForGemini(this.settings.voice),
              },
            },
          },
          thinkingConfig: { thinkingLevel: "MINIMAL" },
        },
        inputAudioTranscription:
          this.names.length > 0 ? { customVocabulary: [...this.names] } : {},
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
                      description: "The user's question or request for Life.",
                      type: "STRING",
                    },
                  },
                  required: ["words"],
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
    return { speed: SPEED_MAP[this.settings.speed] ?? 1 };
  }

  private connectSocket(isRenewal: boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl());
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
        void this.decodeMessageData(event.data).then((parsed) => {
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

  private async decodeMessageData(
    data: unknown
  ): Promise<Record<string, unknown> | undefined> {
    try {
      let text: string;
      if (typeof data === "string") {
        text = data;
      } else if (data instanceof Blob) {
        text = await data.text();
      } else if (data instanceof ArrayBuffer) {
        text = new TextDecoder().decode(data);
      } else if (ArrayBuffer.isView(data)) {
        text = new TextDecoder().decode(data);
      } else {
        return undefined;
      }
      const parsed: unknown = JSON.parse(text);
      return isRecord(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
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
    this.lastHeardForAsk = text;
    this.sendJson({
      clientContent: {
        turnComplete: true,
        turns: [{ parts: [{ text }], role: "user" }],
      },
    });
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
      if (this.closed || this.pendingAsks <= 0 || this.isModelSpeaking) return;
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
          void this.handleAskLifeCall(callId, args);
        } else if (name === "end_conversation") {
          this.handleEndConversationCall(callId);
        }
      }
    }

    const content = msg.serverContent;
    if (!isRecord(content)) return;

    if (content.interrupted === true) {
      this.isModelSpeaking = false;
      this.currentSaid = "";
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
      this.currentHeard += inputTx.text;
      this.lastHeardForAsk = this.currentHeard;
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
      this.currentSaid += outputTx.text;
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
        for (const chunk of splitPcmBase64(data)) {
          this.io.notify("liveVoice.sound", {
            conversation: this.conversation,
            pcm: chunk,
          });
        }
      }
    }

    if (content.turnComplete === true) {
      this.isModelSpeaking = false;
      this.currentSaid = "";
      this.currentHeard = "";
      if (this.pendingGoodbye) {
        this.finishAndNotify("goodbye");
      }
    }
  }

  private async handleAskLifeCall(
    callId: string,
    args: Record<string, unknown>
  ): Promise<void> {
    const modelWords = typeof args.words === "string" ? args.words.trim() : "";
    const heard = this.lastHeardForAsk.trim();
    const words = heard.length > 0 ? heard : modelWords;
    this.lastHeardForAsk = "";
    this.currentHeard = "";

    if (words.length === 0) {
      this.sendJson({
        toolResponse: {
          functionResponses: [
            {
              id: callId,
              name: "ask_life",
              response: {
                error: "No words to ask Life.",
                scheduling: "WHEN_IDLE",
              },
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
        words,
      });
      const responsePayload = isRecord(result)
        ? { ...result, scheduling: "WHEN_IDLE" }
        : {
            result:
              typeof result === "string"
                ? result
                : JSON.stringify(result ?? ""),
            scheduling: "WHEN_IDLE",
          };
      this.sendJson({
        toolResponse: {
          functionResponses: [
            {
              id: callId,
              name: "ask_life",
              response: responsePayload,
            },
          ],
        },
      });
    } catch (error) {
      this.sendJson({
        toolResponse: {
          functionResponses: [
            {
              id: callId,
              name: "ask_life",
              response: {
                error: error instanceof Error ? error.message : String(error),
                scheduling: "WHEN_IDLE",
              },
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
            response: { ok: true, scheduling: "SILENT" },
          },
        ],
      },
    });
    if (this.goodbyeTimer === undefined) {
      this.goodbyeTimer = setTimeout(() => {
        this.finishAndNotify("goodbye");
      }, GOODBYE_DRAIN_MS);
      this.goodbyeTimer.unref();
    }
  }
}

export async function fetchGeminiVoices(
  apiKey: string,
  language: string,
  apiBase = DEFAULT_API_BASE
): Promise<{ detail?: string; id: string; name: string }[]> {
  if (apiKey.length === 0) return FALLBACK_VOICES;
  try {
    const rawVoices: {
      description?: string;
      displayName?: string;
      display_name?: string;
      id?: string;
      name?: string;
    }[] = [];
    let pageToken = "";
    for (let page = 0; page < 10; page += 1) {
      const qs =
        pageToken.length > 0
          ? `?type=prebuilt&page_token=${encodeURIComponent(pageToken)}`
          : "?type=prebuilt";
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
          ...(typeof v.id === "string" ? { id: v.id } : {}),
          ...(typeof v.name === "string" ? { name: v.name } : {}),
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
    const filtered = filterGeminiVoices(rawVoices, language);
    return filtered.length > 0 ? filtered : FALLBACK_VOICES;
  } catch {
    return FALLBACK_VOICES;
  }
}

export async function synthesizeGeminiSample(
  apiKey: string,
  voiceId: string,
  wsBase = DEFAULT_WS_BASE
): Promise<{ pcm: string; sampleRate: number }> {
  const chunks: Buffer[] = [];
  const session = new GeminiLiveSession({
    apiKey,
    conversation: "sample",
    greets: false,
    instructions:
      "You are demonstrating your voice. Say one short friendly sentence in a natural tone.",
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
      wsBase,
    },
    names: [],
    settings: {
      language: "Automatic",
      softTicks: false,
      speed: "Normal",
      voice: voiceId,
    },
  });
  try {
    await session.start();
    const done = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, SAMPLE_TIMEOUT_MS);
      const check = setInterval(() => {
        const total = chunks.reduce((n, c) => n + c.byteLength, 0);
        if (total >= 24_000 * 2 * 3) {
          clearTimeout(timer);
          clearInterval(check);
          resolve();
        }
      }, 200);
    });
    session.read("Hi! Introduce yourself in one short sentence.");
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
      void fetchGeminiVoices(apiKey(), settings.language)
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
      void synthesizeGeminiSample(apiKey(), voiceId)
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
      const names = Array.isArray(params.names)
        ? params.names.filter((n): n is string => typeof n === "string")
        : [];
      const greets = params.greets === true;
      const session = new GeminiLiveSession({
        apiKey: key,
        conversation,
        greets,
        instructions,
        io: { callHost, notify },
        names,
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
