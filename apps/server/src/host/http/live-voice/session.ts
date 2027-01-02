import { realTime } from "../../../core/clock";
import type { LiveVoiceChoices } from "../../../core/live-voice-providers";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import type {
  LiveVoiceIO,
  LiveVoiceReport,
  LiveVoiceSessionParams,
  LiveVoiceTimings,
} from "./contract";

const MAX_PCM_CHUNK_BYTES = 60 * 1024;
const PCM_BYTES_PER_MS_24K = 48;
const SETUP_TIMEOUT_MS = 12_000;
const MAX_EXCHANGE_CHARS = 8000;
const MAX_WAITING_NEWS = 20;
/** About 15 s of his sound not taken by the provider: the connection is lost. */
const MAX_UNSENT_BYTES = 1024 * 1024;
/** A goodbye the voice never says aloud still ends. */
const GOODBYE_DRAIN_MS = 8000;
/** The microphone stays open this long after the goodbye was heard, for "oh wait". */
const GOODBYE_TAIL_MS = 1500;
/** How long his words may take to arrive once he stopped speaking over a goodbye. */
const GOODBYE_HOLD_MS = 3000;
/** Sound over a goodbye that never stops, and never becomes words, holds it no longer than this. */
const GOODBYE_MAX_SPEECH_MS = 15_000;

const SPEEDS: Record<LiveVoiceChoices["speed"], number> = {
  Faster: 1.15,
  Fastest: 1.3,
  Normal: 1,
  Slower: 0.85,
};

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const stringOrEmpty = (value: unknown): string =>
  typeof value === "string" ? value : "";

export const positiveNumberOf = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

/** 40 ms of a quiet 392 Hz tone, faded in and out: 24 kHz 16-bit mono PCM in base64. */
export function buildSoftTickPcm(): string {
  const samples = 960;
  const pcm = Buffer.alloc(samples * 2);
  const peak = Math.round(32_767 * 0.018);
  for (let i = 0; i < samples; i += 1) {
    const fade = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (samples - 1)));
    const wave = Math.sin((2 * Math.PI * 392 * i) / 24_000);
    pcm.writeInt16LE(Math.round(peak * fade * wave), i * 2);
  }
  return pcm.toString("base64");
}

const SOFT_TICK_PCM = buildSoftTickPcm();

function chunksOf(pcm: Buffer): string[] {
  const chunks: string[] = [];
  const whole = pcm.byteLength - (pcm.byteLength % 2);
  for (let at = 0; at < whole; at += MAX_PCM_CHUNK_BYTES) {
    chunks.push(
      pcm
        .subarray(at, Math.min(whole, at + MAX_PCM_CHUNK_BYTES))
        .toString("base64")
    );
  }
  return chunks;
}

