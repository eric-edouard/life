import { clock } from "../../../../core/clock";
import { AGENT_SERVICE_ID } from "../../../../core/life-names";
import { ASK_JOIN_GAP_MS } from "../../../../core/quiet";
import { deletionsNow } from "../../../../memory/corrections/corrections";
import type { Deletions } from "../../../../memory/corrections/deletions";
import {
  isCut,
  isGone,
  NO_DELETIONS,
} from "../../../../memory/corrections/deletions";
import {
  readEach,
  readRequiredTranscript,
} from "../../../../memory/units/unit-words";
import type { LedgerEntry } from "../../../../records/ledger-entry";
import {
  markPressHandled,
  previousHandledPressAt,
} from "../../../../voice-server/voice-server-feed";
import {
  latestConversationOfSource,
  readJobsOfSource,
} from "../../../../voice-server/voice-server-speech";
import type { TranscriptTurn } from "../../../../voice-server/voice-server-transcript";
import type { Store } from "../../../../voice-server/voice-store";
import {
  parseTurnRef,
  turnsBetween,
  turnRef,
  twinTurnRefs,
  whose,
  writeMarks,
} from "../../../../voice-server/voice-turns";
import { ownerPressWordsOf } from "../../../../wire/main-session-wire";
import { ask, readAskForRef, readAsksForRefs } from "../../../acts/asks";
import type { Turn } from "../heard-turn";
import { wakeOf, wakeWords } from "../heard-turn";
import type { Pending } from "../hearing-queue";

/** Small grace past `pressedAt` only for the tail/end of a word that started at or before `pressedAt`. */
const PRESS_WORD_GRACE_MS = 500;
/** How far back to scan turns in the conversation holding a press for continuations/corrections. */
const PRESS_CONTEXT_LOOKBACK_MS = 120_000;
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

const latestConversationForPress = (
  store: Store,
  sourceId: string,
  pressedMs: number
): string | undefined => {
  const searchFrom = new Date(
    pressedMs - PRESS_CONTEXT_LOOKBACK_MS
  ).toISOString();
  const searchTo = new Date(pressedMs + PRESS_WORD_GRACE_MS).toISOString();
  return latestConversationOfSource(store, sourceId, searchFrom, searchTo);
};

const readPressSlices = async (
  store: Store,
  conversation: string,
  press: PressEvent
): Promise<(after: number) => BoundedTurn[]> => {
  const pressedMs = Date.parse(press.pressedAt);
  const sourceJobs = readJobsOfSource(store, press.sourceId);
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
        who: t.basis === "owner" ? "unknown" : whose(t),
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

/** Whether an ask took its words: a refused wake asked nothing and covers nothing. */
const hasAsked = (asked: LedgerEntry | undefined): asked is LedgerEntry =>
  asked !== undefined &&
  !(
    asked.after.confidence === "low" && (asked.instruction?.quote ?? "") === ""
  );

/**
 * The newest turn of `span` an ask already took its words from (`index`), and until when. Found by what was registered,
 * never by the words, so a wake in any shape (a split "Hey" and "Life", a marked name) covers its turns, and so does the
 * same speech asked from another source's recording.
 */
const askedIn = (
  store: Store,
  conversation: string,
  span: readonly BoundedTurn[]
) => {
  for (const t of span.toReversed()) {
    const asked = readAskForRef(t.ref);
    const ended = Date.parse(asked?.timing?.ended ?? "");
    if (
      hasAsked(asked) &&
      asked.after.conversation === conversation &&
      Number.isFinite(ended)
    ) {
      return { ended, index: t.index, trigger: asked.after.trigger };
    }
    const turn = parseTurnRef(t.ref);
    const twins = turn
      ? readAsksForRefs(twinTurnRefs(store, turn.jobId, turn.turnIndex))
      : [];
    const until = Math.max(
      ...twins.filter(hasAsked).map((a) => Date.parse(a.timing?.ended ?? a.at))
    );
    // Two sources cut the same words a little apart: a turn mostly before the twin's end was asked whole.
    const covered = span.filter(
      (s) =>
        s.index >= t.index &&
        (Date.parse(s.at) + Date.parse(s.end)) / 2 <= until
    );
    if (covered.length > 0) {
      return {
        ended: Math.max(...covered.map((s) => Date.parse(s.end))),
        index: t.index,
        trigger: undefined,
      };
    }
  }
  return undefined;
};

/** Uninterrupted turns beyond an asked wake's last spoken turn belong to the new press,
 * even when transcription registered the wake in the middle of those words. */
const freshPressSpan = (
  asked: ReturnType<typeof askedIn>,
  span: BoundedTurn[]
): BoundedTurn[] => {
  if (!asked) {
    return span;
  }
  // A press may have ended mid-turn. On retry the rest of that turn
  // has a later feed end, but its start still belongs to the saved ask.
  const uncovered = span.findIndex(
    (t) =>
      t.index > asked.index &&
      (asked.trigger === "press"
        ? Date.parse(t.at) >= asked.ended && t.boundedEndMs > asked.ended
        : Date.parse(t.end) > asked.ended)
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

const submitPress = (
  store: Store,
  press: PressEvent,
  conversation: string,
  span: readonly BoundedTurn[],
  tail: BoundedTurn,
  now: number
): { heard: boolean; marked: boolean } => {
  const first = span[0] ?? tail;
  const pressTurns = span.map(({ who, text }) => ({
    who:
      who === "me"
        ? ("owner" as const)
        : who === "other"
          ? ("other" as const)
          : ("unsure" as const),
    text,
  }));
  const quote = ownerPressWordsOf(pressTurns);
  const askRef = `press:${press.id}`;
  ask(
    { at: press.pressedAt, quote, ref: askRef },
    {
      agent: AGENT_SERVICE_ID,
      confidence: pressTurns.every((t) => t.who === "owner") ? "high" : "low",
      pressTurns,
      pressRefs: span.map((t) => t.ref),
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
  return store.transaction(() => {
    const marked = writeMarks(
      store,
      conversation,
      first.at,
      [span.map((s) => s.ref)],
      [first.ref]
    );
    markPressHandled(store, press.id, new Date(now).toISOString(), press);
    return { heard: true, marked };
  });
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

/** Each accepted press owns its key. Only speech since the previous press can be part of it. */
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
  if (!tail || age > ASK_JOIN_GAP_MS) {
    return recordNoFreshSpeechPress(store, press, now);
  }
  // Older phones can also queue a wake. Let that wake claim its own words first.
  const full = Number.isFinite(prevPressMs)
    ? slices(Number.NEGATIVE_INFINITY)
    : bounded;
  const whole = pressSpanOf(full, endIdx, Number.NEGATIVE_INFINITY);
  const asked = askedIn(store, conversation, whole);
  if (asked && asked.ended >= tail.boundedEndMs) {
    return recordNoFreshSpeechPress(store, press, now);
  }
  const [first] = whole;
  const queued = pending?.get(conversation);
  if (
    first &&
    !asked &&
    !readAskForRef(first.ref) &&
    hasPossibleWake(first) &&
    queued &&
    Date.parse(queued.from) <= Date.parse(first.at)
  ) {
    return { heard: false, marked: false };
  }
  // Only the slice after the previous press can authorize a new instruction. What an ask covered is read on the whole
  // speech: its wake may stand before that press.
  const span = freshPressSpan(asked, pressSpanOf(bounded, endIdx, prevPressMs));
  return submitPress(store, press, conversation, span, tail, now);
};
