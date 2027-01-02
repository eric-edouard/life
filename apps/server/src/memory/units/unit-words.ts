import {
  redact,
  redactSpokenSecrets,
  redactVoiceMemoryTurns,
} from "../../core/redact";
import type { Unit } from "../../records/unit";
import type { VoiceKind } from "../../voice-server/voice-server-speakers";
import {
  readVoiceKinds,
  voiceKey,
} from "../../voice-server/voice-server-speakers";
import type { TranscriptTurn } from "../../voice-server/voice-server-transcript";
import { readTranscript } from "../../voice-server/voice-server-transcript";
import { readStore, withCaughtUpStore } from "../../voice-server/voice-store";
import type { VoiceTurn } from "../../voice-server/voice-turns";
import {
  authorOf,
  turnRef,
  turnsBetween,
} from "../../voice-server/voice-turns";
import { deletionsNow } from "../corrections/corrections";
import { deletedWordsOf } from "../corrections/deletions";
import type { Truth } from "../identity/read-truth";
import { OWNER } from "../identity/read-truth";
import { localDate } from "../time/zone-store";
import type { SourceLine } from "./quote-check";
import { kindOf, listening } from "./sources";
import type { Built, Resolve } from "./units";
import {
  conversationKeyOf,
  isFrozen,
  lineOf,
  MARKED,
  oneToOne,
  reactionQuoteOf,
  speakerOf,
  UNKNOWN,
} from "./units";
import { voiceNames } from "./voice-units";

const FETCHES = 8;

/** `read` of each key, a few requests at a time, by key. */
export async function readEach<T>(
  keys: string[],
  read: (key: string) => Promise<T>
) {
  const out = new Map<string, T>();
  const list = [...new Set(keys)];
  for (let i = 0; i < list.length; i += FETCHES) {
    await Promise.all(
      list.slice(i, i + FETCHES).map(async (key) => {
        out.set(key, await read(key));
      })
    );
  }
  return out;
}

/** Hearing retries a failed recording, including a 404. Keep turn positions even when their words are deleted. */
export const readRequiredTranscript = async (
  job: string,
  hasTiming = false
): Promise<TranscriptTurn[]> => {
  const list = await readTranscript(job, hasTiming);
  const deletions = deletionsNow();
  for (const [i, turn] of list.entries()) {
    const ref = `${job}:${i}`;
    turn.text = deletedWordsOf(ref, turn.text, deletions);
  }
  return list;
};

/** Historical reads tolerate a lost recording, but propagate every other failure. */
export function transcripts(
  turns: { jobId: string }[],
  { withTiming = false }: { withTiming?: boolean } = {}
) {
  return readEach(
    turns.map((t) => t.jobId),
    (job) =>
      readRequiredTranscript(job, withTiming).catch((e: unknown) => {
        if (
          typeof e === "object" &&
          e !== null &&
          "status" in e &&
          e.status === 404
        ) {
          return [];
        }
        throw e;
      })
  );
}

/**
 * The lines of each group of turns among `turnsById`, from the voice server's words and how it heard the voices of its
 * `conversations` (`voiceLines`; `keep` drops an unnamed voice by how it was heard). A read that failed throws.
 */
export async function turnLines(
  turnsById: Map<string, VoiceTurn[]>,
  conversations: string[],
  resolve: Resolve,
  keep?: (v: VoiceKind | undefined, voice: string) => boolean,
  /** The conversation of each `turnsById` key (`conversationKeyOf`), for his word said of one. */
  conversationOf = new Map<string, string>(),
  /** The voices (`voiceKey`) a voice card asks about (`voiceLines`). */
  asked?: ReadonlySet<string>
) {
  const jobs = await transcripts([...turnsById.values()].flat());
  const heard = await readEach(conversations, readVoiceKinds);
  const kinds = new Map([...heard.values()].flatMap((m) => [...m]));
  return new Map(
    [...turnsById].map(([id, said]) => [
      id,
      voiceLines(
        said,
        jobs,
        resolve,
        kinds,
        keep,
        conversationOf.get(id),
        asked
      ),
    ])
  );
}

/** Conversation-day records are selected by each turn's start date. Older frozen chapters keep their stored bounds. */
export function turnsOnUnitDay(turns: VoiceTurn[], unit?: Unit) {
  return unit && !isFrozen(unit)
    ? turns.filter((t) => localDate(t.at) === unit.date)
    : turns;
}

/**
 * The lines of each voice unit among `units`, by unit id: who spoke and when from the watcher's store, the words from
 * the voice server (`turnLines`). The one way the memory steps read a recording's words.
 */
export async function spokenLines(
  units: Unit[],
  resolve: Resolve,
  truth: Pick<Truth, "people">,
  open = readStore
) {
  const voice = units.filter((u) => kindOf(u.source) === "voice");
  if (!listening() || voice.length === 0) {
    return new Map<string, SourceLine[]>();
  }
  const names = voiceNames(truth);
  const turns = await withCaughtUpStore(
    (store) =>
      new Map(
        voice.map((u) => [
          u.id,
          turnsOnUnitDay(turnsBetween(store, u.key, u.start, u.end, names), u),
        ])
      ),
    open
  );
  return await turnLines(
    turns,
    voice.map((u) => u.key),
    resolve,
    undefined,
    new Map(voice.map((u) => [u.id, conversationKeyOf(u)]))
  );
}

/**
 * The conversation-days among `units` with their text filled from their words, as the episodes model reads them (its
 * `head`): the title, then each turn as `HH:MM speaker: words`, and `MARKED` when it holds his words to Life (a mark). Life holds
 * no words, so they are fetched only for the days being read. Other units (a chapter unit among them) come back as
 * they are.
 */
