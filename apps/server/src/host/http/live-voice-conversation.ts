import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { releasePath, takeOwned } from "../../core/lock";
import { log } from "../../core/log";
import { LIFE_STATE_DIR } from "../../core/paths";
import { isObject } from "../../core/settings-schema";
import { PluginManifest } from "../../plugins/contract";
import { PluginHostRpcError } from "../../plugins/host-rpc";
import {
  isValidPcmBase64,
  runLiveVoiceShortCall,
  startLiveVoiceProcess,
} from "../../plugins/plugin-process";
import type { LiveVoiceProcessHandle } from "../../plugins/plugin-process";
import { readPluginSecrets } from "../../plugins/plugin-secrets";
import { readPluginSettings } from "../../plugins/plugin-settings";
import { findEnabledLiveVoicePlugin } from "../../plugins/plugin-state";
import {
  LIVE_VOICE_SAMPLE_RATE_HZ,
  LIVE_VOICE_MAX_SPEED,
  LIVE_VOICE_MIN_SPEED,
  LiveVoiceExchange,
  LiveVoiceVoicesResponse,
} from "../../wire/live-voice";
import type {
  LiveVoiceEndReason,
  LiveVoiceEvent,
  LiveVoiceInfo,
  LiveVoiceInputRequest,
  LiveVoiceScreenRequest,
} from "../../wire/live-voice";
import type {
  MainSessionAnswer,
  MainSessionAsk,
  MainSessionLine,
  MainSessionScreen,
} from "../../wire/main-session-wire";
import { isPairedClient } from "../connector/oauth-store";
import { LIVE_VOICE_LOCK } from "../status/live-voice-running";
import { closingSoundPcm } from "./live-voice-closing-sound";
import {
  defaultIsOpenDraftCard,
  liveVoiceNewsReader,
  lookUpNameForVoice,
  readLiveVoiceContext,
  speechWordsOf,
} from "./live-voice-context";
import type { LiveVoiceContext } from "./live-voice-context";
import { askLifeMainSession, keepVoiceExchange } from "./tools/agent-tools";

// One subprocess per live voice conversation, owned by the gateway.
// Never logs spoken words or audio; never stores audio.

const ALIVE_MS = 5_000;
const CHECK_MS = 1_000;
const NEWS_MS = 3_000;
/** How many of its own exchanges one conversation may leave in his chat: past it a plugin is broken. */
const MAX_EXCHANGED = 200;
/** No input for this long and the connection counts as lost. */
const DETACH_MS = 10_000;
/** How long a conversation waits for its client to come back. */
/** A voice that stops by itself after working this long is started again; one that stops sooner says why. */
const PROVEN_MS = 10_000;
const NO_INPUT_MS = 60_000;
const IDLE_WORD_MS = 5 * 60_000;
const START_TIMEOUT_MS = 14_000;
/** About two minutes of sound a phone has not read yet: past it the link is stalled. */
const MAX_UNREAD_BYTES = 8 * 1024 * 1024;
const INPUT_WRITE_TIMEOUT_MS = 2_000;
const SAMPLE_TIMEOUT_MS = 15_000;
const MAX_SAMPLE_WAV_BYTES = 4 * 1024 * 1024;

const StartResultSchema = z
  .object({
    speed: z.number().min(LIVE_VOICE_MIN_SPEED).max(LIVE_VOICE_MAX_SPEED),
  })
  .strict();

const AskLifeParamsSchema = z.object({
  conversation: z.string().min(1).max(64).optional(),
  /** What the voice took his words to mean. */
  reading: z.string().trim().min(1).max(8000).optional(),
  words: z.string().trim().min(1).max(8000),
});

const LookUpNameParamsSchema = z.object({
  conversation: z.string().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(100),
});

const PluginEndedReason = z.enum(["failed", "goodbye", "provider"]);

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
  dataRoot?: string;
  detachMs?: number;
  idleWordMs?: number;
  inputWriteTimeoutMs?: number;
  isOpenDraftCard?: (id: string) => boolean;
  isPaired?: (clientId: string) => boolean;
  keepExchange?: (exchange: LiveVoiceExchange) => Promise<void>;
  lookUpName?: (said: string) => Promise<string[]>;
  maxUnreadBytes?: number;
  newsMs?: number;
  noInputMs?: number;
  provenMs?: number;
  pluginsDir?: string;
  readContext?: () => Promise<LiveVoiceContext>;
  readNews?: (conversation: string) => () => Promise<string | undefined>;
  secretsDir?: string;
  startTimeoutMs?: number;
}

