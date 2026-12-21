import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { wasAwaitingAnswer } from "../../agent-service-reads/thread-reads";
import { clock, MIN } from "../../core/clock";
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
import {
  isAcceleratedCut,
  isSettledAfter,
  wakeRangeOf,
} from "../../sources/voice-server/voice-server-speech";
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
import { NAMING_MS } from "./hearing-queue";
import type { Pending } from "./hearing-queue";

// Hears "hey Life" in his recorded speech: his turns that follow are a span. Every span is recorded in the store as a
// mark (`writeMarks`): Life keeps what he says to it. Every span is also an ask of the agent service (`ask`), which routes it to
// one agent (`agent-service/main-session/spoken-and-told-ask-intake.ts`). No model call: the two words wake it, and the agent judges the rest.

const SPACES = /\s+/u;
const NON_WORD = /\W+/g;
/** One wake word as the voice server may write it: its words, with any spaces or punctuation between them. */
const phrase = (w: string) =>
  w
    .trim()
    .split(SPACES)
    .map(RegExp.escape)
    .join(String.raw`\W+`);
/**
 * "hey" as the voice server writes it, then the spaces and punctuation after it: "Hej" on 21 Oct (audit 4), "Hay" on 19 Dec
 * (live audit), never the end of a longer word.
 */
const GREETING_WORD = String.raw`\b(?:hey|hej|hei|hé|hay|ey)`;
const GREETING = String.raw`${GREETING_WORD}\W+`;
/** Trailing greeting at the end of a turn (when a wake clip or diarization splits "Hey" and "Life" across turns). */
const TRAILING_GREETING = new RegExp(String.raw`${GREETING_WORD}\W*$`, "i");
/** Life's wake ("hey Life"); "live" is how the voice server wrote it on 21 Oct (audit 4): a mishearing, low confidence. */
const LIFE_WAKE = { misheard: ["live"], wake: ["life"] };
/** Leading Life name at the start of the next turn after a trailing greeting. */
const LEADING_NAME = new RegExp(
  String.raw`^\W*(?:${LIFE_WAKE.wake.map(phrase).join("|")})\b`,
  "i"
);
/** A wake word as heard, compared: lower case, one space between words. */
const asHeard = (w: string) => w.toLowerCase().replace(NON_WORD, " ").trim();
const NAMES = new Set(LIFE_WAKE.wake.map(asHeard));
/** A greeting then Life's name or a mishearing of it, whatever the case. */
const WAKE = new RegExp(
  String.raw`${GREETING}(${[...LIFE_WAKE.wake, ...LIFE_WAKE.misheard].map(phrase).join("|")})\b`,
  "i"
);
/** Life's wake: the pattern, and whether a wake word is its name, not a mishearing (a misheard one wakes only on his own turn, as `low`). */
export const wakes = () => ({
  isName: (word: string) => NAMES.has(asHeard(word)),
  wake: WAKE,
});
/** Boundary jitter tolerance when matching an on-device wake interval to a turn whose "Hey" was clipped by overlapping speech. */
const WAKE_OVERLAP_TOLERANCE_MS = 500;

type Confidence = "high" | "low";

/** Phrase match only. Speaker authorization covers the entire candidate in hear. */
const wakeOf = (t: Turn): Confidence | undefined => {
  const words = wakeWords(t);
  if (words.some((w) => wakes().isName(w)) && t.who !== "other") {
    return "high";
  }
  return words.length > 0 && t.who === "me" ? "low" : undefined;
};

/** The wake words in a turn: Life's name or a misheard one. */
const wakeWords = (t: Turn): string[] =>
  [...t.text.matchAll(new RegExp(wakes().wake, "gi"))].flatMap((m) =>
    m[1] !== undefined && m[1] !== "" ? [m[1]] : []
  );

/** One turn as the hearing sees it: whose it is (his, unattributed, someone else's) and its words. */
export interface Turn {
  at: string;
  /** When it ended, and when the voice server's feed first brought it (both `at` on a turn stored before 20 Oct). */
  end: string;
  ref: string;
  seen: string;
  text: string;
  /** Matched on-device wake detector interval on this turn's job, when present. */
  wake?: { end: string; start: string } | null;
  who: "me" | "unknown" | "other";
}

