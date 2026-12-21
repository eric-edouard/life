import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { wasAwaitingAnswer } from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { ASK_JOIN_GAP_MS } from "../../core/quiet";
import { deletionsNow } from "../../memory/corrections/corrections";
import type { Deletions } from "../../memory/corrections/deletions";
import {
  isCut,
  isGone,
  NO_DELETIONS,
} from "../../memory/corrections/deletions";
import {
  readEach,
  readRequiredTranscript,
} from "../../memory/units/unit-words";
import {
  markPressHandled,
  previousHandledPressAt,
} from "../../sources/voice-server/voice-server-feed";
import type { TranscriptTurn } from "../../sources/voice-server/voice-server-transcript";
import type { Store } from "../../sources/voice-server/voice-store";
import {
  LIVE,
  turnRef,
  turnsBetween,
  whose,
  writeMarks,
} from "../../sources/voice-server/voice-turns";
import {
  ask,
  readAskForRef,
  readLatestSpokenAsk,
} from "../owner-requests/asks";
import type { Turn } from "./hear-wake-words";
import { wakeOf, wakeWords } from "./hear-wake-words";
import type { Pending } from "./hearing-queue";

/** Small grace past `pressedAt` only for the tail/end of a word that started at or before `pressedAt`. */
const PRESS_WORD_GRACE_MS = 500;
/** How far back to scan turns in the conversation holding a press for continuations/corrections. */
const PRESS_CONTEXT_LOOKBACK_MS = 120_000;
/** Duplicate/bounced press window with zero fresh speech after a handled press on the same source. */
const DUPLICATE_PRESS_WINDOW_MS = 3000;

interface BoundedTurnSlice {
  ambiguous: boolean;
  endMs: number;
  text: string;
  trimmedStart: boolean;
}

interface PressEvent {
  id: string;
  pressedAt: string;
  readyAt?: string | null;
  sourceId: string;
}

interface BoundedTurn extends Turn {
  ambiguous: boolean;
  boundedEndMs: number;
  index: number;
  trimmedStart: boolean;
}

const emptySlice = (endMs: number, isAmbiguous = false): BoundedTurnSlice => ({
  ambiguous: isAmbiguous,
  endMs,
  text: "",
  trimmedStart: false,
});

const sliceTimedWords = (
  text: string,
  baseMs: number,
  words: readonly (readonly [number, number, number])[],
  pressedMs: number,
  afterMs: number
): BoundedTurnSlice => {
  let utf16 = 0;
  let kept = "";
  let lastEndMs = baseMs;
  let hasTrimmedStart = false;
  for (const [startOffset, endOffset, len] of words) {
    const wordStart = baseMs + startOffset;
    const wordEnd = baseMs + endOffset;
    const slice = text.slice(utf16, utf16 + len);
    utf16 += len;
    if (wordStart <= afterMs) {
      hasTrimmedStart = true;
    } else if (
      wordStart <= pressedMs &&
      wordEnd <= pressedMs + PRESS_WORD_GRACE_MS
    ) {
      kept += slice;
      lastEndMs = wordEnd;
    } else if (wordStart > pressedMs) {
      break;
    }
  }
  return {
    ambiguous: false,
    endMs: lastEndMs,
    text: kept.trim(),
    trimmedStart: hasTrimmedStart,
  };
};

/**
 * Slices one transcript turn's text up to `pressedMs` (and strictly after `afterMs` if given) using word-level capture timings.
 * - Never projects `captureTiming.text` on a deleted or partially cut turn (`isGone`/`isCut`, matching `recording-cut.ts`).
 * - Bounds word starts at `pressedMs` (`wordStart <= pressedMs`), keeping a final overlapping syllable finishing within
 *   `PRESS_WORD_GRACE_MS` while strictly excluding any word that begins after `pressedMs` or at/before `afterMs`.
 * - Declines untimed turns that overlap `pressedMs` or `afterMs` (`ambiguous: true`) so adjacent speech never leaks in.
 */