interface ActivePluginTarget {
  dataDir: string;
  installId: string | undefined;
  manifest: PluginManifest;
  realPluginDir: string;
  secrets: Record<string, string>;
  settings: Record<string, boolean | number | string>;
}

const defaultPluginsDir = (): string => join(LIFE_STATE_DIR, "plugins");
const defaultDataRoot = (): string => join(LIFE_STATE_DIR, "plugin-data");

function resolveActivePlugin(
  pluginsDir = defaultPluginsDir(),
  dataRoot = defaultDataRoot(),
  secretsDir?: string
): ActivePluginTarget | undefined {
  const info = findEnabledLiveVoicePlugin(pluginsDir);
  if (info === undefined) return undefined;
  const pluginDir = join(pluginsDir, info.dir);
  const realPluginDir = realpathSync(pluginDir);
  const manifest = PluginManifest.parse(
    JSON.parse(readFileSync(join(realPluginDir, "plugin.json"), "utf8"))
  );
  const settings = readPluginSettings(
    manifest.id,
    manifest.settings ?? [],
    dataRoot
  );
  const secrets = readPluginSecrets(manifest.id, secretsDir);
  return {
    dataDir: join(dataRoot, manifest.id),
    installId: info.installId,
    manifest,
    realPluginDir,
    secrets,
    settings,
  };
}

function startFailureMessageOf(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error);
  if (/API_KEY|missing.*key|key.*not set/i.test(msg)) {
    return "This plugin needs its API key.";
  }
  if (/timed out/i.test(msg)) {
    return "The voice plugin took too long to start.";
  }
  if (/exited|closed|not running/i.test(msg)) {
    return "The voice plugin stopped before it could start.";
  }
  return "Could not start the voice conversation.";
}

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
type EndCause = "end-button" | "never-ready" | "unpaired" | "voice-restarts";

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
    req: LiveVoiceInputRequest
  ) => Promise<"taken" | "repeated" | "ended">;
  takeScreen: (screen: MainSessionScreen) => void;
}

export interface LiveVoiceManager {
  end: (clientId: string, conversation: string) => void;
  info: () => LiveVoiceInfo | null;
  input: (
    clientId: string,
    req: LiveVoiceInputRequest
  ) => Promise<"taken" | "repeated" | "ended">;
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
  const startTimeoutMs = deps.startTimeoutMs ?? START_TIMEOUT_MS;
  const inputWriteTimeoutMs =
    deps.inputWriteTimeoutMs ?? INPUT_WRITE_TIMEOUT_MS;
  const pluginsDir = deps.pluginsDir;
  const dataRoot = deps.dataRoot;
  const secretsDir = deps.secretsDir;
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
  const lastEnds = new Map<string, { ended: LiveVoiceEvent; id: string }>();
  // When anyone last spoke with a client's lost voice: starting it again never restarts the idle limit.
  const lostActivityAt = new Map<string, number>();

  function info(): LiveVoiceInfo | null {
    const target = findEnabledLiveVoicePlugin(pluginsDir);
    if (target === undefined) return null;
    return {
      ...(target.appearance !== undefined
        ? { appearance: target.appearance }
        : {}),
      id: target.id,
      name: target.name,
    };
  }

