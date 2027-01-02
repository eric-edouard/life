// Privacy: with a key of his and a live voice conversation he starts (or a voice sample he plays), sends microphone
// audio, the voice prompt, the last exchanges with Life, what lands in the Life chat meanwhile, the names a name said
// aloud sounds like and Life's answers to generativelanguage.googleapis.com. Off: remove the key or pick another voice
// in Settings.
import { LIVE_VOICE_MODELS } from "../../../core/live-voice-providers";
import type { LiveVoiceChoices } from "../../../core/live-voice-providers";
import { log } from "../../../core/log";
import type { LiveVoiceSessionParams } from "./contract";
import { languageOfVoice, voiceNameForGemini } from "./gemini-voices";
import {
  positiveNumberOf,
  isRecord,
  LiveVoiceSession,
  voiceSampleOf,
  stringOrEmpty,
} from "./session";

const MODEL = `models/${LIVE_VOICE_MODELS.gemini}`;
const WS_BASE = "wss://generativelanguage.googleapis.com";
/** Asks for the model alone: whether the key is taken. */
export const GEMINI_KEY_CHECK = (key: string) => ({
  headers: { "x-goog-api-key": key },
  url: `https://generativelanguage.googleapis.com/v1beta/${MODEL}`,
});
const BIDI_PATH =
  "/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

