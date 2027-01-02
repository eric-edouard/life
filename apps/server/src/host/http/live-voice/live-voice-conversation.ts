import { randomUUID } from "node:crypto";

import { clock } from "../../../core/clock";
import { sha256Hex } from "../../../core/hash";
import {
  LIVE_VOICE_PROVIDERS,
  readLiveVoiceState,
} from "../../../core/live-voice-providers";
import { releasePath, takeOwned } from "../../../core/lock";
import { log } from "../../../core/log";
import type {
  LiveVoiceEndReason,
  LiveVoiceEndRequest,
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
import { askLifeMainSession, keepVoiceExchange } from "../tools/agent-tools";
import type { LiveVoiceReport, LiveVoiceUsage } from "./contract";
import { createLiveVoiceBridge } from "./live-voice-bridge";
import {
  defaultIsOpenDraftCard,
  liveVoiceNewsReader,
  lookUpNameForVoice,
  readLiveVoiceContext,
} from "./live-voice-context";
import type {
  EndCause,
  LiveVoiceAuth,
  LiveVoiceDeps,
  LiveVoiceManager,
  OpenedLiveVoice,
  VoiceEnd,
  VoiceSetup,
} from "./live-voice-framing";
import {
  createLiveVoiceStream,
  listLiveVoices,
  openProviderSession,
  refusedLiveVoice,
  resumeEndedEventOf,
  sampleLiveVoice,
} from "./live-voice-framing";

// The one live voice conversation, owned by the gateway: who has it, when it ends, what Life tells it.
// Never logs spoken words or audio; never stores audio.

export type {
  LiveVoiceAuth,
  LiveVoiceDeps,
  LiveVoiceManager,
} from "./live-voice-framing";

const ALIVE_MS = 5_000;
const CHECK_MS = 1_000;
const NEWS_MS = 3_000;
/** No input for this long and the connection counts as lost. */
const DETACH_MS = 10_000;
/** A voice that stops by itself after working this long is started again; one that stops sooner says why. */
const PROVEN_MS = 10_000;
/** How long a conversation waits for its client to come back. */
const NO_INPUT_MS = 60_000;
const IDLE_WORD_MS = 5 * 60_000;
/** About two minutes of sound a phone has not read yet: past it the link is stalled. */
const MAX_UNREAD_BYTES = 8 * 1024 * 1024;
const START_FAILED = "Could not start the voice conversation.";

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
      return refusedLiveVoice(
        resume,
        resumeEndedEventOf(lastEnd, auth.clientId, isPaired, readVoice)
      );
    }
    if (resume !== undefined && active !== null) {
      if (active.clientId !== auth.clientId) {
        return refusedLiveVoice(resume, { kind: "ended", reason: "replaced" });
      }
      if (active.id === resume) return active.attach(auth);
    }
    const id = `lv_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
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
    let lastN = 0;
    let inFlightAsks = 0;
    let runningLock: string | null = null;
    let lastInputAt = clock().getTime();
    const carriedActivityAt =
      resume === undefined ? undefined : lostActivityAt.get(auth.clientId);
    lostActivityAt.delete(auth.clientId);
    let lastActivityAt = carriedActivityAt ?? clock().getTime();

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
      stream.closeWith(endedEvent);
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

    const stream = createLiveVoiceStream({
      getReadyEvent: () =>
        readyAt === undefined
          ? undefined
          : { conversation: id, kind: "ready", speed },
      id,
      isEnded: hasEnded,
      maxUnreadBytes,
      onAttach: () => {
        lastInputAt = clock().getTime();
      },
      onDetached: () => {
        log("live-voice.detached", { conversation: id });
      },
      onLostBeforeReady: () => {
        // Its client was never told an id to come back with.
        finish("owner", undefined, "never-ready");
      },
    });
    const { attach, detach, emit } = stream;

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
      stream.closeSilent();
      finish(reason, message, cause);
      lastEnds.delete(auth.clientId);
      lostActivityAt.set(auth.clientId, lastActivityAt);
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

      const { askForVoice, lookUpForVoice, take } = createLiveVoiceBridge({
        askLife,
        emit,
        finish,
        finishIfRevoked,
        getScreenNow: () => screenNow,
        id,
        isOpenDraftCard,
        keepExchange,
        lookUpName,
        onAskEnd: () => {
          inFlightAsks = Math.max(0, inFlightAsks - 1);
        },
        onAskStart: () => {
          inFlightAsks += 1;
        },
        touchActivity: () => {
          lastActivityAt = clock().getTime();
        },
        used,
        voiceLost,
      });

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

  function end(
    clientId: string,
    { by, conversation }: LiveVoiceEndRequest
  ): void {
    if (
      active !== null &&
      active.id === conversation &&
      active.clientId === clientId
    ) {
      active.close(
        "owner",
        undefined,
        by === "device" ? "device-sound" : "end-button"
      );
    }
  }

  return {
    end,
    info,
    input,
    open,
    sample: (voiceId) => sampleLiveVoice(readVoice, voiceId),
    screen,
    voices: () => listLiveVoices(readVoice),
  };
}
