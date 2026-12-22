import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { TurnsOfJob } from "../../sources/voice-server/voice-turns";
import {
  parseTurnRef,
  withVoiceTurnLookup,
} from "../../sources/voice-server/voice-turns";
import { deletionsNow } from "../corrections/corrections";
import { isGone } from "../corrections/deletions";
import { OWNER } from "../identity/read-truth";
import { parseRef } from "../refs/refs";
import { readMessageById } from "../units/message-by-id";
import type { HandleFrom } from "../units/units";
import type { People } from "./read-people";

/** Who sent what woke a matter, where and when, read from the stored message or recorded turn: facts, never a model's. */
export interface WakingSender {
  at: string;
  /** The chat's key; none for a recorded turn. */
  chat?: string;
  /** Who wrote or said it, as folded today: `OWNER`, or the person he knows (`person:<id>`). */
  sender: string;
}

/** A message or settled turn as its store holds it, before anyone reads who that is: `names` as written, best first. */
export interface StoredWriting {
  at: string;
  chat?: string;
  from: HandleFrom;
  isHis: boolean;
  names: string[];
}

type Senders = Pick<People, "isGuess" | "isKnownWriter" | "readingNow">;

/** A recorded turn, once the voice server has settled who speaks (`basis`); none while its store can't be read. */
function readStoredTurn(
  ref: string,
  turnsOf: TurnsOfJob
): StoredWriting | undefined {
  const named = parseTurnRef(ref);
  if (!named) {
    return undefined;
  }
  try {
    const turn = turnsOf(named.jobId).find(
      (t) => t.turnIndex === named.turnIndex
    );
    return turn && turn.basis !== null
      ? {
          at: turn.at,
          from: "voice",
          isHis: turn.owner,
          names: [turn.personId, turn.name].flatMap((x) => x ?? []),
        }
      : undefined;
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "people.waking-sender" });
    return undefined;
  }
}

function readStoredMessage(ref: string): StoredWriting | undefined {
  const r = parseRef(ref);
  const found =
    "error" in r || r.kind !== "message" ? undefined : readMessageById(r);
  if (found?.found !== true) {
    return undefined;
  }
  const { event } = found;
  return {
    at: event.at,
    chat: event.chat,
    from: event.source,
    isHis: event.fromMe,
    names: [event.sender],
  };
}

/** Whom `w` reads as today: him, or someone he knows by his word, `truth/` or his Contacts; none for Life's guess, however sure. */
function senderOf(w: StoredWriting, people: Senders): string | undefined {
  if (w.isHis) {
    return OWNER;
  }
  const reading = w.names
    .map((name) => people.readingNow(name, w.from))
    .find((r) => r !== null);
  return reading &&
    reading.by !== "guess" &&
    people.isKnownWriter(reading.ref) &&
    !people.isGuess(reading.ref)
    ? reading.ref
    : undefined;
}

/**
 * Runs `read` with a reader of who sent the message (`msg:<source>|<id>`) or said the recorded turn
 * (`<job>:<turn>[@<at>]`) a ref names: him or someone he knows, none for a guess, a stranger, what he deleted or anything
 * Life can't open now. The voice store opens once at most, and a message `kept` holds is never opened again: its sender
 * never changes, only whom that sender reads as.
 */
export const withWakingSenders = <T>(
  people: Senders,
  read: (senderOfRef: (ref: string) => WakingSender | undefined) => T,
  kept = new Map<string, StoredWriting>()
): T => {
  const deletions = deletionsNow();
  return withVoiceTurnLookup((turnsOf) =>
    read((ref) => {
      if (isGone(ref, deletions)) {
        return undefined;
      }
      const isMessage = ref.startsWith("msg:");
      const w =
        kept.get(ref) ??
        (isMessage ? readStoredMessage(ref) : readStoredTurn(ref, turnsOf));
      if (w && isMessage) {
        kept.set(ref, w);
      }
      const sender = w && senderOf(w, people);
      return sender === undefined || w === undefined
        ? undefined
        : { at: w.at, ...(w.chat !== undefined && { chat: w.chat }), sender };
    })
  );
};