export const boundedTurnText = (
  turn: TranscriptTurn | undefined,
  turnStartMs: number,
  turnEndMs: number,
  pressedMs: number,
  ref = "",
  deletions: Deletions = NO_DELETIONS,
  afterMs = Number.NEGATIVE_INFINITY
): BoundedTurnSlice => {
  if (
    !turn ||
    turn.text.trim() === "" ||
    (ref !== "" && (isGone(ref, deletions) || isCut(ref, deletions)))
  ) {
    return emptySlice(turnStartMs);
  }
  const timing = turn.captureTiming;
  if (timing) {
    if (timing.text.trim() === "") {
      return emptySlice(turnStartMs);
    }
    const baseMs = Date.parse(timing.at);
    if (Number.isFinite(baseMs) && timing.words.length > 0) {
      return sliceTimedWords(
        timing.text,
        baseMs,
        timing.words,
        pressedMs,
        afterMs
      );
    }
  }
  if (turnStartMs > pressedMs || turnEndMs <= afterMs) {
    return emptySlice(turnStartMs);
  }
  if (turnEndMs > pressedMs || (turnStartMs < afterMs && turnEndMs > afterMs)) {
    return emptySlice(turnStartMs, true);
  }
  return {
    ambiguous: false,
    endMs: turnEndMs,
    text: turn.text.trim(),
    trimmedStart: false,
  };
};

export const recordTranscriptUnavailablePress = (
  store: Store,
  press: PressEvent,
  now = clock().getTime()
): void => {
  ask(
    { at: press.pressedAt, quote: "", ref: `press:${press.id}` },
    {
      agent: AGENT_SERVICE_ID,
      confidence: "low",
      transcriptUnavailable: true,
      trigger: "press",
    },
    "watch",
    "pendant press transcript unavailable after retries",
    now
  );
  markPressHandled(store, press.id, new Date(now).toISOString(), press);
};

const recordNoFreshSpeechPress = (
  store: Store,
  press: PressEvent,
  now: number,
  extra: Record<string, unknown> = {},
  reason = "pendant press with no fresh speech"
): { heard: boolean; marked: boolean } => {
  ask(
    { at: press.pressedAt, quote: "", ref: `press:${press.id}` },
    {
      agent: AGENT_SERVICE_ID,
      confidence: "none",
      noFreshSpeech: true,
      trigger: "press",
      ...extra,
    },
    "watch",
    reason,
    now
  );
  markPressHandled(store, press.id, new Date(now).toISOString(), press);
  return { heard: true, marked: false };
};

const findSourceJobsOf = (store: Store, sourceId: string): Set<string> =>
  new Set(
    store.db
      .query<{ id: string }, [string]>(
        "select id from transcription_jobs where source_id = ?"
      )
      .all(sourceId)
      .map((r) => r.id)
  );

const latestConversationForPress = (
  store: Store,
  sourceId: string,
  pressedMs: number
): string | undefined => {
  const searchFrom = new Date(
    pressedMs - PRESS_CONTEXT_LOOKBACK_MS
  ).toISOString();
  const searchTo = new Date(pressedMs + PRESS_WORD_GRACE_MS).toISOString();
  return store.db
    .query<{ conversation: string }, [string, string, string]>(
      `select t.conversation_id as conversation
      from turns t
      join conversations c on c.id = t.conversation_id
      join transcription_jobs j on j.id = t.job_id
      where ${LIVE} and j.source_id = ?3 and t.start_at <= ?2 and coalesce(t.end_at, t.start_at) >= ?1
      order by t.start_at desc, t.job_id desc, t.turn_index desc limit 1`
    )
    .get(searchFrom, searchTo, sourceId)?.conversation;
};