  function open(
    auth: LiveVoiceAuth,
    greets: boolean,
    resume?: string
  ): OpenedLiveVoice {
    const lastEnd = lastEnds.get(auth.clientId);
    if (resume !== undefined && lastEnd?.id === resume) {
      return refusedLiveVoice(resume, lastEnd.ended);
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
    const preReadyNotifications: { method: string; params: unknown }[] = [];
    let proc: LiveVoiceProcessHandle | undefined;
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
      cause?: EndCause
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
      const endedEvent: LiveVoiceEvent = {
        kind: "ended",
        ...(message !== undefined && message.length > 0 ? { message } : {}),
        reason,
      };
      lastEnds.set(auth.clientId, { ended: endedEvent, id });
      const handle = proc;
      proc = undefined;
      if (handle !== undefined && !handle.isClosed()) {
        void handle
          .notify("liveVoice.end", { conversation: id })
          .catch((e: unknown) => {
            log("live-voice.end-notify-error", {
              conversation: id,
              reason: e instanceof Error ? e.message : String(e),
            });
          });
        handle.close();
      }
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
    };

    /**
     * The voice stopped by itself: its provider's connection, its hour's limit, a crash. Its stream closes with no
     * `ended`, which a phone takes for a lost connection: it comes back and gets a new voice.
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
      const lost = controller;
      controller = undefined;
      finish(reason, message, "voice-restarts");
      lastEnds.delete(auth.clientId);
      lostActivityAt.set(auth.clientId, lastActivityAt);
      try {
        lost?.close();
      } catch {
        // Already closed.
      }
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

    const session: ActiveSession = {
      attach: (renewed) => {
        admittedUntil = renewed.expiresAt;
        log("live-voice.resumed", { conversation: id });
        return attach();
      },
      clientId: auth.clientId,
      close: finish,
      id,
      takeInput: async (req) => {
        if (isEnded) return "ended";
        lastInputAt = clock().getTime();
        if (req.n <= lastN) {
          return "repeated";
        }
        lastN = req.n;
        const handle = proc;
        if (handle === undefined || handle.isClosed()) {
          return "ended";
        }
        try {
          if (req.pcm !== undefined) {
            await handle.notify(
              "liveVoice.hear",
              { conversation: id, pcm: req.pcm },
              inputWriteTimeoutMs
            );
          }
          if (req.text !== undefined) {
            lastActivityAt = clock().getTime();
            await handle.notify(
              "liveVoice.read",
              { conversation: id, text: req.text },
              inputWriteTimeoutMs
            );
          }
        } catch {
          voiceLost("failed", "Voice plugin stopped responding.");
          return "ended";
        }
        return "taken";
      },
      takeScreen: (screen) => {
        screenNow = screen;
      },
    };
    active = session;
    runningLock = takeOwned(LIVE_VOICE_LOCK);

    const opened = attach();
    // From before `ready`: a phone that hears nothing for two of these takes the connection for lost.
    aliveTimer = setInterval(() => {
      emit({ kind: "alive" });
    }, aliveMs);
    aliveTimer.unref();
    void runConversation();

    async function runConversation(): Promise<void> {
      const target = resolveActivePlugin(pluginsDir, dataRoot, secretsDir);
      if (target === undefined) {
        finish("off", "Live voice plugin is not enabled.");
        return;
      }
      // From before the voice is told his recent chat, so nothing falls between the two.
      const nextNews = readNews(id);
      const expectedPluginId = target.manifest.id;
      const expectedInstallId = target.installId;

      /** Why this conversation may no longer run, or undefined while it may. */
      const revokedReason = (): LiveVoiceEndReason | undefined => {
        if (
          (admittedUntil !== undefined &&
            clock().getTime() >= admittedUntil * 1000) ||
          !isPaired(auth.clientId)
        ) {
          return "owner";
        }
        const current = findEnabledLiveVoicePlugin(pluginsDir);
        return current?.id === expectedPluginId &&
          current.installId === expectedInstallId
          ? undefined
          : "off";
      };

      const finishRevoked = (revoked: LiveVoiceEndReason): void => {
        finish(
          revoked,
          undefined,
          revoked === "owner" ? "unpaired" : undefined
        );
      };

      /** Switching a plugin off stops its process first: that is his act, not a failure. */
      const failOrOff = (message: string): void => {
        const revoked = revokedReason();
        if (revoked === undefined) voiceLost("failed", message);
        else finishRevoked(revoked);
      };

      const onAskLife = async (rawParams: unknown): Promise<unknown> => {
        if (isEnded) {
          throw new PluginHostRpcError(
            -32_003,
            "live voice conversation has ended"
          );
        }
        const parsed = AskLifeParamsSchema.safeParse(rawParams);
        if (!parsed.success) {
          throw new PluginHostRpcError(
            -32_602,
            "invalid params: expected { words }"
          );
        }
        if (
          parsed.data.conversation !== undefined &&
          parsed.data.conversation !== id
        ) {
          throw new PluginHostRpcError(
            -32_003,
            "conversation id does not match active conversation"
          );
        }
        const ask = ++askSeq;
        inFlightAsks += 1;
        lastActivityAt = clock().getTime();
        emit({ ask, kind: "asked", words: parsed.data.words });
        try {
          const answer = await askLife(
            {
              input: "live",
              key: `live:${id}:${ask}`,
              ...(parsed.data.reading === undefined
                ? {}
                : { reading: parsed.data.reading }),
              ...(screenNow === undefined ? {} : { screen: screenNow }),
              words: parsed.data.words,
            },
            (line) => {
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
          emit({ ask, kind: "answered" });
        }
      };

      const onLookUpName = async (rawParams: unknown): Promise<unknown> => {
        const parsed = LookUpNameParamsSchema.safeParse(rawParams);
        if (!parsed.success) {
          throw new PluginHostRpcError(
            -32_602,
            "invalid params: expected { name }"
          );
        }
        if (isEnded || (parsed.data.conversation ?? id) !== id) {
          throw new PluginHostRpcError(
            -32_003,
            "host.lookUpName is allowed only inside its own open conversation"
          );
        }
        lastActivityAt = clock().getTime();
        return { names: await lookUpName(parsed.data.name) };
      };

      const handleNotification = (method: string, params: unknown): void => {
        if (isEnded || !isObject(params)) return;
        if (params.conversation !== id) return;
        if (method === "liveVoice.sound") {
          if (isValidPcmBase64(params.pcm)) {
            emit({ kind: "sound", pcm: params.pcm });
          }
          return;
        }
        if (method === "liveVoice.heard" && typeof params.text === "string") {
          lastActivityAt = clock().getTime();
          emit({ kind: "heard", text: params.text.slice(0, 8000) });
          return;
        }
        if (method === "liveVoice.said" && typeof params.text === "string") {
          lastActivityAt = clock().getTime();
          emit({ kind: "said", text: params.text.slice(0, 8000) });
          return;
        }
        if (method === "liveVoice.interrupted") {
          log("live-voice.interrupted", { conversation: id });
          emit({ kind: "interrupted" });
          return;
        }
        if (method === "liveVoice.exchanged") {
          if (exchangeSeq >= MAX_EXCHANGED) return;
          exchangeSeq += 1;
          const exchange = LiveVoiceExchange.safeParse({
            heard: params.heard,
            key: `live:${id}:said:${exchangeSeq}`,
            said: params.said,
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
        if (method === "liveVoice.ended") {
          const parsedReason = PluginEndedReason.safeParse(params.reason);
          const reason: LiveVoiceEndReason = parsedReason.success
            ? parsedReason.data
            : "provider";
          const message =
            typeof params.message === "string" && params.message.length > 0
              ? params.message.slice(0, 1000)
              : undefined;
          if (reason === "goodbye") {
            // Last in the stream: the apps play what is queued before they close.
            emit({ kind: "sound", pcm: closingSoundPcm() });
            finish(reason, message);
          } else voiceLost(reason, message);
        }
      };

      const onNotification = (method: string, params: unknown): void => {
        if (isEnded) return;
        if (readyAt === undefined) {
          if (preReadyNotifications.length < 64) {
            preReadyNotifications.push({ method, params });
          }
          return;
        }
        handleNotification(method, params);
      };

      const onExit = (): void => {
        if (!isEnded) {
          failOrOff("Voice plugin exited unexpectedly.");
        }
      };

      try {
        // Start the plugin subprocess and read Life context in parallel for lowest latency.
        const [procResult, ctxResult] = await Promise.allSettled([
          startLiveVoiceProcess(
            target.manifest,
            target.realPluginDir,
            target.dataDir,
            target.settings,
            target.installId,
            target.secrets,
            { onAskLife, onExit, onLookUpName, onNotification },
            startTimeoutMs
          ),
          readContext(),
        ]);

        if (procResult.status === "rejected") {
          throw procResult.reason;
        }
        const handle = procResult.value;
        if (isEnded) {
          handle.close();
          return;
        }
        proc = handle;
        if (ctxResult.status === "rejected") {
          throw ctxResult.reason;
        }
        const context = ctxResult.value;

        const rawStart = await handle.call(
          "liveVoice.start",
          {
            conversation: id,
            greets,
            instructions: context.instructions,
          },
          startTimeoutMs
        );
        if (hasEnded()) return;
        const revokedAtStart = revokedReason();
        if (revokedAtStart !== undefined) {
          finishRevoked(revokedAtStart);
          return;
        }
        ({ speed } = StartResultSchema.parse(rawStart));
        lastInputAt = clock().getTime();
        lastActivityAt = carriedActivityAt ?? clock().getTime();
        readyAt = clock().getTime();
        emit({ conversation: id, kind: "ready", speed });
        for (const buffered of preReadyNotifications) {
          handleNotification(buffered.method, buffered.params);
        }
        preReadyNotifications.length = 0;
        // A buffered line may have ended it: `isEnded` changes inside the calls above.
        if (hasEnded()) return;

        checkTimer = setInterval(() => {
          if (isEnded) return;
          const nowMs = clock().getTime();
          const revoked = revokedReason();
          if (revoked !== undefined) {
            finishRevoked(revoked);
            return;
          }
          if (nowMs - lastInputAt >= noInputMs) {
            finish("quiet");
            // Only the connection ended this one: its phone coming back starts a new one.
            lastEnds.delete(auth.clientId);
            lostActivityAt.set(auth.clientId, lastActivityAt);
            return;
          }
          if (nowMs - lastInputAt >= detachMs) detach();
          if (inFlightAsks === 0 && nowMs - lastActivityAt >= idleWordMs) {
            finish("quiet");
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
              await handle.notify("liveVoice.context", {
                conversation: id,
                text: news,
              });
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
      } catch (error) {
        log("live-voice.start-failed", {
          conversation: id,
          reason: error instanceof Error ? error.message : String(error),
        });
        failOrOff(startFailureMessageOf(error));
      }
    }

    return opened;
  }

  async function input(
    clientId: string,
    req: LiveVoiceInputRequest
  ): Promise<"taken" | "repeated" | "ended"> {
    if (
      active === null ||
      active.id !== req.conversation ||
      active.clientId !== clientId
    ) {
      return "ended";
    }
    return await active.takeInput(req);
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
    const target = resolveActivePlugin(pluginsDir, dataRoot, secretsDir);
    if (target === undefined) {
      throw new Error("Live voice plugin is not enabled.");
    }
    const raw = await runLiveVoiceShortCall(
      target.manifest,
      target.realPluginDir,
      target.dataDir,
      target.settings,
      target.installId,
      target.secrets,
      "liveVoice.voices",
      {},
      SAMPLE_TIMEOUT_MS
    );
    const list = Array.isArray(raw)
      ? { voices: raw }
      : isObject(raw) && Array.isArray(raw.voices)
        ? raw
        : null;
    if (list === null) {
      throw new TypeError("plugin liveVoice.voices returned invalid list");
    }
    return LiveVoiceVoicesResponse.parse(list);
  }

  async function sample(voiceId: string): Promise<Uint8Array> {
    const target = resolveActivePlugin(pluginsDir, dataRoot, secretsDir);
    if (target === undefined) {
      throw new Error("Live voice plugin is not enabled.");
    }
    const raw = await runLiveVoiceShortCall(
      target.manifest,
      target.realPluginDir,
      target.dataDir,
      target.settings,
      target.installId,
      target.secrets,
      "liveVoice.sample",
      { voice: voiceId },
      SAMPLE_TIMEOUT_MS
    );
    if (!isObject(raw)) {
      throw new TypeError("plugin liveVoice.sample returned invalid response");
    }
    if (typeof raw.wav === "string" && raw.wav.length > 0) {
      const wav = Buffer.from(raw.wav, "base64");
      if (
        wav.byteLength < 44 ||
        wav.byteLength > MAX_SAMPLE_WAV_BYTES ||
        wav.subarray(0, 4).toString("ascii") !== "RIFF"
      ) {
        throw new Error("plugin liveVoice.sample returned invalid WAV");
      }
      return new Uint8Array(wav);
    }
    if (typeof raw.pcm === "string" && raw.pcm.length > 0) {
      const pcm = Buffer.from(raw.pcm, "base64");
      if (
        pcm.byteLength === 0 ||
        pcm.byteLength > MAX_SAMPLE_WAV_BYTES ||
        pcm.byteLength % 2 !== 0
      ) {
        throw new Error("plugin liveVoice.sample returned invalid PCM");
      }
      const rate =
        typeof raw.sampleRate === "number" &&
        Number.isInteger(raw.sampleRate) &&
        raw.sampleRate >= 8_000 &&
        raw.sampleRate <= 48_000
          ? raw.sampleRate
          : LIVE_VOICE_SAMPLE_RATE_HZ;
      return encodePcmAsWav(pcm, rate);
    }
    throw new TypeError("plugin liveVoice.sample returned no audio");
  }

  return { end, info, input, open, sample, screen, voices };
}