/** True when a wake clip or diarization split "Hey" (turn `t`) and "Life" (next turn `next`) across adjacent turns. */
const isSplitWake = (t: Turn | undefined, next: Turn | undefined): boolean =>
  t !== undefined &&
  t.who !== "other" &&
  next !== undefined &&
  next.who !== "other" &&
  Date.parse(next.at) - Date.parse(t.end) <= ASK_JOIN_GAP_MS &&
  TRAILING_GREETING.test(t.text) &&
  LEADING_NAME.test(next.text);

/** True when `t`'s capture span overlaps its job's on-device wake interval (within boundary tolerance). */
const overlapsWakeRange = (
  t: Turn | undefined
): t is Turn & { wake: { end: string; start: string } } => {
  if (!t?.wake) {
    return false;
  }
  const turnStart = Date.parse(t.at);
  const turnEnd = Date.parse(t.end);
  const wakeStart = Date.parse(t.wake.start) - WAKE_OVERLAP_TOLERANCE_MS;
  const wakeEnd = Date.parse(t.wake.end) + WAKE_OVERLAP_TOLERANCE_MS;
  return turnStart <= wakeEnd && turnEnd >= wakeStart;
};

/**
 * True when an on-device wake mark overlaps this candidate turn and it begins with "Life"
 * (handles overlapping speech where diarization swallowed "Hey" into another speaker's turn).
 */
const isWakeMarkedLeadingName = (t: Turn): boolean =>
  t.who !== "other" && LEADING_NAME.test(t.text) && overlapsWakeRange(t);

/**
 * The spans in a conversation's turns (all of them, in order, so the indexes are `fetch --from-turn`'s), woken at or
 * after `from`: candidate wake and follow-up turns until another speaker, a 15 s pause or a new wake.
 * Unnamed turns stay in the candidate for verification before dispatch.
 */
export const spansIn = (turns: Turn[], from: string) =>
  turns.flatMap((t, i) => {
    const splitContinuation = isSplitWake(turns[i - 1], t);
    const confidence =
      wakeOf(t) ??
      (isSplitWake(t, turns[i + 1]) ||
      (!splitContinuation && isWakeMarkedLeadingName(t))
        ? "high"
        : undefined);
    if (t.at < from || !confidence) {
      return [];
    }
    const isSplitRoot = wakeOf(t) === undefined && isSplitWake(t, turns[i + 1]);
    const rest = turns.slice(i + 1);
    const cut = rest.findIndex(
      (n, k) =>
        n.who === "other" ||
        wakeOf(n) !== undefined ||
        isSplitWake(n, rest[k + 1]) ||
        (!(isSplitRoot && k === 0) && isWakeMarkedLeadingName(n)) ||
        Date.parse(n.at) - Date.parse((rest[k - 1] ?? t).end) > ASK_JOIN_GAP_MS
    );
    const span = turns.slice(i, cut === -1 ? turns.length : i + 1 + cut);
    return [
      {
        at: t.at,
        confidence,
        quote: span.map((s) => s.text.trim()).join(" "),
        ref: t.ref,
        timing: {
          arrived: span.reduce((a, s) => (s.seen > a ? s.seen : a), t.seen),
          ended: (span.at(-1) ?? t).end,
        },
        turns: span.map((_, k) => i + k),
      },
    ];
  });

/**
 * Where a conversation's speech from `from` on stands for hearing: `complete` once its last turn is someone else's,
 * ends a recording nobody spoke after (`endedOnSilence`), or the voice server has settled the conversation (`closed`), as `isSettledAfter` has it;
 * `accelerated` when the voice server cut a short recording on a wake mark or press without waiting for 30 s of silence;
 * else `open` (the next recording may go on with it).
 */
export const speechIn = (store: Store, conversation: string, from: string) => {
  const last = turnsBetween(store, conversation, from).at(-1);
  if (!last || whose(last) === "other") {
    return "complete";
  }
  if (isSettledAfter(store, { conversation, jobId: last.jobId })) {
    return "complete";
  }
  return isAcceleratedCut(store, last.jobId) ? "accelerated" : "open";
};