const readPressSlices = async (
  store: Store,
  conversation: string,
  press: PressEvent
): Promise<(after: number) => BoundedTurn[]> => {
  const pressedMs = Date.parse(press.pressedAt);
  const sourceJobs = findSourceJobsOf(store, press.sourceId);
  const all = turnsBetween(store, conversation).filter((t) =>
    sourceJobs.has(t.jobId)
  );
  const cutoffMs = pressedMs + PRESS_WORD_GRACE_MS;
  const windowJobs = all
    .filter(
      (t) =>
        Date.parse(t.at) <= cutoffMs &&
        Date.parse(t.end ?? t.at) >= pressedMs - PRESS_CONTEXT_LOOKBACK_MS
    )
    .map((t) => t.jobId);
  const words = await readEach(windowJobs, (jobId) =>
    readRequiredTranscript(jobId, true)
  );
  // Read deletions AFTER the async transcript fetch so a cut written while the
  // request was in flight can never be bypassed by an earlier deletion snapshot.
  const deletions = deletionsNow();
  return (after: number): BoundedTurn[] =>
    all.map((t, index) => {
      const startMs = Date.parse(t.at);
      const endMs = Date.parse(t.end ?? t.at);
      const ref = turnRef(t.jobId, t.turnIndex, t.at);
      const slice = boundedTurnText(
        words.get(t.jobId)?.[t.turnIndex],
        startMs,
        endMs,
        pressedMs,
        ref,
        deletions,
        after
      );
      return {
        ambiguous: slice.ambiguous,
        at: t.at,
        boundedEndMs: slice.endMs,
        end: t.end ?? t.at,
        index,
        ref,
        seen: t.seen ?? t.at,
        text: slice.text,
        trimmedStart: slice.trimmedStart,
        who: whose(t),
      };
    });
};

const findPressTailIndex = (
  bounded: readonly BoundedTurn[],
  pressedMs: number,
  prevPressMs: number
): number => {
  for (let i = bounded.length - 1; i >= 0; i -= 1) {
    const t = bounded[i];
    if (
      t &&
      Date.parse(t.at) <= pressedMs &&
      t.boundedEndMs > prevPressMs &&
      t.text !== ""
    ) {
      return i;
    }
  }
  return -1;
};

/** A possible wake can be matched while awaiting attribution. Only wakeOf sets confidence. */
const hasPossibleWake = (turn: Turn): boolean =>
  turn.who !== "other" && wakeWords(turn).length > 0;

const pressSpanOf = (
  bounded: readonly BoundedTurn[],
  endIdx: number,
  prevPressMs: number
): BoundedTurn[] => {
  let startIdx = endIdx;
  while (startIdx > 0) {
    const prev = bounded[startIdx - 1];
    const curr = bounded[startIdx];
    if (
      !(prev && curr) ||
      prev.who !== curr.who ||
      prev.text === "" ||
      prev.boundedEndMs <= prevPressMs ||
      curr.trimmedStart ||
      Date.parse(curr.at) - prev.boundedEndMs > ASK_JOIN_GAP_MS
    ) {
      break;
    }
    startIdx -= 1;
  }
  const span = bounded.slice(startIdx, endIdx + 1);
  // Match spansIn first. A mishearing is only a fallback while awaiting a name.
  const wake = span.findLastIndex((t) => wakeOf(t) !== undefined);
  const start = wake === -1 ? span.findLastIndex(hasPossibleWake) : wake;
  return start === -1 ? span : span.slice(start);
};

/** Keep a registered wake's key only when it already covers the press.
 * Uninterrupted turns beyond its last spoken turn belong to the new press,
 * even when transcription registered the wake in the middle of those words. */
const freshPressSpan = (
  conversation: string,
  span: BoundedTurn[]
): BoundedTurn[] => {
  const [first] = span;
  if (!first || first.trimmedStart || !wakeOf(first)) {
    return span;
  }
  const registered = readAskForRef(first.ref);
  const registeredEnded = registered?.timing?.ended ?? "";
  if (
    registered?.after.conversation !== conversation ||
    registeredEnded === ""
  ) {
    return span;
  }
  // A press may have ended mid-turn. On retry the rest of that turn
  // has a later feed end, but its start still belongs to the saved ask.
  const ended = Date.parse(registeredEnded);
  const uncovered = span.findIndex(
    (t) =>
      t !== first &&
      (registered.after.trigger === "press"
        ? Date.parse(t.at) >= ended && t.boundedEndMs > ended
        : Date.parse(t.end) > ended)
  );
  return uncovered === -1 ? span : span.slice(uncovered);
};