const LANGUAGE_CODES: Record<LiveVoiceChoices["language"], string | undefined> =
  {
    Automatic: undefined,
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

const tool = (
  name: string,
  description: string,
  isBlocking: boolean,
  argument?: { description: string; name: string }
) => ({
  ...(isBlocking ? {} : { behavior: "NON_BLOCKING" }),
  description,
  name,
  parameters: {
    properties:
      argument === undefined
        ? {}
        : {
            [argument.name]: {
              description: argument.description,
              type: "STRING",
            },
          },
    ...(argument === undefined ? {} : { required: [argument.name] }),
    type: "OBJECT",
  },
});

/** A conversation with Google's Gemini Live API. */
export class GeminiLiveSession extends LiveVoiceSession {
  protected readonly providerName = "Gemini Live";
  private isRenewing = false;
  private interrupted = false;
  private typedDuringReply = false;
  private resumptionHandle: string | undefined;

  protected openSocket(): WebSocket {
    const base = (this.timings.wsBase ?? WS_BASE).replace(/\/$/, "");
    return new WebSocket(
      `${base}${BIDI_PATH}?key=${encodeURIComponent(this.apiKey)}`
    );
  }

  protected override opened(socket: WebSocket): void {
    socket.send(JSON.stringify(this.setupMessage()));
  }

  protected isKeyRefused(message: Record<string, unknown>): boolean {
    const { error } = message;
    return (
      isRecord(error) &&
      Array.isArray(error.details) &&
      error.details.some(
        (detail: unknown) =>
          isRecord(detail) &&
          detail["@type"] === "type.googleapis.com/google.rpc.ErrorInfo" &&
          detail.domain === "googleapis.com" &&
          detail.reason === "API_KEY_INVALID" &&
          isRecord(detail.metadata) &&
          detail.metadata.service === "generativelanguage.googleapis.com"
      )
    );
  }

  protected setUp(_socket: WebSocket, message: Record<string, unknown>) {
    return "setupComplete" in message ? ("ready" as const) : undefined;
  }

  private setupMessage(): Record<string, unknown> {
    const languageCode = LANGUAGE_CODES[this.choices.language];
    return {
      setup: {
        contextWindowCompression: { slidingWindow: {} },
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            ...(languageCode === undefined ? {} : { languageCode }),
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: voiceNameForGemini(this.choices.voice),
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
          this.resumptionHandle === undefined
            ? {}
            : { handle: this.resumptionHandle },
        systemInstruction: { parts: [{ text: this.instructions }] },
        tools: [
          {
            functionDeclarations: [
              tool(
                "ask_life",
                "Ask Life a question or pass a request from the user to Life.",
                false,
                {
                  description:
                    "The user's question or request, as you understood it. Life also gets the transcript.",
                  name: "words",
                }
              ),
              // Blocking: it answers in milliseconds, and the voice needs the name before it goes on.
              tool(
                "look_up_name",
                "Look up the name of a person, organization or project the user said, as you heard it. Answers at once with the known names that sound like it, best first.",
                true,
                { description: "The name as you heard it.", name: "name" }
              ),
              tool(
                "end_conversation",
                "Hang up. Only this call ends the voice conversation: saying goodbye aloud leaves it open, microphone on. Call it whenever the user is done talking, along with a brief goodbye.",
                false
              ),
            ],
          },
        ],
      },
    };
  }

  protected greet(): void {
    this.sendTurn("Greet the user briefly to start the voice conversation.");
  }

  /** `turnComplete: false` makes no sound: the voice knows it and does not answer. */
  protected sendContext(text: string): void {
    this.sendTurn(text, false);
  }

  protected isBusy(): boolean {
    return this.isModelSpeaking;
  }

  protected sendSound(pcm: string): void {
    this.send({
      realtimeInput: { audio: { data: pcm, mimeType: "audio/pcm;rate=16000" } },
    });
  }

  protected sendTyped(text: string): void {
    this.typedDuringReply =
      this.isModelSpeaking || this.currentSaid.length > 0 || this.turnAsked;
    this.sendTurn(text);
  }

  private sendTurn(text: string, turnComplete = true): void {
    this.send({
      clientContent: {
        turnComplete,
        turns: [{ parts: [{ text }], role: "user" }],
      },
    });
  }

  private answer(
    id: string,
    name: string,
    response: Record<string, unknown>,
    scheduling?: "SILENT" | "WHEN_IDLE"
  ): void {
    this.send({
      toolResponse: {
        functionResponses: [
          {
            id,
            name,
            response,
            ...(scheduling === undefined ? {} : { scheduling }),
          },
        ],
      },
    });
  }

  protected answerAsk(callId: string, answer: Record<string, unknown>): void {
    this.answer(callId, "ask_life", answer, "WHEN_IDLE");
  }

  /** Google closes a socket now and then: with its handle another one goes on with the same conversation. */
  protected override renews(): boolean {
    if (this.isRenewing) return true;
    if (this.resumptionHandle === undefined) return false;
    this.isRenewing = true;
    this.running(this.renew());
    return true;
  }

  private async renew(): Promise<void> {
    try {
      await this.connect();
      this.interrupted = false;
    } catch {
      if (!this.closed) log("live-voice.provider-lost", { how: "not-renewed" });
      this.finish("provider", "Voice connection ended.");
    } finally {
      this.isRenewing = false;
    }
  }

  protected handleMessage(message: Record<string, unknown>): void {
    const resumption = message.sessionResumptionUpdate;
    if (isRecord(resumption) && resumption.resumable !== false) {
      const handle = stringOrEmpty(resumption.newHandle);
      if (handle.length > 0) this.resumptionHandle = handle;
    }
    if ("goAway" in message) this.renews();
    // His words come only once he stopped: until then this alone says he is speaking.
    if (isRecord(message.voiceActivity)) {
      if (message.voiceActivity.type === "ACTIVITY_START") {
        this.typedDuringReply = false;
        this.beginSpeech();
        this.goodbyeSpokenOver();
      } else if (message.voiceActivity.type === "ACTIVITY_END")
        this.speechStopped();
    }
    const cancelled = isRecord(message.toolCallCancellation)
      ? message.toolCallCancellation.ids
      : undefined;
    if (Array.isArray(cancelled) && cancelled.includes(this.input.callId))
      this.beginSpeech();
    this.tellUsage(message.usageMetadata);
    if (
      isRecord(message.toolCall) &&
      Array.isArray(message.toolCall.functionCalls)
    ) {
      for (const call of message.toolCall.functionCalls) {
        if (isRecord(call)) this.called(call);
      }
    }
    if (isRecord(message.serverContent)) this.spoken(message.serverContent);
  }

  private called(call: Record<string, unknown>): void {
    const id = stringOrEmpty(call.id);
    const args = isRecord(call.args) ? call.args : {};
    switch (call.name) {
      case "ask_life": {
        if (this.typedDuringReply) {
          this.answerAsk(id, { error: "The request was superseded." });
          return;
        }
        this.turnAsked = true;
        this.running(this.askLife(id, stringOrEmpty(args.words).trim()));
        return;
      }
      case "look_up_name": {
        this.running(
          this.namesLike(args.name).then((found) => {
            this.answer(id, "look_up_name", found);
          })
        );
        return;
      }
      case "end_conversation": {
        this.sayGoodbye();
        this.answer(id, "end_conversation", { ok: true }, "SILENT");
        break;
      }
      default:
    }
  }

  private spoken(content: Record<string, unknown>): void {
    if (content.interrupted === true) {
      this.interrupted = true;
      if (
        !this.typedDuringReply &&
        (this.turnAsked ||
          this.input.callId !== undefined ||
          this.sawVoiceSinceHeard)
      )
        this.beginSpeech();
      if (this.typedDuringReply) {
        this.typedDuringReply = false;
        this.sawVoiceSinceHeard = false;
      }
      this.endTurn();
      this.cutPlayback();
    }
    const heard = isRecord(content.inputTranscription)
      ? stringOrEmpty(content.inputTranscription.text)
      : "";
    // Gemini can send the next transcript without an activity marker.
    if (heard.length > 0 && this.input.consumed === true && !this.turnAsked)
      this.beginSpeech();
    if (heard.length > 0 && !this.input.typed) {
      if (this.sawVoiceSinceHeard || this.isGoodbyeSpokenOver()) {
        // Words after the voice spoke, or begun after its goodbye, are new ones: they take a goodbye back.
        if (heard.trim().length > 0) this.cancelGoodbye();
        this.currentHeard = "";
        this.beginSpeech();
        this.sawVoiceSinceHeard = false;
      }
      this.input.words += heard;
      this.currentHeard += heard;
      this.tellHeard();
    }
    if (this.interrupted) {
      // The next input may already be arriving while the cut turn drains.
      if (content.turnComplete === true) {
        this.interrupted = false;
        this.typedDuringReply = false;
        this.turnCompleted();
      }
      return;
    }
    const said = isRecord(content.outputTranscription)
      ? stringOrEmpty(content.outputTranscription.text)
      : "";
    if (said.length > 0) this.tellSaid(said);
    const turn = content.modelTurn;
    if (isRecord(turn) && Array.isArray(turn.parts)) {
      for (const part of turn.parts) {
        const pcm =
          isRecord(part) && isRecord(part.inlineData)
            ? stringOrEmpty(part.inlineData.data)
            : "";
        if (pcm.length > 0) this.playVoice(pcm);
      }
    }
    if (content.turnComplete !== true) return;
    // Words he said over the voice open the next turn: only answered ones are forgotten.
    const isAnswered = this.sawVoiceSinceHeard || this.turnAsked;
    if (isAnswered && !this.pendingGoodbye && !this.typedDuringReply) {
      this.currentHeard = "";
      if (this.input.callId === undefined || this.input.consumed === true)
        this.beginSpeech();
      this.sawVoiceSinceHeard = false;
    }
    this.typedDuringReply = false;
    this.turnCompleted();
    if (this.pendingGoodbye) this.goodbyeSaid();
  }

  private tellUsage(usage: unknown): void {
    if (!isRecord(usage)) return;
    const tokens = (details: unknown, modality: string): number =>
      Array.isArray(details)
        ? details.reduce<number>(
            (sum, d) =>
              isRecord(d) && d.modality === modality
                ? sum + positiveNumberOf(d.tokenCount)
                : sum,
            0
          )
        : 0;
    this.report({
      kind: "usage",
      usage: {
        audioIn: tokens(usage.promptTokensDetails, "AUDIO"),
        audioOut: tokens(usage.responseTokensDetails, "AUDIO"),
        cachedAudioIn: tokens(usage.cacheTokensDetails, "AUDIO"),
        cachedTextIn: tokens(usage.cacheTokensDetails, "TEXT"),
        model: `gemini:${LIVE_VOICE_MODELS.gemini}`,
        textIn: tokens(usage.promptTokensDetails, "TEXT"),
        // Google bills what it thought as text.
        textOut:
          tokens(usage.responseTokensDetails, "TEXT") +
          positiveNumberOf(usage.thoughtsTokenCount),
      },
    });
  }
}

export const sampleGeminiVoice = (
  params: Pick<LiveVoiceSessionParams, "apiKey" | "choices" | "timings">
): Promise<Buffer> =>
  voiceSampleOf(
    (rest) => new GeminiLiveSession({ ...params, ...rest }),
    // A voice made for one language is heard in it, whatever he set.
    languageOfVoice(params.choices.voice) ?? params.choices.language
  );
