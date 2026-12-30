import { readAgentServiceStore } from "../../../../agent-service-reads/agent-service-read";
import { askKeyOfEntry } from "../../../../agent-service-reads/thread-reads";
import { clock, SECOND } from "../../../../core/clock";
import { AGENT_SERVICE_ID } from "../../../../core/life-names";
import { notDone } from "../../../../core/refused";
import { settings } from "../../../../core/settings";
import { deletionsNow } from "../../../../memory/corrections/corrections";
import { isGone } from "../../../../memory/corrections/deletions";
import { readLedgerAskById } from "../../../../memory/ledger/ledger-store";
import type { LedgerEntry } from "../../../../records/ledger-entry";
import { confirmOwnerVoice } from "../../../../voice-server/teach-owner-voice";
import type { Store } from "../../../../voice-server/voice-store";
import {
  readStore,
  requireCaughtUp,
  withStore,
} from "../../../../voice-server/voice-store";
import {
  isVoiceRefusalAsk,
  parseTurnRef,
  readTurnsOfJob,
  voiceRefusalWakeTurnOf,
  whose,
} from "../../../../voice-server/voice-turns";
import type { ConfirmVoice } from "../../../../wire/main-session-wire";
import { ask, confirmedAskIdOf, readAskForRef } from "../../../acts/asks";
import type { Turn } from "../heard-turn";
import {
  continuationSpanAt,
  isBareGreeting,
  markOfTurns,
  readHeardTurns,
  spansIn,
  takeOutPressed,
  turnsSaidOf,
  twinAskOf,
} from "./hear-wake-words";

// His "That was me" on a "Hey Life" that Life refused for its voice (the owner, 30 Dec 2026): the one tap teaches the voice
// and asks what was refused. The tap stands in for the voice check alone. What was said is read again by the hearing's own
// rules, so someone else's words, deleted words and words already asked stay out, and no "Hey Life" asks nothing. One ask a
// refusal, whatever is tapped or sent again. Nothing else releases a refusal: not a late name, nor any other confirmation.

/** How long the voice server's answer may take to come back through its feed. */
const FEED_WAIT_MS = 12 * SECOND;
const FEED_LOOK_MS = 250;

type WakeTurn = NonNullable<ReturnType<typeof voiceRefusalWakeTurnOf>>;

const isTurn = (t: Turn | undefined, { jobId, turnIndex }: WakeTurn) => {
  const at = t && parseTurnRef(t.ref);
  return at?.jobId === jobId && at.turnIndex === turnIndex;
};

const readWakeTurn = (store: Store, { jobId, turnIndex }: WakeTurn) =>
  readTurnsOfJob(store, jobId).find((t) => t.turnIndex === turnIndex);

/** Asks what refusal `refused` held, his wake turn confirmed as his. Nothing when no request of his is left in it. */
export async function askConfirmedWake(
  store: Store,
  refused: LedgerEntry,
  wakeTurn: WakeTurn,
  now = clock().getTime()
): Promise<LedgerEntry | undefined> {
  const stored = readWakeTurn(store, wakeTurn);
  if (!stored || whose(stored) !== "me") {
    return undefined;
  }
  const saidAt = refused.instruction?.at ?? stored.at;
  const since = Date.parse(saidAt) < Date.parse(stored.at) ? saidAt : stored.at;
  const { conversation } = stored;
  const { from, turns } = await readHeardTurns(store, conversation, since);
  const { others, pressed } = takeOutPressed(store, conversation, turns);
  const { rootWakeStart, trigger } = refused.after;
  const isContinuation = trigger === "continuation";
  const span = isContinuation
    ? continuationSpanAt(
        turns,
        turns.findIndex((t) => t.at >= from)
      )
    : spansIn(turns, from).find((s) =>
        s.turns.some((i) => isTurn(turns[i], wakeTurn))
      );
  if (!span || span.confidence !== "high" || isBareGreeting(span.quote)) {
    return undefined;
  }
  const said = span.turns.flatMap((i) => turns[i] ?? []);
  if (
    said[0]?.who !== "me" ||
    !said.some((t) => isTurn(t, wakeTurn)) ||
    // As his phone's own send: a voice not known as his after the wake stays in by default, never under `everything`.
    (settings().voice?.heyLifeCheck === "everything" &&
      said.some((t) => t.who !== "me")) ||
    said.some(
      (t) =>
        pressed.has(t.ref) || readAskForRef(t.ref)?.after.confidence === "high"
    ) ||
    twinAskOf(store, span, others) === "asked"
  ) {
    return undefined;
  }
  return ask(
    { at: span.at, quote: span.quote, ref: span.ref },
    {
      agent: AGENT_SERVICE_ID,
      confidence: "high",
      conversation,
      ...(span.interjected && { interjected: true }),
      ownerConfirmed: true,
      ...(isContinuation
        ? { ...(rootWakeStart !== undefined && { rootWakeStart }), trigger }
        : markOfTurns(turns, span.turns)),
      turns: span.turns,
      ...turnsSaidOf(turns, span.turns),
    },
    "watch",
    "confirmed as his voice",
    now,
    span.timing,
    confirmedAskIdOf(span.ref)
  );
}

/** Whose the wake turn is once the voice server's answer came back through its feed. */
const readConfirmedWhose = async (store: Store, wakeTurn: WakeTurn) => {
  const until = performance.now() + FEED_WAIT_MS;
  for (;;) {
    const t = readWakeTurn(store, wakeTurn);
    const who = t && whose(t);
    if (who === "me" || who === "other" || performance.now() >= until) {
      return who;
    }
    await Bun.sleep(FEED_LOOK_MS);
  }
};

/** His tap on refused entry `entry`: the voice taught, then its request asked. Safe to repeat. */
export async function confirmRefusedWake(
  { end, entry, start }: ConfirmVoice,
  open: () => Store = readStore
) {
  const read = readAgentServiceStore(
    (db) => askKeyOfEntry(db, entry),
    undefined
  );
  if (read.state !== "ok") {
    throw notDone("Life can't read your conversation right now.");
  }
  const refused =
    read.value === undefined || isGone(`thread:${entry}`, deletionsNow())
      ? undefined
      : readLedgerAskById(read.value);
  if (!refused || !isVoiceRefusalAsk(refused, { includeContinuations: true })) {
    throw notDone("that isn't a request Life refused for its voice.");
  }
  return await withStore(async (store) => {
    requireCaughtUp(store);
    const wakeTurn = voiceRefusalWakeTurnOf(refused, (jobId) =>
      readTurnsOfJob(store, jobId)
    );
    if (!wakeTurn) {
      throw notDone("that recording is no longer there.");
    }
    const answer = await confirmOwnerVoice({ ...wakeTurn, end, start });
    // A repeat of a tap whose reply was lost comes back "answered": only the turn itself says whose it is.
    if (answer.state !== "added" && answer.reason !== "answered") {
      return answer;
    }
    const who = await readConfirmedWhose(store, wakeTurn);
    if (who === "other") {
      return { reason: "answered" as const, state: "refused" as const };
    }
    if (who !== "me") {
      throw notDone("Life is still reading that recording. Try again.");
    }
    await askConfirmedWake(store, refused, wakeTurn);
    return { reason: null, state: "added" as const };
  }, open);
}