const latestSeenOf = (
  span: readonly BoundedTurn[],
  fallback: string
): string => {
  let latest = fallback;
  for (const s of span) {
    if (s.seen > latest) {
      latest = s.seen;
    }
  }
  return latest;
};

/** His press right after someone else's speech: refused, nothing of theirs is asked. */
const submitBystanderPress = (
  store: Store,
  press: PressEvent,
  conversation: string,
  now: number
): { heard: boolean; marked: boolean } => {
  ask(
    { at: press.pressedAt, quote: "", ref: `press:${press.id}` },
    {
      agent: AGENT_SERVICE_ID,
      bystanderSpeech: true,
      confidence: "low",
      conversation,
      trigger: "press",
    },
    "watch",
    "pendant press after another speaker",
    now
  );
  markPressHandled(store, press.id, new Date(now).toISOString(), press);
  return { heard: true, marked: false };
};

const submitOwnerPress = (
  store: Store,
  press: PressEvent,
  conversation: string,
  span: readonly BoundedTurn[],
  tail: BoundedTurn,
  now: number
): { heard: boolean; marked: boolean } => {
  const first = span[0] ?? tail;
  const quote = span.map((s) => s.text).join(" ");
  const askRef = first.trimmedStart ? `press:${press.id}` : first.ref;
  ask(
    { at: first.at, quote, ref: askRef },
    {
      agent: AGENT_SERVICE_ID,
      confidence: "high",
      conversation,
      trigger: "press",
      turns: span.map((s) => s.index),
    },
    "watch",
    "pendant press",
    now,
    {
      arrived: latestSeenOf(span, first.seen),
      ended: new Date(tail.boundedEndMs).toISOString(),
    }
  );
  // The ask is idempotent by ref. Its two local writes must commit together
  // so a restart never sees a handled press whose memory mark is missing.
  return store.db.transaction(() => {
    const marked = writeMarks(
      store,
      conversation,
      first.at,
      [span.map((s) => s.ref)],
      [askRef]
    );
    markPressHandled(store, press.id, new Date(now).toISOString(), press);
    return { heard: true, marked };
  })();
};

/** Look across press boundaries only to find an existing request. A single
 * timed turn can contain several asks, each with its own press identity. */
const matchPress = (
  store: Store,
  press: PressEvent,
  conversation: string,
  context: readonly BoundedTurn[],
  speech: "empty" | "fresh" | "stale",
  pending?: Pending
): "matched" | "pending" | "unmatched" => {
  const start = Number.NEGATIVE_INFINITY;
  const index = findPressTailIndex(context, Date.parse(press.pressedAt), start);
  const last = context[index];
  if (!last || last.who === "other") {
    return "unmatched";
  }
  const span = pressSpanOf(context, index, start);
  const first = span[0] ?? last;
  const cuts = store.db
    .query<{ id: string }, [string, string, string]>(
      `select id from button_presses where source_id = ?1 and handled_at is not null
     and julianday(pressed_at) >= julianday(?2) and julianday(pressed_at) < julianday(?3)`
    )
    .all(press.sourceId, first.at, press.pressedAt);
  const registered = readLatestSpokenAsk(
    [...span.map((turn) => turn.ref), ...cuts.map(({ id }) => `press:${id}`)],
    conversation,
    last,
    speech !== "empty"
  );
  if (!registered) {
    const queued = pending?.get(conversation);
    return speech !== "fresh" &&
      hasPossibleWake(first) &&
      queued &&
      Date.parse(queued.from) <= Date.parse(first.at)
      ? "pending"
      : "unmatched";
  }
  // Fresh speech is already clipped at the previous handled press. Only
  // a wake can cover it independently. A press ask here is our own retry:
  // let the normal idempotent submission finish its local writes.
  if (speech === "fresh") {
    return registered.after.trigger === "press" ? "unmatched" : "matched";
  }
  if (
    Date.parse(press.pressedAt) - Date.parse(registered.at) <=
    ASK_JOIN_GAP_MS
  ) {
    return "matched";
  }
  const read = readAgentServiceStore(
    (db) => wasAwaitingAnswer(db, registered.id, press.pressedAt),
    true,
    true
  );
  return read.state === "ok" && read.value ? "matched" : "unmatched";
};

