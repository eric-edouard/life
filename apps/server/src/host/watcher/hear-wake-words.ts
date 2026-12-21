import { clock, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { ASK_JOIN_GAP_MS } from "../../core/quiet";
import {
  readEach,
  readRequiredTranscript,
} from "../../memory/units/unit-words";
import {
  isAcceleratedCut,
  isSettledAfter,
  wakeRangeOf,
} from "../../sources/voice-server/voice-server-speech";
import type { Store } from "../../sources/voice-server/voice-store";
import {
  turnRef,
  turnsBetween,
  whose,
  writeMarks,
} from "../../sources/voice-server/voice-turns";
import { ask, readAskForRef } from "../owner-requests/asks";
import { NAMING_MS } from "./hearing-queue";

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
export const wakeOf = (t: Turn): Confidence | undefined => {
  const words = wakeWords(t);
  if (words.some((w) => wakes().isName(w)) && t.who !== "other") {
    return "high";
  }
  return words.length > 0 && t.who === "me" ? "low" : undefined;
};

/** The wake words in a turn: Life's name or a misheard one. */
export const wakeWords = (t: Turn): string[] =>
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
async function readHeardTurns(
  store: Store,
  conversation: string,
  since: string
): Promise<{ firstAtFrom: number; from: string; turns: Turn[] }> {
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
  return { firstAtFrom, from, turns };
}

const markOfTurns = (
  turns: readonly Turn[],
  indices: readonly number[]
): { wakeStart?: string } => {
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

const isWakeCandidateTurn = (t: Turn, next: Turn | undefined): boolean =>
  wakeWords(t).length > 0 ||
  (LEADING_NAME.test(t.text) && t.wake !== undefined && t.wake !== null) ||
  (TRAILING_GREETING.test(t.text) &&
    next !== undefined &&
    LEADING_NAME.test(next.text));

const hasPendingMisheardWake = (turns: readonly Turn[], now: number): boolean =>
  turns.some(
    (t): boolean =>
      t.who === "unknown" &&
      wakeWords(t).some((w) => !wakes().isName(w)) &&
      now - Date.parse(t.seen) < NAMING_MS
  );

export const hear = async (
  store: Store,
  conversation: string,
  since: string,
  now = clock().getTime()
) => {
  const { firstAtFrom, from, turns } = await readHeardTurns(
    store,
    conversation,
    since
  );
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
              ? markOfTurns(turns, span.turns)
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
        ...markOfTurns(turns, a.turns),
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
        .filter((t, i): boolean => isWakeCandidateTurn(t, turns[i + 1]))
        .map((t): string => t.ref),
    ]
  );
  // His misheard wake is an ask only once the voice server names him: a turn with no speaker yet waits too.
  return {
    heard: !hasPendingMisheardWake(turns, now) && retryAt === undefined,
    marked,
    ...(retryAt !== undefined && { retryAt }),
  };
};
