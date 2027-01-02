// Privacy: with a key of his and a live voice conversation he starts (or a voice sample he plays), sends microphone
// audio, the voice prompt, the last exchanges with Life, what lands in the Life chat meanwhile, the names a name said
// aloud sounds like and Life's answers to api.openai.com. Off: remove the key or pick another voice in Settings.
import { LIVE_VOICE_MODELS } from "../../../core/live-voice-providers";
import type { LiveVoiceChoices } from "../../../core/live-voice-providers";
import { log } from "../../../core/log";
import type { LiveVoiceVoice } from "../../../wire/live-voice";
import type { LiveVoiceSessionParams } from "./contract";
import {
  positiveNumberOf,
  isRecord,
  LiveVoiceSession,
  voiceSampleOf,
  stringOrEmpty,
} from "./session";

const WS_BASE = "wss://api.openai.com";

/** Asks for the model alone: whether the key is taken. */
export const OPENAI_KEY_CHECK = (key: string) => ({
  headers: { Authorization: `Bearer ${key}` },
  url: `https://api.openai.com/v1/models/${LIVE_VOICE_MODELS.openai}`,
});

const MAX_CALLS = 32;
const MAX_TRANSCRIPTS = 16;

const TRANSCRIPT_LANGUAGES: Record<
  LiveVoiceChoices["language"],
  string | undefined
