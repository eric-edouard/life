import { log } from "../../../core/log";
import { LiveVoiceExchange } from "../../../wire/live-voice";
import type {
  LiveVoiceEndReason,
  LiveVoiceEvent,
} from "../../../wire/live-voice";
import type {
  MainSessionAnswer,
  MainSessionAsk,
  MainSessionLine,
  MainSessionScreen,
} from "../../../wire/main-session-wire";
import type { LiveVoiceIO, LiveVoiceReport, LiveVoiceUsage } from "./contract";
import { closingSoundPcm } from "./live-voice-closing-sound";
import { speechWordsOf } from "./live-voice-context";
import { sumLiveVoiceUsage } from "./live-voice-framing";

/** How many of its own exchanges one conversation may leave in his chat: past it a voice is broken. */
const MAX_EXCHANGED = 200;
const MAX_NAME_CHARS = 100;
const MAX_WORDS_CHARS = 8000;

interface LiveVoiceBridgeParams {
  askLife: (
    ask: MainSessionAsk,
    report: (line: MainSessionLine) => void
  ) => Promise<MainSessionAnswer>;
  emit: (event: LiveVoiceEvent) => void;
  finish: (reason: LiveVoiceEndReason, message?: string) => void;
  finishIfRevoked: (isKeyRefused?: boolean) => boolean;
  getScreenNow: () => MainSessionScreen | undefined;
  id: string;
  isOpenDraftCard: (id: string) => boolean;
  keepExchange: (exchange: LiveVoiceExchange) => Promise<void>;
  lookUpName: (said: string) => Promise<string[]>;
  onAskEnd: () => void;
  onAskStart: () => void;
  touchActivity: () => void;
  used: Map<string, LiveVoiceUsage>;
  voiceLost: (reason: LiveVoiceEndReason, message?: string) => void;
}

/** Builds the provider-facing IO handlers (`askLife`, `lookUpName`, `take`) for one live voice conversation. */
export function createLiveVoiceBridge(params: LiveVoiceBridgeParams): {
  askForVoice: LiveVoiceIO["askLife"];
  lookUpForVoice: LiveVoiceIO["lookUpName"];
  take: (report: LiveVoiceReport) => void;
} {
  const {
    askLife,
    emit,
    finish,
    finishIfRevoked,
    getScreenNow,
    id,
    isOpenDraftCard,
    keepExchange,
    lookUpName,
    onAskEnd,
    onAskStart,
    touchActivity,
    used,
    voiceLost,
  } = params;
  let askSeq = 0;
  let exchangeSeq = 0;

  const askForVoice: LiveVoiceIO["askLife"] = async ({ reading, words }) => {
    const ask = ++askSeq;
    onAskStart();
    touchActivity();
    const asked = words.slice(0, MAX_WORDS_CHARS);
    const mark = (phase: "dispatched" | "first-words" | "returned") =>
      log("live-voice.timing", { ask, conversation: id, phase });
    let sawWords = false;
    mark("dispatched");
    emit({ ask, kind: "asked", words: asked });
    try {
      const screenNow = getScreenNow();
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
        const spoken = speechWordsOf(answer.text, answer.acts, isOpenDraftCard);
        if (spoken.length === 0 && answer.replyEntry !== undefined) {
          return { text: "Answered together with the other question." };
        }
        return { text: spoken };
      }
      return { error: answer.what };
    } finally {
      onAskEnd();
      touchActivity();
      mark("returned");
      emit({ ask, kind: "answered" });
    }
  };

  const lookUpForVoice: LiveVoiceIO["lookUpName"] = async (name) => {
    const said = typeof name === "string" ? name.trim() : "";
    if (said.length === 0 || said.length > MAX_NAME_CHARS) {
      return { error: "Say one name." };
    }
    touchActivity();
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
        touchActivity();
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
          sum === undefined ? usage : sumLiveVoiceUsage(sum, usage)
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
        if (!finishIfRevoked(report.setup === "refused_key")) {
          voiceLost(report.reason, message);
        }
        break;
      }
      default:
    }
  };

  return { askForVoice, lookUpForVoice, take };
}
