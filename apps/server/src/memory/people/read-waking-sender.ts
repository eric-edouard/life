import {
  parseTurnRef,
  withVoiceTurnLookup,
} from "../../sources/voice-server/voice-turns";
import { deletionsNow } from "../corrections/corrections";
import { isGone } from "../corrections/deletions";
import { OWNER } from "../identity/read-truth";
import { parseRef } from "../refs/refs";
import { readMessageById } from "../units/message-by-id";
import { speakerOf } from "../units/units";
import type { People } from "./read-people";
import { voicePersonOf } from "./who";

/** Who sent what woke a matter, where and when, read from the stored message or recorded turn: facts, never a model's. */
export interface WakingSender {
  at: string;
  /** The chat's key; none for a recorded turn. */
  chat?: string;
  /** The person he knows who wrote or said it (`person:<id>`, as folded today). */
  sender: string;
}

type Senders = Pick<People, "isGuess" | "isKnownWriter" | "refOf" | "resolve">;

/** A recorded turn's speaker, once the voice server has settled who it is (`basis`): a voice it can't name gives none. */
function readTurnSpeaker(
  ref: string,
  people: Senders
): WakingSender | undefined {
  const named = parseTurnRef(ref);
  if (!named || isGone(ref, deletionsNow())) {
    return undefined;
  }
  const turn = withVoiceTurnLookup((turnsOf) =>
    turnsOf(named.jobId).find((t) => t.turnIndex === named.turnIndex)
  );
  if (!turn || turn.owner || turn.basis === null || turn.personId === null) {
    return undefined;
  }
  const sender = voicePersonOf(
    (s) => people.resolve(s, "voice"),
    turn.personId,
    turn.name
  );
  return sender === null ? undefined : { at: turn.at, sender };
}

function readMessageSender(
  ref: string,
  people: Senders
): WakingSender | undefined {
  const r = parseRef(ref);
  if ("error" in r || r.kind !== "message") {
    return undefined;
  }
  const found = readMessageById(r);
  if (!found.found) {
    return undefined;
  }
  const { event } = found;
  return {
    at: event.at,
    chat: event.chat,
    // A phone number resolves only with the source it was written in.
    sender: people.refOf(
      speakerOf(r.source, event, () => null),
      r.source
    ),
  };
}

/**
 * Who sent the message (`msg:<source>|<id>`) or said the recorded turn (`<job>:<turn>[@<at>]`) `ref` names, when it is
 * someone he knows other than himself; none for a guess, a stranger or anything Life can't open now.
 */
export function readWakingSender(
  ref: string,
  people: Senders
): WakingSender | undefined {
  const sent = ref.startsWith("msg:")
    ? readMessageSender(ref, people)
    : readTurnSpeaker(ref, people);
  return sent &&
    sent.sender !== OWNER &&
    people.isKnownWriter(sent.sender) &&
    !people.isGuess(sent.sender)
    ? sent
    : undefined;
}