> = {
  Automatic: undefined,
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

/** OpenAI names no genders: these are how each voice sounds, judged from its own samples. */
export const OPENAI_VOICES: readonly LiveVoiceVoice[] = [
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
    detail: "Balanced and even",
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

const knownVoice = (id: string): string => {
  const wanted = id.trim().toLowerCase();
  return OPENAI_VOICES.some((v) => v.id === wanted) ? wanted : "marin";
};

const tool = (
  name: string,
  description: string,
  argument?: { description: string; name: string }
) => ({
  description,
  name,
  parameters: {
    properties:
      argument === undefined
        ? {}
        : {
            [argument.name]: {
              description: argument.description,
              type: "string",
            },
          },
    ...(argument === undefined ? {} : { required: [argument.name] }),
    type: "object",
  },
  type: "function",
});

interface Call {
  callId: string;
  name: string;
  rawArgs: string;
}

/** A conversation with OpenAI's Realtime API. */
export class OpenAILiveSession extends LiveVoiceSession {
  protected readonly providerName = "ChatGPT Live";
  private audioContentIndex = 0;
  private audioItemId: string | undefined;
  private audioStartMs = 0;
  private audioTotalMs = 0;
  private calls: Call[] = [];
  private committedItemId: string | undefined;
  /** What was said before the goodbye: its late transcript never takes the goodbye back. */
  private goodbyeItemId: string | undefined;
  private hasSentSetup = false;
  private heardItemId: string | undefined;
  private isResponding = false;
  private isResponseWanted = false;
  private isHearingSpeech = false;
  private speechHold: ReturnType<typeof setTimeout> | undefined;
  private responseId = "";
  private responseInput = this.input;
  private lastSample: number | undefined;
  private readonly transcripts = new Map<string, string>();

  protected openSocket(): WebSocket {
    const base = (this.timings.wsBase ?? WS_BASE).replace(/\/$/, "");
    return new WebSocket(
      `${base}/v1/realtime?model=${encodeURIComponent(LIVE_VOICE_MODELS.openai)}`,
      // @ts-expect-error Bun WebSocket accepts `{ headers }` as second arg (DOM lib only types protocols).
      { headers: { Authorization: `Bearer ${this.apiKey}` } }
    );
  }

  protected isKeyRefused(message: Record<string, unknown>): boolean {
    return (
      message.type === "error" &&
      isRecord(message.error) &&
      message.error.code === "invalid_api_key"
    );
  }

  protected setUp(socket: WebSocket, message: Record<string, unknown>) {
    if (message.type === "session.created" && !this.hasSentSetup) {
      this.hasSentSetup = true;
      socket.send(JSON.stringify(this.setupMessage()));
    }
    if (message.type === "session.updated") return "ready" as const;
    if (message.type !== "error") return undefined;
    const why = isRecord(message.error)
      ? stringOrEmpty(message.error.message)
      : "";
    return { failed: why.length > 0 ? why : "ChatGPT Live setup failed" };
  }

  private setupMessage(): Record<string, unknown> {
    const language = TRANSCRIPT_LANGUAGES[this.choices.language];
    return {
      session: {
        audio: {
          input: {
            format: { rate: 24_000, type: "audio/pcm" },
            // Off unless asked for. Without it, what a phone's echo cancelling lets through counts as his voice: it cuts
            // the voice off and is answered, over and over (scripts/evals/live-voice-noise.ts).
            noise_reduction: { type: "far_field" },
            // No `prompt`: on near silence the transcriber returns it as his words.
            transcription: {
              model: LIVE_VOICE_MODELS.hearing,
              ...(language === undefined ? {} : { language }),
            },
            // By his words, not by a fixed silence: with one, the voice starts at each pause inside a sentence and is cut
            // off by the rest of it. `high` answers soonest (scripts/evals/live-voice-pauses.ts).
            turn_detection: {
              create_response: true,
              eagerness: "high",
              interrupt_response: true,
              type: "semantic_vad",
            },
          },
          output: {
            format: { rate: 24_000, type: "audio/pcm" },
            voice: knownVoice(this.choices.voice),
          },
        },
        instructions: this.instructions,
        model: LIVE_VOICE_MODELS.openai,
        output_modalities: ["audio"],
        tools: [
          tool(
            "ask_life",
            "Ask Life a question or pass a request from the user to Life.",
            {
              description:
                "The user's question or request, as you understood it. Life also gets the transcript.",
              name: "words",
            }
          ),
          tool(
            "look_up_name",
            "Look up the name of a person, organization or project the user said, as you heard it. Answers at once with the known names that sound like it, best first.",
            { description: "The name as you heard it.", name: "name" }
          ),
          tool(
            "end_conversation",
            "End the voice conversation after saying a brief goodbye."
          ),
        ],
        type: "realtime",
      },
      type: "session.update",
    };
  }

  protected greet(): void {
    this.addText("Greet the user briefly to start the voice conversation.");
    this.respond();
  }

  protected sendContext(text: string): void {
    this.addText(text);
  }

  protected isBusy(): boolean {
    return this.isModelSpeaking || this.isResponding;
  }

  protected sendSound(pcm: string): void {
    const { lastSample, pcm24kBase64 } = upsample16kTo24k(pcm, this.lastSample);
    this.lastSample = lastSample;
    if (pcm24kBase64.length === 0) return;
    if (this.isHearingSpeech) this.speechHold?.refresh();
    this.send({ audio: pcm24kBase64, type: "input_audio_buffer.append" });
  }

  protected sendTyped(text: string): void {
    this.releaseSpeech();
    this.committedItemId = undefined;
    this.heardItemId = undefined;
    this.addText(text);
    this.respond();
  }

  private addText(text: string): void {
    this.send({
      item: {
        content: [{ text, type: "input_text" }],
        role: "user",
        type: "message",
      },
      type: "conversation.item.create",
    });
  }

  private respond(): void {
    this.isResponseWanted = this.isResponding || this.speechHold !== undefined;
    if (!this.isResponseWanted) this.send({ type: "response.create" });
  }

  // A result still enters context during speech. The automatic response can then use it.
  // If the mic goes away mid-word or no response follows, release pending speech once.
  private holdSpeech(): void {
    this.releaseSpeech();
    this.isHearingSpeech = true;
    this.speechHold = setTimeout(() => {
      this.releaseSpeech();
      if (this.isResponseWanted) this.respond();
    }, this.timings.responseHoldMs ?? 2000);
  }

  private releaseSpeech(): void {
    clearTimeout(this.speechHold);
    this.speechHold = undefined;
    this.isHearingSpeech = false;
  }

  override end(): void {
    this.releaseSpeech();
    super.end();
  }

  private answer(
    callId: string,
    output: Record<string, unknown>,
    speaks: boolean
  ): void {
    this.send({
      item: {
        call_id: callId,
        output: JSON.stringify(output),
        type: "function_call_output",
      },
      type: "conversation.item.create",
    });
    if (speaks) this.respond();
  }

  protected answerAsk(callId: string, answer: Record<string, unknown>): void {
    this.answer(callId, answer, true);
  }

  protected handleMessage(message: Record<string, unknown>): void {
    const itemId =
      typeof message.item_id === "string" ? message.item_id : undefined;
    if (
      this.responseId &&
      typeof message.response_id === "string" &&
      message.response_id !== this.responseId
    )
      return;
    // A cut ends playback immediately. The old response can still have frames in flight.
    const delta =
      this.isResponding && this.responseInput === this.input
        ? stringOrEmpty(message.delta)
        : "";
    switch (message.type) {
      case "input_audio_buffer.committed": {
        if (itemId === undefined || itemId === this.committedItemId) return;
        this.committedItemId = itemId;
        this.heardItemId = itemId;
        this.currentHeard = this.transcripts.get(itemId) ?? "";
        this.beginSpeech();
        this.input.words = this.currentHeard;
        this.sawVoiceSinceHeard = false;
        return;
      }
      case "input_audio_buffer.speech_started": {
        this.holdSpeech();
        this.beginSpeech();
        this.committedItemId = undefined;
        this.goodbyeSpokenOver();
        this.cutIn();
        return;
      }
      case "input_audio_buffer.speech_stopped": {
        this.isHearingSpeech = false;
        this.speechHold?.refresh();
        this.speechStopped();
        return;
      }
      case "conversation.item.input_audio_transcription.delta": {
        const heard = stringOrEmpty(message.delta);
        if (heard.length > 0) this.heardMore(itemId, heard);
        return;
      }
      case "conversation.item.input_audio_transcription.completed": {
        this.tellUsage(LIVE_VOICE_MODELS.hearing, message.usage);
        const words = stringOrEmpty(message.transcript).trim();
        if (words.length > 0) this.heardWhole(itemId, words);
        return;
      }
      case "response.created": {
        if (this.speechHold !== undefined) {
          this.releaseSpeech();
          this.isResponseWanted = false;
        }
        this.responseId = isRecord(message.response)
          ? stringOrEmpty(message.response.id)
          : "";
        this.responseInput = this.input;
        this.isResponding = true;
        this.calls = [];
        return;
      }
      case "response.output_audio_transcript.delta": {
        if (delta.length > 0) this.tellSaid(delta);
        return;
      }
      case "response.output_audio.delta": {
        if (delta.length > 0) this.sound(itemId, message, delta);
        return;
      }
      case "response.function_call_arguments.done": {
        const callId = stringOrEmpty(message.call_id);
        const name = stringOrEmpty(message.name);
        if (callId === "" || name === "" || this.calls.length >= MAX_CALLS) {
          return;
        }
        this.calls.push({
          callId,
          name,
          rawArgs: stringOrEmpty(message.arguments),
        });
        return;
      }
      case "response.done": {
        const response = isRecord(message.response) ? message.response : {};
        if (
          this.responseId &&
          typeof response.id === "string" &&
          response.id !== this.responseId
        )
          return;
        this.responseDone(response);
        return;
      }
      case "error": {
        const error = isRecord(message.error) ? message.error : {};
        if (error.code === "response_cancel_not_active") return;
        if (error.code === "conversation_already_has_active_response") {
          // A manual response crossed an automatic one. The tool output is already in context.
          if (this.isResponding) this.isResponseWanted = true;
          return;
        }
        log("live-voice.provider-lost", {
          code: stringOrEmpty(error.code),
          how: "error",
        });
        this.finish("failed", "ChatGPT Live error.");
        break;
      }
      default:
    }
  }

  /** He speaks over the voice: OpenAI is told how much of it he heard. */
  private cutIn(): void {
    const now = this.nowMs();
    const isPlaying = now < this.playbackEndMs;
    if (!this.isBusy() && !isPlaying) return;
    if (this.audioItemId !== undefined && isPlaying) {
      this.send({
        audio_end_ms: Math.floor(
          Math.min(
            this.audioTotalMs,
            Math.max(0, now - this.audioStartMs) * this.speed
          )
        ),
        content_index: this.audioContentIndex,
        item_id: this.audioItemId,
        type: "conversation.item.truncate",
      });
    }
    this.audioItemId = undefined;
    this.audioTotalMs = 0;
    if (this.isModelSpeaking || this.currentSaid.length > 0) this.endTurn();
    this.cutPlayback();
  }

  private isOlder(itemId: string | undefined): boolean {
    return (
      this.committedItemId !== undefined &&
      itemId !== undefined &&
      itemId !== this.committedItemId
    );
  }

  private takeGoodbyeBack(itemId: string | undefined): void {
    if (this.pendingGoodbye && itemId !== this.goodbyeItemId) {
      this.cancelGoodbye();
    }
  }

  private heardMore(itemId: string | undefined, delta: string): void {
    if (this.input.typed || this.isOlder(itemId)) return;
    if (delta.trim().length > 0) this.takeGoodbyeBack(itemId);
    if (
      this.sawVoiceSinceHeard ||
      (itemId !== undefined &&
        this.heardItemId !== undefined &&
        itemId !== this.heardItemId)
    ) {
      this.currentHeard = "";
      this.sawVoiceSinceHeard = false;
    }
    this.heardItemId = itemId;
    this.currentHeard += delta;
    this.tellHeard();
  }

  private heardWhole(itemId: string | undefined, words: string): void {
    if (itemId !== undefined) {
      this.transcripts.set(itemId, words);
      const [oldest] = this.transcripts.keys();
      if (this.transcripts.size > MAX_TRANSCRIPTS && oldest !== undefined) {
        this.transcripts.delete(oldest);
      }
    }
    if (itemId !== undefined && itemId === this.committedItemId)
      this.input.words = words;
    // An older turn's words, late: kept above, never over the newest.
    if (this.input.typed || this.isOlder(itemId)) return;
    this.takeGoodbyeBack(itemId);
    if (
      this.sawVoiceSinceHeard ||
      itemId === undefined ||
      itemId !== this.heardItemId
    ) {
      this.sawVoiceSinceHeard = false;
    }
    this.heardItemId = itemId;
    this.currentHeard = words;
    this.tellHeard();
  }

  private sound(
    itemId: string | undefined,
    message: Record<string, unknown>,
    pcm: string
  ): void {
    if (itemId !== undefined && itemId !== this.audioItemId) {
      this.audioItemId = itemId;
      this.audioContentIndex = positiveNumberOf(message.content_index);
      this.audioStartMs = Math.max(this.nowMs(), this.playbackEndMs);
      this.audioTotalMs = 0;
    }
    this.audioTotalMs += this.playVoice(pcm);
  }

  private responseDone(response: Record<string, unknown>): void {
    this.tellUsage(LIVE_VOICE_MODELS.openai, response.usage);
    const superseded = this.isResponding && this.responseInput !== this.input;
    const isCompleted =
      !superseded && (response.status ?? "completed") === "completed";
    const calls = this.calls.splice(0);
    const spoke = this.isModelSpeaking || this.currentSaid.trim().length > 0;
    if (isCompleted && calls.some((c) => c.name === "ask_life")) {
      this.turnAsked = true;
    }
    const heardItemId = this.committedItemId ?? this.heardItemId;

    this.isResponding = false;
    if (
      isCompleted &&
      calls.length > 0 &&
      calls.every((c) => c.name === "look_up_name")
    ) {
      // The turn goes on with the name: his words stay for the ask or the answer it was looked up for.
      if (this.currentSaid.length > 0) this.currentSaid += " ";
      this.running(this.lookUpNames(calls));
      return;
    }
    if (
      !superseded &&
      (!isCompleted || this.sawVoiceSinceHeard || this.turnAsked)
    ) {
      if (!this.turnAsked) {
        this.beginSpeech();
        this.committedItemId = undefined;
      }
      this.currentHeard = "";
      this.heardItemId = undefined;
      this.sawVoiceSinceHeard = false;
    }
    this.turnCompleted();

    if (isCompleted) {
      const lookUps = calls.filter((c) => c.name === "look_up_name");
      if (lookUps.length > 0) this.running(this.lookUpNames(lookUps));
      for (const call of calls) {
        if (call.name === "ask_life") {
          this.running(
            this.askLife(
              call.callId,
              stringOrEmpty(argOf(call.rawArgs, "words")).trim(),
              this.input.words !== ""
            )
          );
        }
        if (call.name === "end_conversation") {
          this.goodbyeItemId = heardItemId;
          this.sayGoodbye();
          this.answer(call.callId, { ok: true }, !spoke);
        }
      }
    }
    if (this.pendingGoodbye && spoke) {
      this.goodbyeSaid();
      return;
    }
    if (this.isResponseWanted) this.respond();
  }

  /** Every name of one response, then one answer: never on the first name alone. */
  private async lookUpNames(calls: readonly Call[]): Promise<void> {
    await Promise.all(
      calls.map(async ({ callId, rawArgs }) => {
        this.answer(
          callId,
          await this.namesLike(argOf(rawArgs, "name")),
          false
        );
      })
    );
    this.respond();
  }

  private tellUsage(model: string, usage: unknown): void {
    if (!isRecord(usage)) return;
    const input = isRecord(usage.input_token_details)
      ? usage.input_token_details
      : {};
    const cached = isRecord(input.cached_tokens_details)
      ? input.cached_tokens_details
      : {};
    const output = isRecord(usage.output_token_details)
      ? usage.output_token_details
      : {};
    this.report({
      kind: "usage",
      usage: {
        audioIn: positiveNumberOf(input.audio_tokens),
        audioOut: positiveNumberOf(output.audio_tokens),
        cachedAudioIn: positiveNumberOf(cached.audio_tokens),
        cachedTextIn: positiveNumberOf(cached.text_tokens),
        model: `openai:${model}`,
        textIn: positiveNumberOf(input.text_tokens),
        // A transcription has text output alone, and no details of it.
        textOut: isRecord(usage.output_token_details)
          ? positiveNumberOf(output.text_tokens)
          : positiveNumberOf(usage.output_tokens),
      },
    });
  }
}

function argOf(rawArgs: string, name: string): unknown {
  try {
    const args: unknown = JSON.parse(rawArgs);
    return isRecord(args) ? args[name] : undefined;
  } catch {
    return undefined;
  }
}

export const sampleOpenAIVoice = (
  params: Pick<LiveVoiceSessionParams, "apiKey" | "choices" | "timings">
): Promise<Buffer> =>
  voiceSampleOf(
    (rest) => new OpenAILiveSession({ ...params, ...rest }),
    params.choices.language
  );