const previousPressMsOf = (store: Store, press: PressEvent): number => {
  const prevPressAt = previousHandledPressAt(
    store,
    press.sourceId,
    press.pressedAt,
    press.id
  );
  return typeof prevPressAt === "string"
    ? Date.parse(prevPressAt)
    : Number.NEGATIVE_INFINITY;
};

/**
 * Hears one settled short button press: extracts the trailing coherent verified owner request
 * on `press.sourceId` ending at/just before `pressedAt` (including continuations and corrections
 * separated by <= ASK_JOIN_GAP_MS since the prior handled press on that source).
 */
export const hearPress = async (
  store: Store,
  press: PressEvent,
  now = clock().getTime(),
  pending?: Pending
): Promise<{ heard: boolean; marked: boolean }> => {
  const pressedMs = Date.parse(press.pressedAt);
  const { sourceId } = press;
  const conversation = latestConversationForPress(store, sourceId, pressedMs);
  if (typeof conversation !== "string") {
    return recordNoFreshSpeechPress(store, press, now);
  }
  const prevPressMs = previousPressMsOf(store, press);
  const slices = await readPressSlices(store, conversation, press);
  const bounded = slices(prevPressMs);
  // Reject untimed speech straddling the press before picking any earlier actionable turn,
  // so an ambiguous correction/cancellation never submits an earlier instruction.
  if (bounded.some((t) => t.ambiguous)) {
    return recordNoFreshSpeechPress(
      store,
      press,
      now,
      { ambiguousTiming: true, confidence: "low" },
      "pendant press with ambiguous untimed overlap"
    );
  }
  const endIdx = findPressTailIndex(bounded, pressedMs, prevPressMs);
  const tail = bounded[endIdx];
  const age = tail ? pressedMs - tail.boundedEndMs : Number.POSITIVE_INFINITY;
  const status = age <= ASK_JOIN_GAP_MS ? "fresh" : "stale";
  const speech = tail ? status : "empty";
  if (speech !== "fresh" || Number.isFinite(prevPressMs)) {
    const context = Number.isFinite(prevPressMs)
      ? slices(Number.NEGATIVE_INFINITY)
      : bounded;
    const isBounce =
      !tail && pressedMs - prevPressMs <= DUPLICATE_PRESS_WINDOW_MS;
    const match = isBounce
      ? "matched"
      : matchPress(store, press, conversation, context, speech, pending);
    if (match === "matched") {
      markPressHandled(store, press.id, new Date(now).toISOString(), press);
      return { heard: true, marked: false };
    }
    if (match === "pending") {
      return { heard: false, marked: false };
    }
  }
  if (speech !== "fresh" || !tail) {
    return recordNoFreshSpeechPress(store, press, now);
  }
  // Only the slice after the previous press can authorize a new instruction.
  const span = freshPressSpan(
    conversation,
    pressSpanOf(bounded, endIdx, prevPressMs)
  );
  // His press over a voice not named yet is his (the owner's ruling of 19 Dec 2026); only someone else's speech is refused.
  return tail.who === "other"
    ? submitBystanderPress(store, press, conversation, now)
    : submitOwnerPress(store, press, conversation, span, tail, now);
};