/** True when a span holds only the greeting phrase (or a wake-marked name-only "Life.") with no question after it yet. */
const isBareGreeting = (quote: string) =>
  quote
    .replaceAll(new RegExp(wakes().wake, "gi"), "")
    .replace(LEADING_NAME, "")
    .replaceAll(/[\s.,!?;:'"()-]+/g, "").length === 0;

/** Replay can start inside a multi-turn ask. Skip only its already heard owner
 * turns, respecting the same speaker, press and pause boundaries in both directions. */
const continuationStart = (
  turns: readonly Turn[],
  conversation: string,
  firstAtFrom: number
): number | undefined => {
  for (let i = firstAtFrom - 1; i >= 0; i -= 1) {
    const prev = turns[i];
    const next = turns[i + 1];
    if (
      !prev ||
      !next ||
      prev.who !== "me" ||
      Date.parse(next.at) - Date.parse(prev.end) > ASK_JOIN_GAP_MS
    ) {
      return undefined;
    }
    const prior = readAskForRef(prev.ref);
    if (!prior) continue;
    if (
      prior.after.confidence !== "high" ||
      prior.after.trigger === "press" ||
      prior.after.conversation !== conversation
    ) {
      return undefined;
    }
    const priorEnded = prior.timing?.ended ?? "";
    if (priorEnded === "") return firstAtFrom;
    const end = Date.parse(priorEnded);
    for (let j = firstAtFrom; j < turns.length; j += 1) {
      const t = turns[j];
      const before = turns[j - 1];
      if (
        !t ||
        !before ||
        Date.parse(t.at) - Date.parse(before.end) > ASK_JOIN_GAP_MS
      )
        return undefined;
      if (Date.parse(t.end) > end) return j;
      if (t.who !== "me" || readAskForRef(t.ref)) return undefined;
    }
    return undefined;
  }
  return undefined;
};

/**
 * Continuation span for turns starting at `firstAtFrom` when he kept speaking after a fast-cut
 * "hey Life" ask (pause >= 2 s split it into a later job, but gap stays <= ASK_JOIN_GAP_MS).
 * Excludes any turn with wake words (including unattributed misheard wakes like "hey live") so the
 * misheard-wake naming safeguard is never bypassed.
 */
const continuationSpanAt = (turns: readonly Turn[], firstAtFrom: number) => {
  const first = turns[firstAtFrom];
  if (
    !first ||
    first.who === "other" ||
    wakeWords(first).length > 0 ||
    isSplitWake(first, turns[firstAtFrom + 1]) ||
    isWakeMarkedLeadingName(first)
  ) {
    return undefined;
  }
  const rest = turns.slice(firstAtFrom + 1);
  const cut = rest.findIndex(
    (n, k) =>
      n.who === "other" ||
      wakeWords(n).length > 0 ||
      isSplitWake(n, rest[k + 1]) ||
      isWakeMarkedLeadingName(n) ||
      Date.parse(n.at) - Date.parse((rest[k - 1] ?? first).end) >
        ASK_JOIN_GAP_MS
  );
  const span = turns.slice(
    firstAtFrom,
    cut === -1 ? turns.length : firstAtFrom + 1 + cut
  );
  const quote = span
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join(" ");
  if (quote.length === 0) {
    return undefined;
  }
  return {
    at: first.at,
    confidence: "high" as const,
    quote,
    ref: first.ref,
    timing: {
      arrived: span.reduce((a, s) => (s.seen > a ? s.seen : a), first.seen),
      ended: (span.at(-1) ?? first).end,
    },
    turns: span.map((_, k) => firstAtFrom + k),
  };
};

/**
 * When a late speaker update moves `from` back to an already-asked high-confidence wake while new
 * continuation turns arrived in the same span, return the uncovered tail as a continuation span.
 */
const uncoveredTailOf = (
  turns: readonly Turn[],
  span: ReturnType<typeof spansIn>[number]
) => {
  const root = readAskForRef(span.ref);
  if (
    !root ||
    root.after.confidence !== "high" ||
    root.after.trigger === "press" ||
    root.timing?.ended === undefined
  ) {
    return undefined;
  }
  let coveredUntil = Date.parse(root.timing.ended);
  for (const idx of span.turns) {
    const t = turns[idx];
    if (!t) {
      continue;
    }
    const existing = readAskForRef(t.ref);
    if (
      existing?.after.confidence === "low" ||
      existing?.after.trigger === "press"
    ) {
      return undefined;
    }
    if (existing?.timing?.ended !== undefined) {
      coveredUntil = Math.max(coveredUntil, Date.parse(existing.timing.ended));
    }
  }
  const firstUncovered = span.turns.find((idx) => {
    const t = turns[idx];
    return t !== undefined && Date.parse(t.end) > coveredUntil;
  });
  return firstUncovered === undefined
    ? undefined
    : continuationSpanAt(turns, firstUncovered);
};

/**
 * Only verified owner spans become instructions. Keep hearing while naming is pending or waiting after
 * a bare greeting within the continuation window; `marked` when its marks (its spans) changed. The words are fetched from the voice server; a
 * failed fetch throws (the watcher hears the conversation again), never reads as silence.
 */
export const hear = async (
  store: Store,
  conversation: string,
  since: string,
  now = clock().getTime()
) => {
  let from = since;
  const all = turnsBetween(store, conversation);
  // His words as a deletion leaves them: what he deleted is never heard, never asked on.
  const words = await readEach(
    all.filter((t): boolean => t.at >= from).map((t) => t.jobId),
    readRequiredTranscript
  );
  const wakeByJob = new Map<string, { end: string; start: string } | null>();
  const turns = all.map((t): Turn => {
    let wake = wakeByJob.get(t.jobId);
    if (wake === undefined) {
      wake = wakeRangeOf(store, t.jobId);
      wakeByJob.set(t.jobId, wake);
    }
    return {
      at: t.at,
      end: t.end ?? t.at,
      ref: turnRef(t.jobId, t.turnIndex, t.at),
      seen: t.seen ?? t.at,
      text: words.get(t.jobId)?.[t.turnIndex]?.text ?? "",
      wake,
      who: whose(t),
    };
  });
  // A naming update or restart can start on the second half of a split greeting.
  // Recover only its adjacent greeting, never a previous complete request.
  let firstAtFrom = turns.findIndex((t) => t.at >= from);
  const first = turns[firstAtFrom];
  const previous = turns[firstAtFrom - 1];
  if (
    previous &&
    first &&
    first.who !== "other" &&
    previous.who !== "other" &&
    LEADING_NAME.test(first.text) &&
    Date.parse(first.at) - Date.parse(previous.end) <= ASK_JOIN_GAP_MS
  ) {
    const source = all[firstAtFrom - 1];
    if (source && !words.has(source.jobId)) {
      previous.text =
        (await readRequiredTranscript(source.jobId))[source.turnIndex]?.text ??
        "";
    }
    if (
      isSplitWake(previous, first) &&
      !wakeOf(previous) &&
      !isWakeMarkedLeadingName(previous)
    ) {
      firstAtFrom -= 1;
      from = previous.at;
    }
  }
  const candidates = spansIn(turns, from);
  const start = continuationStart(turns, conversation, firstAtFrom);
  const leadingContinuation =
    start === undefined ? undefined : continuationSpanAt(turns, start);
  // Restart replay can begin at a continuation whose original wake predates the replay window.
  const tailRoots = leadingContinuation
    ? [leadingContinuation, ...candidates]
    : candidates;
  const tailContinuations = tailRoots.flatMap((s) => {
    const tail = uncoveredTailOf(turns, s);
    return tail ? [tail] : [];
  });
  let retryAt: number | undefined;
  const accelerated = speechIn(store, conversation, from) === "accelerated";
  const last = turns.at(-1);
  const holdUntil = (deadline: number) => {
    retryAt = Math.min(retryAt ?? deadline, deadline);
  };
  if (
    accelerated &&
    last &&
    last.at >= from &&
    last.who !== "other" &&
    TRAILING_GREETING.test(last.text) &&
    now < Date.parse(last.end) + MIN
  ) {
    holdUntil(Date.parse(last.end) + MIN);
  }

  const markOf = (indices: number[]) => {
    const firstIdx = indices[0] ?? -1;
    const firstTurn = turns[firstIdx];
    const secondTurn = turns[firstIdx + 1];
    // The phone's own wake mark this ask matched: its `start` is the key the phone shows the ask's state by.
    const wakeTurn = overlapsWakeRange(firstTurn)
      ? firstTurn
      : isSplitWake(firstTurn, secondTurn) && overlapsWakeRange(secondTurn)
        ? secondTurn
        : undefined;
    return wakeTurn ? { wakeStart: wakeTurn.wake.start } : {};
  };

  // Check every word before either dispatch path. A refusal consumes the same
  // stable ref so a late naming update cannot run a request after asking for a retry.
  const verified = (span: ReturnType<typeof spansIn>[number]): boolean => {
    const prior = readAskForRef(span.ref);
    if (
      prior?.after.confidence === "low" &&
      (prior.instruction?.quote ?? "") === ""
    )
      return false;
    const unknown = span.turns.flatMap((i) => {
      const t = turns[i];
      return t?.who === "unknown" ? [Date.parse(t.seen)] : [];
    });
    if (unknown.length) {
      if (prior) return false; // Uncovered tails have their own check.
      const deadline = Math.min(...unknown) + NAMING_MS;
      if (now < deadline) {
        holdUntil(deadline);
      } else {
        ask(
          { at: span.at, quote: "", ref: span.ref },
          {
            agent: AGENT_SERVICE_ID,
            confidence: "low",
            conversation,
            turns: span.turns,
            ...(candidates.includes(span)
              ? markOf(span.turns)
              : { trigger: "continuation" }),
          },
          "watch",
          "speaker not identified",
          now,
          span.timing
        );
      }
      return false;
    }
    const until = Date.parse(span.timing.ended) + MIN;
    if (accelerated && isBareGreeting(span.quote) && now < until) {
      holdUntil(until);
      return false;
    }
    return true;
  };
  const continuations = [
    ...(leadingContinuation ? [leadingContinuation] : []),
    ...tailContinuations,
  ].filter(verified);
  const spans = candidates.filter(verified);
  for (const cont of continuations) {
    ask(
      { at: cont.at, quote: cont.quote, ref: cont.ref },
      {
        agent: AGENT_SERVICE_ID,
        confidence: cont.confidence,
        conversation,
        trigger: "continuation",
        turns: cont.turns,
      },
      "watch",
      "continued its wake",
      now,
      cont.timing
    );
  }
  for (const a of spans) {
    ask(
      { at: a.at, quote: a.quote, ref: a.ref },
      {
        agent: AGENT_SERVICE_ID,
        confidence: a.confidence,
        conversation,
        turns: a.turns,
        ...markOf(a.turns),
      },
      "watch",
      "heard its wake",
      now,
      a.timing
    );
  }
  const allSpans = [...continuations, ...spans];
  const continuationCandidateRefs = [
    ...(start !== undefined && turns[start] ? [turns[start].ref] : []),
    ...tailContinuations.map((c) => c.ref),
    ...turns
      .filter(
        (t) =>
          t.at >= from && readAskForRef(t.ref)?.after.trigger === "continuation"
      )
      .map((t) => t.ref),
  ];
  // Each span is a mark: its unit carries it and is always read (units.ts, episodes.ts).
  const marked = writeMarks(
    store,
    conversation,
    from,
    allSpans.map((a) => a.turns.flatMap((i) => turns[i]?.ref ?? [])),
    // Only the marks of turns holding Life's wake (including split "Hey" + "Life" and continuation candidates)
    // are heard again: an older "hey <agent>" mark stays.
    [
      ...continuationCandidateRefs,
      ...turns
        .filter(
          (t, i): boolean =>
            wakeWords(t).length > 0 ||
            (LEADING_NAME.test(t.text) &&
              t.wake !== undefined &&
              t.wake !== null) ||
            (TRAILING_GREETING.test(t.text) &&
              turns[i + 1] !== undefined &&
              LEADING_NAME.test(turns[i + 1]?.text ?? ""))
        )
        .map((t): string => t.ref),
    ]
  );
  // His misheard wake is an ask only once the voice server names him: a turn with no speaker yet waits too.
  const isMisheard = turns.some(
    (t): boolean =>
      t.who === "unknown" &&
      wakeWords(t).some((w) => !wakes().isName(w)) &&
      now - Date.parse(t.seen) < NAMING_MS
  );
  return {
    heard: !isMisheard && retryAt === undefined,
    marked,
    ...(retryAt !== undefined && { retryAt }),
  };
};

/** Small grace past `pressedAt` only for the tail/end of a word that started at or before `pressedAt`. */
const PRESS_WORD_GRACE_MS = 500;
/** How far back to scan turns in the conversation holding a press for continuations/corrections. */
const PRESS_CONTEXT_LOOKBACK_MS = 120_000;
/** Duplicate/bounced press window with zero fresh speech after a handled press on the same source. */
const DUPLICATE_PRESS_WINDOW_MS = 3000;

export interface BoundedTurnSlice {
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
