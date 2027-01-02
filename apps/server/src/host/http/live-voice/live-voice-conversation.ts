import { randomUUID } from "node:crypto";

import type { z } from "zod";

import { clock } from "../../../core/clock";
import { sha256Hex } from "../../../core/hash";
import {
  LIVE_VOICE_PROVIDERS,
  readLiveVoiceState,
} from "../../../core/live-voice-providers";
import type { LiveVoiceNow } from "../../../core/live-voice-providers";
import { releasePath, takeOwned } from "../../../core/lock";
import { log } from "../../../core/log";
import {
  LIVE_VOICE_SAMPLE_RATE_HZ,
  LiveVoiceExchange,
  LiveVoiceVoicesResponse,
} from "../../../wire/live-voice";
import type {
  LiveVoiceEndReason,
  LiveVoiceEvent,
  LiveVoiceInfo,
  LiveVoiceInputRequest,
  LiveVoiceScreenRequest,
} from "../../../wire/live-voice";
import type {
  MainSessionAnswer,
  MainSessionAsk,
  MainSessionLine,
  MainSessionScreen,
} from "../../../wire/main-session-wire";
import { isPairedClient } from "../../connector/oauth-store";
import { LIVE_VOICE_LOCK } from "../../status/live-voice-running";
import {
  defaultIsOpenDraftCard,
  liveVoiceNewsReader,
  lookUpNameForVoice,
  readLiveVoiceContext,
  speechWordsOf,
} from "../live-voice-context";
import type { LiveVoiceContext } from "../live-voice-context";
import { askLifeMainSession, keepVoiceExchange } from "../tools/agent-tools";
import type {
  LiveVoiceIO,
  LiveVoiceReport,
  LiveVoiceSessionParams,
  LiveVoiceUsage,
} from "./contract";
import { GeminiLiveSession, sampleGeminiVoice } from "./gemini";
import { fetchGeminiVoices } from "./gemini-voices";
import { closingSoundPcm } from "./live-voice-closing-sound";
import { OPENAI_VOICES, OpenAILiveSession, sampleOpenAIVoice } from "./openai";
import type { LiveVoiceSession } from "./session";

// The one live voice conversation, owned by the gateway: who has it, when it ends, what Life tells it.
// Never logs spoken words or audio; never stores audio.

const ALIVE_MS = 5_000;
const CHECK_MS = 1_000;
const NEWS_MS = 3_000;
/** How many of its own exchanges one conversation may leave in his chat: past it a voice is broken. */
const MAX_EXCHANGED = 200;
/** No input for this long and the connection counts as lost. */
const DETACH_MS = 10_000;
/** A voice that stops by itself after working this long is started again; one that stops sooner says why. */
const PROVEN_MS = 10_000;
/** How long a conversation waits for its client to come back. */
const NO_INPUT_MS = 60_000;
const IDLE_WORD_MS = 5 * 60_000;
/** About two minutes of sound a phone has not read yet: past it the link is stalled. */
const MAX_UNREAD_BYTES = 8 * 1024 * 1024;
const MAX_NAME_CHARS = 100;
const MAX_WORDS_CHARS = 8000;
const START_FAILED = "Could not start the voice conversation.";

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

const openProviderSession = (
  provider: LiveVoiceNow["provider"],
  params: LiveVoiceSessionParams
) =>
  provider === "openai"
    ? new OpenAILiveSession(params)
    : new GeminiLiveSession(params);