function parseFrame(data: unknown): Record<string, unknown> | undefined {
  try {
    if (typeof data !== "string" && !(data instanceof ArrayBuffer)) {
      return undefined;
    }
    const raw =
      typeof data === "string" ? data : new TextDecoder().decode(data);
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One spoken conversation with a provider: whose turn it is, what was heard and said, the ticks while Life works, the
 * questions to Life and the goodbye. An adapter adds its socket's messages.
 *
 * It runs inside the gateway, where an error nobody catches stops Life: everything that enters it from a socket, a
 * timer or a promise goes through `guarded` or `running`, which end this conversation alone.
 */
export abstract class LiveVoiceSession {
  protected readonly apiKey: string;
  protected readonly choices: LiveVoiceChoices;
  protected readonly greets: boolean;
  protected readonly instructions: string;
  protected readonly speed: number;
  protected readonly timings: LiveVoiceTimings;
  protected closed = false;
  protected currentHeard = "";
  protected currentSaid = "";
  /** Only input from the client or transcriber may reach Life as the owner's words. */
  protected input: {
    callId?: string;
    consumed?: boolean;
    typed: boolean;
    words: string;
  } = {
    typed: false,
    words: "",
  };
  protected isModelSpeaking = false;
  protected pendingGoodbye = false;
  protected playbackEndMs = 0;
  protected sawVoiceSinceHeard = false;
  protected socket: WebSocket | null = null;
  /** Whether this turn asked Life, so Life's own entry holds it. */
  protected turnAsked = false;
  private goodbyeHeldUntil = 0;
  private goodbyeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly io: LiveVoiceIO;
  private nextTurnTellsAnswer = false;
  private readonly onTurnComplete: (() => void) | undefined;
  private opening: WebSocket | null = null;
  private pendingAsks = 0;
  private quietUntilMs = 0;
  private tickTimer: ReturnType<typeof setInterval> | undefined;
  /** What he said that this turn answers, set when the voice first speaks in it. */
  private turnHeard: string | undefined;
  /** Whether this turn tells an answer of Life's, already in his chat. */
  private turnTellsAnswer = false;
  /** News from his chat that came while the voice spoke: given to it once it stops. */
  private readonly waitingNews: string[] = [];

  constructor(params: LiveVoiceSessionParams) {
    this.apiKey = params.apiKey;
    this.choices = params.choices;
    this.greets = params.greets;
    const { language } = params.choices;
    this.instructions =
      language === "Automatic"
        ? params.instructions
        : `${params.instructions}\n\nPrimary language/accent: ${language}.`;
    this.io = params.io;
    this.onTurnComplete = params.onTurnComplete;
    this.speed = SPEEDS[params.choices.speed];
    this.timings = params.timings ?? {};
  }

  /** The provider's name, as he reads it when a connection fails. */
  protected abstract readonly providerName: string;
  protected abstract openSocket(): WebSocket;
  protected abstract isKeyRefused(message: Record<string, unknown>): boolean;
  /** One message before the session is set up: `ready` once it is, or why it failed. */
  protected abstract setUp(
    socket: WebSocket,
    message: Record<string, unknown>
  ): { failed: string } | "ready" | undefined;
  protected abstract handleMessage(message: Record<string, unknown>): void;
  protected abstract greet(): void;
  protected abstract sendContext(text: string): void;
  protected abstract isBusy(): boolean;
  protected abstract answerAsk(
    callId: string,
    answer: Record<string, unknown>
  ): void;
  /** Whether the closed socket is replaced by the adapter itself. */
  protected renews(): boolean {
    return false;
  }

  protected abstract sendSound(pcm: string): void;
  protected abstract sendTyped(text: string): void;

  /** A piece of his sound: 16 kHz PCM. */
  hear(pcm: string): void {
    if (this.closed) return;
    this.guarded(() => {
      this.sendSound(pcm);
    });
  }

  /** What he typed, which the voice answers aloud. */
  read(text: string): void {
    if (this.closed) return;
    this.guarded(() => {
      this.noteTyped(text);
      this.sendTyped(text);
    });
  }

  async start(): Promise<{ speed: number }> {
    await this.connect();
    if (this.greets && !this.closed) this.greet();
    return { speed: this.speed };
  }

  /** Opens a socket and takes it once it is set up, in place of the one before. */
  protected connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = this.openSocket();
      socket.binaryType = "arraybuffer";
      this.opening = socket;
      let isSetUp = false;
      const fail = (why: string): void => {
        clearTimeout(timer);
        if (this.opening === socket) this.opening = null;
        reject(new Error(why));
        socket.close();
      };
      const timer = setTimeout(() => {
        fail(`${this.providerName} setup timed out`);
      }, this.timings.setupTimeoutMs ?? SETUP_TIMEOUT_MS);
      socket.addEventListener("open", () => {
        this.guarded(() => {
          this.opened(socket);
        });
      });
      socket.addEventListener("message", (event) => {
        this.guarded(() => {
          if (this.socket !== socket && this.opening !== socket) return;
          const message = parseFrame(event.data);
          if (message === undefined) return;
          if (this.isKeyRefused(message)) {
            if (!isSetUp) fail("refused_key");
            this.finish("failed", undefined, "refused_key");
            return;
          }
          if (isSetUp) {
            this.handleMessage(message);
            return;
          }
          const state = this.setUp(socket, message);
          if (state === undefined) return;
          if (state !== "ready") {
            fail(state.failed);
            return;
          }
          isSetUp = true;
          clearTimeout(timer);
          this.opening = null;
          if (this.closed) {
            socket.close();
            resolve();
            return;
          }
          const before = this.socket;
          this.socket = socket;
          before?.close();
          resolve();
        });
      });
      socket.addEventListener("error", () => {
        if (!isSetUp) fail(`${this.providerName} socket error`);
      });
      socket.addEventListener("close", (event) => {
        if (!isSetUp) {
          fail(`${this.providerName} socket closed before setup`);
          return;
        }
        this.guarded(() => {
          if (this.closed || this.socket !== socket) return;
          if (this.pendingGoodbye) this.finish("goodbye");
          else if (!this.renews()) {
            // Its number only: a close reason is the provider's words.
            log("live-voice.provider-lost", {
              code: event.code,
              how: "closed",
            });
            this.finish("provider");
          }
        });
      });
    });
  }

  protected opened(_socket: WebSocket): void {
    // Most providers speak first.
  }

  /** Gives the voice what landed in his chat, to know and not to answer. */
  context(text: string): void {
    if (this.closed) return;
    if (this.isBusy()) {
      this.waitingNews.push(text);
      if (this.waitingNews.length > MAX_WAITING_NEWS) this.waitingNews.shift();
      return;
    }
    this.sendContext(`[Chat]\n${text}`);
  }

  end(): void {
    if (this.closed) return;
    this.closed = true;
    this.beginSpeech();
    this.stopTicks();
    clearTimeout(this.goodbyeTimer);
    for (const socket of [this.socket, this.opening]) {
      try {
        socket?.close();
      } catch {
        // Already closed.
      }
    }
    this.socket = null;
  }

  protected finish(
    reason: "failed" | "goodbye" | "provider",
    message?: string,
    setup?: "refused_key"
  ): void {
    if (this.closed) return;
    this.end();
    this.io.report({
      kind: "ended",
      ...(message === undefined ? {} : { message }),
      reason,
      ...(setup === undefined ? {} : { setup }),
    });
  }

  protected guarded(act: () => void): void {
    try {
      act();
    } catch (error) {
      this.failed(error);
    }
  }

  protected running(work: Promise<void>): void {
    work.catch((error: unknown) => {
      this.failed(error);
    });
  }

  private failed(error: unknown): void {
    log("live-voice.session-error", errorOf(error));
    try {
      this.finish("failed", "The voice stopped unexpectedly.");
    } catch {
      // Whoever listens failed too: the session is closed, and Life goes on.
    }
  }

  protected send(payload: Record<string, unknown>): void {
    const { socket } = this;
    if (this.closed || socket?.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > MAX_UNSENT_BYTES) {
      log("live-voice.provider-lost", { how: "stalled" });
      this.finish("provider");
      return;
    }
    socket.send(JSON.stringify(payload));
  }

  protected report(report: LiveVoiceReport): void {
    this.io.report(report);
  }

  protected nowMs(): number {
    return this.timings.now?.() ?? realTime();
  }

  /** No tick until a moment after `fromMs`. */
  protected keepQuiet(fromMs = this.nowMs()): void {
    this.quietUntilMs = Math.max(
      this.quietUntilMs,
      fromMs + (this.timings.quietBeforeTickMs ?? 1500)
    );
  }

  /** He typed `text`: it is what this turn answers. */
  private noteTyped(text: string): void {
    this.cancelGoodbye();
    this.keepQuiet();
    this.currentHeard = text;
    this.input = { typed: true, words: text };
    this.sawVoiceSinceHeard = false;
  }

  protected noteVoice(): void {
    this.sawVoiceSinceHeard = true;
    this.turnHeard ??= this.currentHeard.trim();
  }

  protected tellSaid(delta: string): void {
    this.noteVoice();
    this.currentSaid += delta;
    this.keepQuiet();
    this.report({ kind: "said", text: this.currentSaid.trim() });
  }

  protected tellHeard(): void {
    this.keepQuiet();
    this.report({ kind: "heard", text: this.currentHeard.trim() });
  }

  /** Plays a piece of the voice's sound; its length in ms at normal speed. */
  protected playVoice(base64: string): number {
    const pcm = Buffer.from(base64, "base64");
    // First provider audio only. Soft ticks and the client playback buffer are separate.
    if (!this.isModelSpeaking && pcm.byteLength > 0)
      this.report({ kind: "timing", phase: "audio-started" });
    this.isModelSpeaking = true;
    this.noteVoice();
    const ms = pcm.byteLength / PCM_BYTES_PER_MS_24K;
    this.playbackEndMs =
      Math.max(this.nowMs(), this.playbackEndMs) + ms / this.speed;
    this.keepQuiet(this.playbackEndMs);
    for (const chunk of chunksOf(pcm))
      this.report({ kind: "sound", pcm: chunk });
    return ms;
  }

  protected cutPlayback(): void {
    this.playbackEndMs = this.nowMs();
    this.keepQuiet();
    this.report({ kind: "interrupted" });
  }

  /** Ends a turn, spoken out or cut off: what the voice answered by itself goes to Life, once, then the turn is forgotten. */
  protected endTurn(): void {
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
      this.report({
        heard: heard.slice(0, MAX_EXCHANGE_CHARS),
        kind: "exchanged",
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

  protected turnCompleted(): void {
    this.endTurn();
    this.onTurnComplete?.();
  }

  // Goodbye. It closes once the voice said it and he heard it, unless he goes on speaking.

  protected sayGoodbye(): void {
    this.pendingGoodbye = true;
    this.closeIn(this.timings.goodbyeDrainMs ?? GOODBYE_DRAIN_MS);
  }

  /** The voice said its goodbye: the microphone stays open until he heard it, and a moment more. */
  protected goodbyeSaid(): void {
    this.closeIn(
      Math.max(0, this.playbackEndMs - this.nowMs()) +
        (this.timings.goodbyeTailMs ?? GOODBYE_TAIL_MS)
    );
  }

  /** A sound began while a goodbye waits: nobody knows yet whether it is words. */
  protected goodbyeSpokenOver(): void {
    if (!this.pendingGoodbye) return;
    this.goodbyeHeldUntil = this.nowMs() + GOODBYE_MAX_SPEECH_MS;
    this.closeIn(0);
  }

  /** Whether he began to speak after the goodbye: words that come now are new ones, not the goodbye's own. */
  protected isGoodbyeSpokenOver(): boolean {
    return this.goodbyeHeldUntil !== 0;
  }

  protected speechStopped(): void {
    this.report({ kind: "timing", phase: "speech-stopped" });
    if (!this.pendingGoodbye || !this.isGoodbyeSpokenOver()) return;
    const holdMs = this.timings.goodbyeHoldMs ?? GOODBYE_HOLD_MS;
    this.goodbyeHeldUntil = this.nowMs() + holdMs;
    this.closeIn(0);
  }

  /** He said something after all: the conversation goes on. */
  protected cancelGoodbye(): void {
    clearTimeout(this.goodbyeTimer);
    this.pendingGoodbye = false;
    this.goodbyeHeldUntil = 0;
  }

  private closeIn(ms: number): void {
    clearTimeout(this.goodbyeTimer);
    this.goodbyeTimer = setTimeout(
      () => {
        this.guarded(() => {
          this.finish("goodbye");
        });
      },
      Math.max(ms, this.goodbyeHeldUntil - this.nowMs())
    );
    this.goodbyeTimer.unref();
  }

  // Questions to Life.

  /** New input supersedes a tool call still waiting for its transcript. */
  protected beginSpeech(): void {
    this.input = { typed: false, words: "" };
  }

  protected async askLife(
    callId: string,
    modelWords: string,
    isFinal = false
  ): Promise<void> {
    const input = this.input;
    if (!callId || !modelWords || input.callId !== undefined) {
      this.answerAsk(callId, { error: "No new request to ask Life." });
      return;
    }
    input.callId = callId;
    if (!input.typed && !isFinal) {
      await Bun.sleep(this.timings.askLifeHeardWaitMs ?? 150);
    }
    if (input !== this.input) return;
    input.consumed = true;
    const words = input.words.trim();
    if (!words) {
      this.answerAsk(callId, { error: "No words to ask Life." });
      return;
    }
    this.pendingAsks += 1;
    this.startTicks();
    let answer: Record<string, unknown>;
    try {
      answer = await this.io.askLife({
        ...(modelWords !== words ? { reading: modelWords.slice(0, 8000) } : {}),
        words,
      });
    } catch (error) {
      answer = { error: messageOf(error) };
    } finally {
      this.pendingAsks -= 1;
      if (this.pendingAsks === 0) this.stopTicks();
    }
    if (this.closed) return;
    // Told in this turn, or in the next one when the voice is already speaking.
    if (this.isModelSpeaking) this.nextTurnTellsAnswer = true;
    else this.turnTellsAnswer = true;
    this.answerAsk(callId, answer);
  }

  protected async namesLike(name: unknown): Promise<Record<string, unknown>> {
    try {
      return await this.io.lookUpName(name);
    } catch (error) {
      return { error: messageOf(error) };
    }
  }

  private startTicks(): void {
    if (!this.choices.softTicks || this.tickTimer !== undefined) return;
    this.tickTimer = setInterval(() => {
      this.guarded(() => {
        if (this.isModelSpeaking || this.nowMs() < this.quietUntilMs) return;
        this.report({ kind: "sound", pcm: SOFT_TICK_PCM });
      });
    }, this.timings.tickIntervalMs ?? 2600);
    this.tickTimer.unref();
  }

  private stopTicks(): void {
    clearInterval(this.tickTimer);
    this.tickTimer = undefined;
  }
}

const SAMPLE_LINE =
  "Hi, it's me. Your train is at ten, and there's still time for a coffee.";
const SAMPLE_TIMEOUT_MS = 12_000;

/** One line spoken by a voice, in `language`: 24 kHz PCM. */
export async function voiceSampleOf(
  open: (
    params: Pick<
      LiveVoiceSessionParams,
      "greets" | "instructions" | "io" | "onTurnComplete"
    >
  ) => LiveVoiceSession,
  language: string
): Promise<Buffer> {
  const ask = `${
    language === "Automatic"
      ? "Say this line naturally:"
      : `Speak in ${language}. Say this line naturally, translated:`
  } "${SAMPLE_LINE}"`;
  const sound: Buffer[] = [];
  const spoken = Promise.withResolvers<undefined>();
  const session = open({
    greets: false,
    instructions: `You are demonstrating your voice. ${ask}`,
    io: {
      askLife: () => Promise.resolve({ error: "Not in a sample." }),
      lookUpName: () => Promise.resolve({ names: [] }),
      report: (report) => {
        if (report.kind === "sound") {
          sound.push(Buffer.from(report.pcm, "base64"));
        }
        if (report.kind === "ended") spoken.resolve(undefined);
      },
    },
    onTurnComplete: () => {
      spoken.resolve(undefined);
    },
  });
  try {
    await session.start();
    session.read(ask);
    await Promise.race([spoken.promise, Bun.sleep(SAMPLE_TIMEOUT_MS)]);
  } finally {
    session.end();
  }
  if (sound.length === 0) throw new Error("The voice returned no sample.");
  return Buffer.concat(sound);
}