export async function voiceText(
  units: Built[],
  resolve: Resolve,
  truth: Pick<Truth, "people">,
  open = readStore
) {
  const spoken = await spokenLines(
    units.map((b) => b.unit).filter((u) => !isFrozen(u)),
    resolve,
    truth,
    open
  );
  return units.map((b) => {
    const lines = spoken.get(b.unit.id);
    if (!lines) {
      return b;
    }
    const said = lines.map((l) => {
      const speaker =
        l.voiceMatch === true ? `${l.speaker} (voice match)` : l.speaker;
      const unknownAs =
        l.voiceMatch === true
          ? `${l.speaker.slice(UNKNOWN.length)} (voice match)`
          : l.speaker.slice(UNKNOWN.length);
      return lineOf(l.at, speaker, unknownAs, l.text);
    });
    const text = [
      redactSpokenSecrets(b.unit.title),
      ...said,
      ...(b.unit.marked ? [MARKED] : []),
    ];
    return { ...b, text: text.join("\n") };
  });
}

/** The lines of a chat-day or mail thread-day, each cited to its message id. */
export function chatLines(b: Built, resolve: Resolve): SourceLine[] {
  const name = oneToOne(b);
  const kind = kindOf(b.unit.source);
  return b.messages.map((m) => {
    const speaker = speakerOf(
      b.unit.source,
      m,
      resolve,
      conversationKeyOf(b.unit)
    );
    // An agent's line keeps no handle, so it is never resolved to a person when read (`aboutNow`).
    const from = m.fromMe || kind === "agent" ? {} : { from: m.sender };
    const quoteText = reactionQuoteOf(m.reaction?.onText);
    return {
      at: m.at,
      ...from,
      ref: m.id,
      ...(quoteText && m.reaction
        ? {
            quoted: {
              ref: m.reaction.onId,
              text: redact(quoteText),
              ...(typeof m.reaction.onSender === "string" &&
              m.reaction.onSender !== ""
                ? {
                    speaker: speakerOf(
                      b.unit.source,
                      {
                        fromMe: m.reaction.onSender === "me",
                        sender: m.reaction.onSender,
                      },
                      resolve,
                      conversationKeyOf(b.unit)
                    ),
                    ...(m.reaction.onSender === "me"
                      ? {}
                      : { from: m.reaction.onSender }),
                  }
                : {}),
            },
          }
        : {}),
      speaker,
      ...(speaker.startsWith(UNKNOWN) && typeof name === "string" && name !== ""
        ? { speakerName: name }
        : {}),
      text: redact(m.text),
    };
  });
}

/** Where a voice's author came from (`authorOf`); not the owner. */
const fromOf = (t: VoiceTurn) => {
  const from = authorOf(t);
  return typeof from === "string" && from !== "" ? { from } : {};
};

/** How a voice no one named was heard, when not in the room talking with him (`readVoiceKinds`): its words' prefix. */
const HEARD: Record<string, string> = {
  announcement: "(an announcement) ",
  media: "(from a screen or speaker) ",
  phone: "(over the phone) ",
};
/** Whether a voice talks with him, as the voice server heard it (true for one it never classified). */
export const isTalkingWithOwner = (v?: VoiceKind) =>
  !v || v.withOwner !== false;
const heardAs = (v: VoiceKind | undefined) =>
  v
    ? (HEARD[v.kind] ??
      (isTalkingWithOwner(v) ? "" : "(nearby, not talking with him) "))
    : "";

/**
 * The lines of recorded turns, each cited `jobId:turnIndex@capturedAt`; a turn with no words is left out, an unnamed
 * one the voice server says is his is the owner's, another says how it was heard (`kinds`, `heardAs`): over a phone, nearby.
 * A voice `asked` about is not said to be nearby: "not talking with him" is also how his own unnamed voice is heard.
 */
export function voiceLines(
  turns: VoiceTurn[],
  jobs: Map<string, { speakerId: string | null; text: string }[]>,
  resolve: Resolve,
  kinds = new Map<string, VoiceKind>(),
  keep = (_v: VoiceKind | undefined, _voice: string) => true,
  inConversation?: string,
  asked: ReadonlySet<string> = new Set()
): SourceLine[] {
  const safe = redactVoiceMemoryTurns(
    turns.map((t) => jobs.get(t.jobId)?.[t.turnIndex]?.text ?? "")
  );
  return turns.flatMap((t, i) => {
    const turn = jobs.get(t.jobId)?.[t.turnIndex];
    if (turn === undefined || turn.text.trim() === "") {
      return [];
    }
    const unnamed = t.owner
      ? OWNER
      : `${UNKNOWN}${turn.speakerId ?? "speaker"}`;
    const voice = voiceKey(t.jobId, turn.speakerId);
    const kind = kinds.get(voice);
    if (
      !(
        (typeof t.name === "string" && t.name !== "") ||
        t.owner ||
        keep(kind, voice)
      )
    ) {
      return [];
    }
    const isAsked = asked.has(voice) && kind?.kind === "live";
    const ownerConfirmed =
      t.basis === "owner" || (t.owner && t.basis !== "recognized");
    const isRecognized =
      t.basis === "recognized" &&
      (t.owner || (t.name !== null && t.name !== ""));
    return [
      {
        at: t.at,
        ...fromOf(t),
        ref: turnRef(t.jobId, t.turnIndex, t.at),
        speaker:
          typeof t.name === "string" && t.name !== ""
            ? (resolve(t.name, undefined, inConversation) ??
              `${UNKNOWN}${t.name}`)
            : unnamed,
        ...(isRecognized ? { voiceMatch: true } : {}),
        text: `${ownerConfirmed || isAsked ? "" : heardAs(kind)}${safe[i] ?? ""}`,
        voice: turn.speakerId ?? "speaker",
      },
    ];
  });
}