/** Wraps signed 16-bit little-endian mono PCM in a standard 44-byte RIFF/WAVE header. */
export function encodePcmAsWav(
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

const sumOf = (a: LiveVoiceUsage, b: LiveVoiceUsage): LiveVoiceUsage => ({
  audioIn: a.audioIn + b.audioIn,
  audioOut: a.audioOut + b.audioOut,
  cachedAudioIn: a.cachedAudioIn + b.cachedAudioIn,
  cachedTextIn: a.cachedTextIn + b.cachedTextIn,
  model: a.model,
  textIn: a.textIn + b.textIn,
  textOut: a.textOut + b.textOut,
});

const encoder = new TextEncoder();
const lineOf = (event: LiveVoiceEvent): Uint8Array =>
  encoder.encode(`${JSON.stringify(event)}\n`);

interface OpenedLiveVoice {
  body: ReadableStream<Uint8Array>;
  /** The client left this stream: the conversation waits for it. A stream already replaced changes nothing. */
  detach: () => void;
  id: string;
}

/** What the end reason alone does not tell, for the log. */
type EndCause =
  | "end-button"
  | "never-ready"
  | "unpaired"
  | "expired"
  | "no-connection"
  | "silence"
  | "voice-restarts";
type VoiceSetup =
  | Extract<ReturnType<typeof readLiveVoiceState>, { setup: string }>
  | {
      keyDigest: string;
      provider: LiveVoiceNow["provider"];
      setup: "refused_key";
    };

type VoiceEnd = Extract<LiveVoiceEvent, { kind: "ended" }>;

interface ActiveSession {
  attach: (auth: LiveVoiceAuth) => OpenedLiveVoice;
  clientId: string;
  close: (
    reason: LiveVoiceEndReason,
    message?: string,
    cause?: EndCause
  ) => void;
  id: string;
  takeInput: (
    req: LiveVoiceInputRequest,
    expiresAt?: number
  ) => "taken" | "repeated" | "ended";
  takeScreen: (screen: MainSessionScreen) => void;
}

export interface LiveVoiceManager {
  end: (clientId: string, conversation: string) => void;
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

const refusedLiveVoice = (
  id: string,
  ended: LiveVoiceEvent
): OpenedLiveVoice => ({
  body: new ReadableStream<Uint8Array>({
    start(ctrl) {
      ctrl.enqueue(lineOf(ended));
      ctrl.close();
    },
  }),
  detach: () => undefined,
  id,
});

export function createLiveVoiceManager(
  deps: LiveVoiceDeps = {}
): LiveVoiceManager {
  const aliveMs = deps.aliveMs ?? ALIVE_MS;
  const checkMs = deps.checkMs ?? CHECK_MS;
  const newsMs = deps.newsMs ?? NEWS_MS;
  const detachMs = deps.detachMs ?? DETACH_MS;
  const noInputMs = deps.noInputMs ?? NO_INPUT_MS;
  const provenMs = deps.provenMs ?? PROVEN_MS;
  const idleWordMs = deps.idleWordMs ?? IDLE_WORD_MS;
  const maxUnreadBytes = deps.maxUnreadBytes ?? MAX_UNREAD_BYTES;
  const openSession = deps.openSession ?? openProviderSession;
  const readVoice = deps.readVoice ?? readLiveVoiceState;
  const isPaired = deps.isPaired ?? isPairedClient;
  const isOpenDraftCard = deps.isOpenDraftCard ?? defaultIsOpenDraftCard;
  const readContext = deps.readContext ?? readLiveVoiceContext;
  const readNews = deps.readNews ?? liveVoiceNewsReader;
  const keepExchange = deps.keepExchange ?? keepVoiceExchange;
  const lookUpName = deps.lookUpName ?? lookUpNameForVoice;
  const askLife =
    deps.askLife ??
    (async (
      ask: MainSessionAsk,
      report: (line: MainSessionLine) => void
    ): Promise<MainSessionAnswer> => {
      const res = await askLifeMainSession(
        ask,
        report,
        undefined,
        undefined,
        true
      );
      if ("kind" in res) {
        return res;
      }
      return { kind: "error", what: "Life did not return an answer." };
    });

  let active: ActiveSession | null = null;
  // How each client's last conversation ended: its phone may have lost the connection before it heard.
  const lastEnds = new Map<
    string,
    { ended: VoiceEnd; id: string; keyDigest?: string }
  >();
  // When anyone last spoke with a client's lost voice: starting it again never restarts the idle limit.
  const lostActivityAt = new Map<string, number>();

  function info(): LiveVoiceInfo | null {
    const voice = readVoice();
    if (voice === undefined || "setup" in voice) return null;
    const { accent, name } = LIVE_VOICE_PROVIDERS[voice.provider];
    return { appearance: { accent, symbol: "wave" }, id: voice.provider, name };
  }

  function open(
    auth: LiveVoiceAuth,
    greets: boolean,
    resume?: string
  ): OpenedLiveVoice {
    const lastEnd = lastEnds.get(auth.clientId);
    if (resume !== undefined && lastEnd?.id === resume) {
      const { ended, keyDigest } = lastEnd;
      if (ended.setup === "unpaired") {
        return refusedLiveVoice(
          resume,
          isPaired(auth.clientId) ? { kind: "ended", reason: "owner" } : ended
        );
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
        if (!same)
          return refusedLiveVoice(resume, {
            kind: "ended",
            reason: ended.reason,
          });
      }
      return refusedLiveVoice(resume, ended);
    }
    if (resume !== undefined && active !== null) {
      if (active.clientId !== auth.clientId) {
        return refusedLiveVoice(resume, { kind: "ended", reason: "replaced" });
      }
      if (active.id === resume) return active.attach(auth);
    }
    const id = `lv_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    // The stream its client reads now; undefined while the connection is lost.
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    let isEnded = false;
    const hasEnded = () => isEnded;
    let readyAt: number | undefined;
    let speed = 1;
    let admittedUntil = auth.expiresAt;
    const beforeReady: LiveVoiceReport[] = [];
    const used = new Map<string, LiveVoiceUsage>();
    let voice: ReturnType<typeof openSession> | undefined;
    let aliveTimer: ReturnType<typeof setInterval> | undefined;
    let checkTimer: ReturnType<typeof setInterval> | undefined;
    let newsTimer: ReturnType<typeof setInterval> | undefined;
    let screenNow: MainSessionScreen | undefined;
    let exchangeSeq = 0;
    let lastN = 0;
    let askSeq = 0;
    let inFlightAsks = 0;
    let runningLock: string | null = null;
    let lastInputAt = clock().getTime();
    const carriedActivityAt =
      resume === undefined ? undefined : lostActivityAt.get(auth.clientId);
    lostActivityAt.delete(auth.clientId);
    let lastActivityAt = carriedActivityAt ?? clock().getTime();

    const emit = (event: LiveVoiceEvent) => {
      if (isEnded || controller === undefined) return;
      if ((controller.desiredSize ?? 1) <= 0) {
        // Nobody reads it: a lost connection, which its phone takes up again.
        detach();
        return;
      }
      try {
        controller.enqueue(lineOf(event));
      } catch {
        // Stream closed by peer.
      }
    };

    const finish = (
      reason: LiveVoiceEndReason,
      message?: string,
      cause?: EndCause,
      setup?: VoiceSetup | { setup: "unpaired" }
    ) => {
      if (isEnded) return;
      isEnded = true;
      if (aliveTimer !== undefined) clearInterval(aliveTimer);
      if (checkTimer !== undefined) clearInterval(checkTimer);
      if (newsTimer !== undefined) clearInterval(newsTimer);
      aliveTimer = undefined;
      checkTimer = undefined;
      newsTimer = undefined;
      if (active?.id === id) {
        active = null;
      }
      if (runningLock !== null) releasePath(LIVE_VOICE_LOCK, runningLock);
      const endedEvent: VoiceEnd = {
        kind: "ended",
        ...(message !== undefined && message.length > 0 ? { message } : {}),
        provider: setup && "provider" in setup ? setup.provider : undefined,
        reason,
        setup: setup?.setup,
      };
      lastEnds.set(auth.clientId, {
        ended: endedEvent,
        id,
        keyDigest: setup?.setup === "refused_key" ? setup.keyDigest : undefined,
      });
      const ended = voice;
      voice = undefined;
      ended?.end();
      if (controller !== undefined) {
        try {
          controller.enqueue(lineOf(endedEvent));
          controller.close();
        } catch {
          // Already closed.
        }
      }
      log("live-voice.ended", {
        ...(cause !== undefined ? { cause } : {}),
        conversation: id,
        reason,
      });
      if (used.size > 0) {
        log("live-voice.spent", {
          conversation: id,
          usage: [...used.values()],
        });
      }
    };

    const finishSetup = (setup: VoiceSetup) => {
      // Changing a setting during a conversation ends it without asking him to undo his choice.
      if (readyAt !== undefined && setup.setup !== "refused_key") {
        finish("off");
        return;
      }
      const message =
        readyAt === undefined
          ? START_FAILED
          : "The voice stopped unexpectedly.";
      finish(
        setup.setup === "refused_key" ? "failed" : "off",
        setup.setup === "off" ? "Live voice is turned off." : message,
        undefined,
        setup
      );
    };

    /** Ends with no `ended`, which its phone takes for a lost connection: it comes back and gets a new voice. */
    const finishForReturn = (
      reason: LiveVoiceEndReason,
      message: string | undefined,
      cause: EndCause
    ): void => {
      const lost = controller;
      controller = undefined;
      finish(reason, message, cause);
      lastEnds.delete(auth.clientId);
      lostActivityAt.set(auth.clientId, lastActivityAt);
      try {
        lost?.close();
      } catch {
        // Already closed.
      }
    };

    /**
     * The voice stopped by itself: its provider's connection, its hour's limit, a crash.
     */
    const voiceLost = (reason: LiveVoiceEndReason, message?: string): void => {
      // A real end closes the voice too: its record stays, or its phone coming back would start another.
      if (isEnded) return;
      const isWorthRetrying =
        readyAt === undefined
          ? resume !== undefined
          : clock().getTime() - readyAt >= provenMs;
      if (!isWorthRetrying) {
        finish(reason, message);
        return;
      }
      finishForReturn(reason, message, "voice-restarts");
    };

    // Replace any existing conversation immediately so only one runs at a time.
    if (active !== null) {
      active.close("replaced");
    }

    /** Drops the stream and keeps the voice. `only`: nothing if that stream was already replaced. */
    const detach = (
      only?: ReadableStreamDefaultController<Uint8Array>
    ): void => {
      const lost = controller;
      if (lost === undefined || (only !== undefined && only !== lost)) return;
      if (isEnded) return;
      if (readyAt === undefined) {
        // Its client was never told an id to come back with.
        finish("owner", undefined, "never-ready");
        return;
      }
      controller = undefined;
      try {
        lost.close();
      } catch {
        // Already closed.
      }
      log("live-voice.detached", { conversation: id });
    };

    const attach = (): OpenedLiveVoice => {
      detach();
      lastInputAt = clock().getTime();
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
            if (readyAt !== undefined)
              emit({ conversation: id, kind: "ready", speed });
          },
        },
        new ByteLengthQueuingStrategy({ highWaterMark: maxUnreadBytes })
      );
      return { body, detach: detachOwn, id };
    };

    const held: ActiveSession = {
      attach: (renewed) => {
        admittedUntil = renewed.expiresAt;
        log("live-voice.resumed", { conversation: id });
        return attach();
      },
      clientId: auth.clientId,
      close: finish,
      id,
      takeInput: (req, expiresAt) => {
        if (isEnded) return "ended";
        // A device renews its sign-in while it talks: the conversation lasts as long as the newest one.
        if (
          admittedUntil !== undefined &&
          expiresAt !== undefined &&
          expiresAt > admittedUntil
        )
          admittedUntil = expiresAt;
        lastInputAt = clock().getTime();
        if (req.n <= lastN) {
          return "repeated";
        }
        lastN = req.n;
        if (voice === undefined) {
          return "ended";
        }
        const session = voice;
        if (req.pcm !== undefined) session.hear(req.pcm);
        if (req.text !== undefined) {
          lastActivityAt = clock().getTime();
          session.read(req.text);
        }
        // It may have ended on it.
        return hasEnded() ? "ended" : "taken";
      },
      takeScreen: (screen) => {
        screenNow = screen;
      },
    };
    active = held;
    runningLock = takeOwned(LIVE_VOICE_LOCK);

    const opened = attach();
    // From before `ready`: a phone that hears nothing for two of these takes the connection for lost.
    aliveTimer = setInterval(() => {
      emit({ kind: "alive" });
    }, aliveMs);
    aliveTimer.unref();
    void runConversation();

    async function runConversation(): Promise<void> {
      const now = readVoice();
      if (now === undefined) {
        finish("failed", START_FAILED);
        return;
      }
      if ("setup" in now) {
        finishSetup(now);
        return;
      }
      const { apiKey, provider } = now;
      // From before the voice is told his recent chat, so nothing falls between the two.
      const nextNews = readNews(id);

      /** A provider refusal belongs only to the key this session used, never a replacement. */
      const finishIfRevoked = (isKeyRefused = false): boolean => {
        if (
          admittedUntil !== undefined &&
          clock().getTime() >= admittedUntil * 1000
        ) {
          // Its sign-in ran out while it was out of reach: coming back takes a fresh one.
          finishForReturn("owner", undefined, "expired");
          return true;
        }
        if (!isPaired(auth.clientId)) {
          finish(
            "owner",
            "Your computer doesn’t know this phone right now.",
            "unpaired",
            { setup: "unpaired" }
          );
          return true;
        }
        const current = readVoice();
        if (current === undefined)
          finish(
            "failed",
            readyAt === undefined
              ? START_FAILED
              : "The voice stopped unexpectedly."
          );
        else if ("setup" in current) finishSetup(current);
        else if (current.provider !== provider) finish("off");
        else if (isKeyRefused && current.apiKey === apiKey) {
          finishSetup({
            keyDigest: sha256Hex(apiKey),
            provider,
            setup: "refused_key",
          });
        } else return false;
        return true;
      };

      const askForVoice: LiveVoiceIO["askLife"] = async ({
        reading,
        words,
      }) => {
        const ask = ++askSeq;
        inFlightAsks += 1;
        lastActivityAt = clock().getTime();
        const asked = words.slice(0, MAX_WORDS_CHARS);
        const mark = (phase: "dispatched" | "first-words" | "returned") =>
          log("live-voice.timing", { conversation: id, ask, phase });
        let sawWords = false;
        mark("dispatched");
        emit({ ask, kind: "asked", words: asked });
        try {
          const answer = await askLife(
            {
              input: "live",
              key: `live:${id}:${ask}`,
              ...(reading === undefined ? {} : { reading }),
              ...(screenNow === undefined ? {} : { screen: screenNow }),
              words: asked,
            },
            (line) => {
              // Text can be an interim update. This says nothing about when audio played.
              if (!sawWords && line.kind === "words" && line.text.trim()) {
                sawWords = true;
                mark("first-words");
              }
              if (line.kind === "step") {
                const text = `${line.verb} ${line.what}`.trim();
                if (text.length > 0) {
                  emit({ ask, kind: "step", text: text.slice(0, 400) });
                }
              }
            }
          );
          if (answer.kind === "reply") {
            const spoken = speechWordsOf(
              answer.text,
              answer.acts,
              isOpenDraftCard
            );
            if (spoken.length === 0 && answer.replyEntry !== undefined) {
              return { text: "Answered together with the other question." };
            }
            return { text: spoken };
          }
          return { error: answer.what };
        } finally {
          inFlightAsks = Math.max(0, inFlightAsks - 1);
          lastActivityAt = clock().getTime();
          mark("returned");
          emit({ ask, kind: "answered" });
        }
      };

      const lookUpForVoice: LiveVoiceIO["lookUpName"] = async (name) => {
        const said = typeof name === "string" ? name.trim() : "";
        if (said.length === 0 || said.length > MAX_NAME_CHARS) {
          return { error: "Say one name." };
        }
        lastActivityAt = clock().getTime();
        return { names: await lookUpName(said) };
      };

      const take = (report: LiveVoiceReport): void => {
        switch (report.kind) {
          case "timing": {
            log("live-voice.timing", { conversation: id, phase: report.phase });
            return;
          }
          case "sound":
          case "interrupted": {
            if (report.kind === "interrupted") {
              log("live-voice.interrupted", { conversation: id });
            }
            emit(report);
            return;
          }
          case "heard":
          case "said": {
            lastActivityAt = clock().getTime();
            emit({
              kind: report.kind,
              text: report.text.slice(0, MAX_WORDS_CHARS),
            });
            return;
          }
          case "usage": {
            const { usage } = report;
            const sum = used.get(usage.model);
            used.set(
              usage.model,
              sum === undefined ? usage : sumOf(sum, usage)
            );
            return;
          }
          case "exchanged": {
            if (exchangeSeq >= MAX_EXCHANGED) return;
            exchangeSeq += 1;
            const exchange = LiveVoiceExchange.safeParse({
              heard: report.heard,
              key: `live:${id}:said:${exchangeSeq}`,
              said: report.said,
            });
            if (!exchange.success) return;
            void keepExchange(exchange.data).catch((e: unknown) => {
              log("live-voice.exchange-not-kept", {
                conversation: id,
                reason: e instanceof Error ? e.message : String(e),
              });
            });
            return;
          }
          case "ended": {
            const message = report.message?.slice(0, 1000);
            if (report.reason === "goodbye") {
              // Last in the stream: the apps play what is queued before they close.
              emit({ kind: "sound", pcm: closingSoundPcm() });
              finish("goodbye", message);
              return;
            }
            if (!finishIfRevoked(report.setup === "refused_key"))
              voiceLost(report.reason, message);
            break;
          }
          default:
        }
      };

      const onReport = (report: LiveVoiceReport): void => {
        if (isEnded) return;
        if (
          readyAt !== undefined ||
          (report.kind === "ended" && report.setup === "refused_key")
        )
          take(report);
        else if (beforeReady.length < 64) beforeReady.push(report);
      };

      try {
        const context = await readContext();
        if (hasEnded()) return;
        const session = openSession(provider, {
          apiKey,
          choices: now.choices,
          greets,
          instructions: context.instructions,
          io: {
            askLife: askForVoice,
            lookUpName: lookUpForVoice,
            report: onReport,
          },
        });
        voice = session;
        const started = await session.start();
        if (hasEnded()) return;
        if (finishIfRevoked()) return;
        ({ speed } = started);
        lastInputAt = clock().getTime();
        lastActivityAt = carriedActivityAt ?? clock().getTime();
        readyAt = clock().getTime();
        // His device came back by itself: its voice was lost, or Life restarted.
        if (resume !== undefined)
          log("live-voice.resumed", { conversation: id, from: resume });
        emit({ conversation: id, kind: "ready", speed });
        for (const report of beforeReady.splice(0)) take(report);
        // A buffered line may have ended it: `isEnded` changes inside the calls above.
        if (hasEnded()) return;

        checkTimer = setInterval(() => {
          if (isEnded) return;
          const nowMs = clock().getTime();
          if (finishIfRevoked()) return;
          if (nowMs - lastInputAt >= noInputMs) {
            finishForReturn("quiet", undefined, "no-connection");
            return;
          }
          if (nowMs - lastInputAt >= detachMs) detach();
          if (inFlightAsks === 0 && nowMs - lastActivityAt >= idleWordMs) {
            finish("quiet", undefined, "silence");
          }
        }, checkMs);
        checkTimer.unref();

        let isReadingNews = false;
        const tellNews = async (): Promise<void> => {
          if (isReadingNews) return;
          isReadingNews = true;
          try {
            const news = await nextNews();
            if (news !== undefined && !hasEnded()) {
              session.context(news);
            }
          } finally {
            isReadingNews = false;
          }
        };
        newsTimer = setInterval(() => {
          tellNews().catch((error: unknown) => {
            // The voice goes on without it: Life still answers from its own thread.
            log("live-voice.news-error", {
              conversation: id,
              reason: error instanceof Error ? error.message : String(error),
            });
          });
        }, newsMs);
        newsTimer.unref();
      } catch {
        if (hasEnded() || finishIfRevoked()) return;
        // A provider's refusal may quote even part of the key.
        log("live-voice.start-failed", { conversation: id, provider });
        voiceLost("failed", START_FAILED);
      }
    }

    return opened;
  }

  function input(
    { clientId, expiresAt }: LiveVoiceAuth,
    req: LiveVoiceInputRequest
  ): "taken" | "repeated" | "ended" {
    if (
      active === null ||
      active.id !== req.conversation ||
      active.clientId !== clientId
    ) {
      return "ended";
    }
    return active.takeInput(req, expiresAt);
  }

  function screen(clientId: string, req: LiveVoiceScreenRequest): boolean {
    if (
      active === null ||
      active.id !== req.conversation ||
      active.clientId !== clientId
    ) {
      return false;
    }
    active.takeScreen(req.screen);
    return true;
  }

  function end(clientId: string, conversation: string): void {
    if (
      active !== null &&
      active.id === conversation &&
      active.clientId === clientId
    ) {
      active.close("owner", undefined, "end-button");
    }
  }

  async function voices(): Promise<z.infer<typeof LiveVoiceVoicesResponse>> {
    const now = readVoice();
    if (now === undefined || "setup" in now)
      throw new Error("Live voice is turned off.");
    return LiveVoiceVoicesResponse.parse({
      voices:
        now.provider === "openai"
          ? OPENAI_VOICES
          : await fetchGeminiVoices(now.apiKey),
    });
  }

  async function sample(voiceId: string): Promise<Uint8Array> {
    const now = readVoice();
    if (now === undefined || "setup" in now)
      throw new Error("Live voice is turned off.");
    const { apiKey, provider } = now;
    const params = { apiKey, choices: { ...now.choices, voice: voiceId } };
    return encodePcmAsWav(
      provider === "openai"
        ? await sampleOpenAIVoice(params)
        : await sampleGeminiVoice(params)
    );
  }

  return { end, info, input, open, sample, screen, voices };
}
