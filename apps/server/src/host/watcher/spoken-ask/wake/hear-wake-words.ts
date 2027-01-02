import { z } from "zod";

import { clock, MIN } from "../../../../core/clock";
import { AGENT_SERVICE_ID } from "../../../../core/life-names";
import { ASK_JOIN_GAP_MS } from "../../../../core/quiet";
import {
  LEADING_NAME,
  LEADING_WAKE_MARKED_PHONETIC_NAME,
  TRAILING_GREETING,
  wakes,
} from "../../../../core/wake-words";
import {
  readEach,
  readRequiredTranscript,
} from "../../../../memory/units/unit-words";
import { pressRefsBetween } from "../../../../voice-server/voice-server-feed";
import {
  isAcceleratedCut,
  isSettledAfter,
  wakeRangeOf,
} from "../../../../voice-server/voice-server-speech";
import type { Store } from "../../../../voice-server/voice-store";
import {
  parseTurnRef,
  turnRef,
  turnsBetween,
  twinTurnRefs,
  whose,
  writeMarks,
} from "../../../../voice-server/voice-turns";
import { PressTurns } from "../../../../wire/main-session-wire";
import { ask, readAskForRef, readAsksForRefs } from "../../../acts/asks";
import type { Turn } from "../heard-turn";
import { overlapsWakeRange, wakeOf, wakesIn, wakeWords } from "../heard-turn";
import { LATE_NAMING_MS, NAMING_MS } from "../hearing-queue";

// Hears "hey Life" in his recorded speech: his turns that follow are a span (someone else's words in between are left
// out and end nothing; the ask says only that someone spoke, `interjected`). Every span is recorded in the store as a
// mark (`writeMarks`): Life keeps what he says to it. Every span is also an ask of the agent service (`ask`), which routes it to
// one agent (`agent-service/main-session/spoken-and-told-ask-intake.ts`). No model call: the two words wake it, and the agent judges the rest.

/** True when a wake clip or diarization split "Hey" (turn `t`) and "Life" (next turn `next`) across adjacent turns. */
const isSplitWake = (t: Turn | undefined, next: Turn | undefined): boolean =>
  t !== undefined &&
  t.who !== "other" &&
  next !== undefined &&
  next.who !== "other" &&
  Date.parse(next.at) - Date.parse(t.end) <= ASK_JOIN_GAP_MS &&
  TRAILING_GREETING.test(t.text) &&
  LEADING_NAME.test(next.text);

/**
 * True when an on-device wake mark overlaps this candidate turn and it begins with "Life"
 * (handles overlapping speech where diarization swallowed "Hey" into another speaker's turn).
 */
const isWakeMarkedLeadingName = (t: Turn): boolean =>
  t.who !== "other" && LEADING_NAME.test(t.text) && overlapsWakeRange(t);

/**
 * True when an on-device wake mark overlaps this candidate turn and it opens with a phonetic near-miss of "Hey"
 * before exact "Life" (e.g. "day life ...", "okay life ..."). Wake-root only, never a continuation cut boundary.
 */
const isWakeMarkedPhoneticGreeting = (t: Turn): boolean =>
  t.who !== "other" &&
  LEADING_WAKE_MARKED_PHONETIC_NAME.test(t.text) &&
  overlapsWakeRange(t);

/**
 * Another speaker's turn that may address Life: "hey Life", their words opening on the name (marked or not), or a
 * greeting whose name opens their next turn (a split wake). It ends his ask, so his words after it never join it.
 */
const isOthersWake = (t: Turn, next: Turn | undefined): boolean =>
  t.who === "other" &&
  (wakeWords(t).length > 0 ||
    LEADING_NAME.test(t.text) ||
    (next?.who === "other" &&
      Date.parse(next.at) - Date.parse(t.end) <= ASK_JOIN_GAP_MS &&
      TRAILING_GREETING.test(t.text) &&
      LEADING_NAME.test(next.text)));

/**
 * Whether a request of his closed after `from` started and before `t` did: `t` is no more of it, whoever speaks. A turn
 * that runs on past the end counts whole: nothing says which of its words came before.
 */
const isPastClose = (
  turns: readonly Turn[],
  from: Turn | undefined,
  t: Turn | undefined
): boolean =>
  from !== undefined &&
  t !== undefined &&
  turns.some(({ wake }) => {
    const closedAt = Date.parse(wake?.closedAt ?? "");
    return Date.parse(from.at) <= closedAt && closedAt < Date.parse(t.at);
  });

/**
 * The span of an ask opened at turn `i`: his and unattributed turns after it, until one that `isCut`, another speaker's
 * wake, one past where his request closed (`isPastClose`) or a pause over `ASK_JOIN_GAP_MS`. Someone else's turn in between is left out and ends nothing (`interjected`
 * once one came before a turn it took), but it freezes the pause's measure on his last turn before it (`anchor`): his
 * words after it join only within `ASK_JOIN_GAP_MS` of that turn, so a back-and-forth never keeps his ask open.
 * A continuation passes the `anchor` its ask already froze.
 */
const spanFrom = (
  turns: readonly Turn[],
  i: number,
  isCut: (n: Turn, k: number) => boolean,
  frozen?: number
) => {
  const first = turns[i];
  if (!first) {
    return undefined;
  }
  const taken = [i];
  let anchor = frozen;
  let measured = frozen ?? i;
  let interjected = frozen !== undefined;
  for (let k = i + 1; k < turns.length; k += 1) {
    const n = turns[k];
    const last = turns[measured];
    if (
      !n ||
      !last ||
      Date.parse(n.at) - Date.parse(last.end) > ASK_JOIN_GAP_MS ||
      isPastClose(turns, first, n) ||
      isOthersWake(n, turns[k + 1])
    ) {
      break;
    }
    if (n.who === "other") {
      anchor ??= measured;
      continue;
    }
    if (isCut(n, k)) {
      break;
    }
    taken.push(k);
    if (anchor === undefined) {
      measured = k;
    } else {
      interjected = true;
    }
  }
  const span = taken.flatMap((k) => turns[k] ?? []);
  return {
    ...(anchor !== undefined && { anchor }),
    at: first.at,
    ...(interjected && { interjected: true as const }),
    quote: span
      .map((s) => s.text.trim())
      .filter(Boolean)
      .join(" "),
    ref: first.ref,
    timing: {
      arrived: span.reduce((a, s) => (s.seen > a ? s.seen : a), first.seen),
      ended: (span.at(-1) ?? first).end,
    },
    turns: taken,
  };
};

/**
 * The spans in a conversation's turns (all of them, in order, so the indexes are `fetch --from-turn`'s), woken at or
 * after `from`: candidate wake and follow-up turns until another speaker's wake, a 15 s pause since his last turn or a
 * new wake; another speaker's words in between are left out (`spanFrom`).
 * Unnamed turns stay in the candidate for verification before dispatch.
 */
export const spansIn = (turns: Turn[], from: string) =>
  turns.flatMap((t, i) => {
    const splitContinuation = isSplitWake(turns[i - 1], t);
    const confidence =
      wakeOf(t) ??
      (isSplitWake(t, turns[i + 1]) ||
      (!splitContinuation &&
        (isWakeMarkedLeadingName(t) || isWakeMarkedPhoneticGreeting(t)))
        ? "high"
        : undefined);
    if (t.at < from || !confidence) {
      return [];
    }
    const isSplitRoot = wakeOf(t) === undefined && isSplitWake(t, turns[i + 1]);
    const span = spanFrom(
      turns,
      i,
      (n, k) =>
        wakeOf(n) !== undefined ||
        isSplitWake(n, turns[k + 1]) ||
        (!(isSplitRoot && k === i + 1) && isWakeMarkedLeadingName(n))
    );
    return span ? [{ ...span, confidence }] : [];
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
    return wakeRangeOf(store, last.jobId) !== null ? "accelerated" : "complete";
  }
  return isAcceleratedCut(store, last.jobId) ? "accelerated" : "open";
};

/** True when a span holds only the greeting phrase (or a wake-marked onset "Life." / phonetic "day life.") with no question after it yet. */
export const isBareGreeting = (quote: string) =>
  quote
    .replaceAll(new RegExp(wakes().wake, "gi"), "")
    .replace(LEADING_WAKE_MARKED_PHONETIC_NAME, "")
    .replace(LEADING_NAME, "")
    .replaceAll(/[\s.,!?;:'"()-]+/g, "").length === 0;

/** Replay can start inside a multi-turn ask. Skip only its already heard owner turns, respecting the same speaker,
 * press and pause boundaries in both directions. Another speaker's turn without a wake ends nothing, but his words after
 * it must start within `ASK_JOIN_GAP_MS` of his last turn before it (`anchor`, as `spanFrom` freezes it): the walk
 * goes on past continuation asks to their wake, so the earliest interjection bounds every later continuation. */
const continuationStart = (
  turns: readonly Turn[],
  conversation: string,
  firstAtFrom: number
): { anchor?: number; rootWakeStart?: string; start: number } | undefined => {
  const from = turns[firstAtFrom];
  let next = from;
  let crossed = false;
  let anchor: number | undefined;
  let latest: number | undefined;
  let covered: { ended: string } | undefined;
  let rootWakeStart: string | undefined;
  for (let i = firstAtFrom - 1; i >= 0; i -= 1) {
    const prev = turns[i];
    if (
      !prev ||
      !next ||
      !from ||
      isPastClose(turns, prev, from) ||
      isOthersWake(prev, turns[i + 1])
    ) {
      if (covered) break;
      return undefined;
    }
    if (prev.who === "other") {
      crossed = true;
      continue;
    }
    if (
      prev.who !== "me" ||
      Date.parse(next.at) - Date.parse(prev.end) > ASK_JOIN_GAP_MS
    ) {
      if (covered) break;
      return undefined;
    }
    if (crossed) {
      // His words after someone else's turn join only within the gap of his last turn before it.
      if (Date.parse(from.at) - Date.parse(prev.end) > ASK_JOIN_GAP_MS) {
        return undefined;
      }
      anchor = i;
      crossed = false;
    }
    latest ??= i;
    next = prev;
    const prior = readAskForRef(prev.ref);
    if (!prior) continue;
    if (
      prior.after.confidence !== "high" ||
      prior.after.trigger === "press" ||
      prior.after.conversation !== conversation
    ) {
      if (covered) break;
      return undefined;
    }
    if (typeof prior.after.wakeStart === "string") {
      rootWakeStart = prior.after.wakeStart;
    } else if (
      rootWakeStart === undefined &&
      typeof prior.after.rootWakeStart === "string"
    ) {
      rootWakeStart = prior.after.rootWakeStart;
    }
    covered ??= { ended: prior.timing?.ended ?? "" };
    if (prior.after.trigger !== "continuation") break;
  }
  if (!covered || latest === undefined) {
    return undefined;
  }
  const withRoot = rootWakeStart === undefined ? {} : { rootWakeStart };
  if (covered.ended === "") {
    return {
      ...(anchor !== undefined && { anchor }),
      ...withRoot,
      start: firstAtFrom,
    };
  }
  const end = Date.parse(covered.ended);
  let before = latest;
  for (let j = firstAtFrom; j < turns.length; j += 1) {
    const t = turns[j];
    const measured = turns[anchor ?? before];
    if (
      !t ||
      !measured ||
      Date.parse(t.at) - Date.parse(measured.end) > ASK_JOIN_GAP_MS ||
      isPastClose(turns, turns[latest], t) ||
      isOthersWake(t, turns[j + 1])
    )
      return undefined;
    if (t.who === "other") {
      anchor ??= before;
      continue;
    }
    if (Date.parse(t.end) > end) {
      return { ...(anchor !== undefined && { anchor }), ...withRoot, start: j };
    }
    if (t.who !== "me" || readAskForRef(t.ref)) return undefined;
    before = j;
  }
  return undefined;
};

/**
 * Continuation span for turns starting at `firstAtFrom` when he kept speaking after a fast-cut
 * "hey Life" ask (pause >= 2 s split it into a later job, but gap stays <= ASK_JOIN_GAP_MS), or after someone
 * else spoke in between (`interjected`, their words left out).
 * Excludes any turn with wake words (including unattributed misheard wakes like "hey live") so the
 * misheard-wake naming safeguard is never bypassed.
 */
export const continuationSpanAt = (
  turns: readonly Turn[],
  firstAtFrom: number,
  anchor?: number,
  rootWakeStart?: string
) => {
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
  const span = spanFrom(
    turns,
    firstAtFrom,
    (n, k) =>
      wakeWords(n).length > 0 ||
      isSplitWake(n, turns[k + 1]) ||
      isWakeMarkedLeadingName(n),
    anchor
  );
  return span && span.quote.length > 0
    ? {
        ...span,
        confidence: "high" as const,
        ...(rootWakeStart !== undefined && { rootWakeStart }),
      }
    : undefined;
};

/**
 * When a late speaker update moves `from` back to an already-asked high-confidence wake while new
 * continuation turns arrived in the same span, return the uncovered tail as a continuation span.
 */
const uncoveredTailOf = (
  turns: readonly Turn[],
  span: ReturnType<typeof spansIn>[number] & { rootWakeStart?: string }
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
  const rootWakeStart =
    typeof root.after.wakeStart === "string"
      ? root.after.wakeStart
      : typeof root.after.rootWakeStart === "string"
        ? root.after.rootWakeStart
        : span.rootWakeStart;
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
    : continuationSpanAt(
        turns,
        firstUncovered,
        span.anchor !== undefined && span.anchor < firstUncovered
          ? span.anchor
          : undefined,
        rootWakeStart
      );
};

/**
 * Only verified owner spans become instructions. Keep hearing while naming is pending or waiting after
 * a bare greeting within the continuation window; `marked` when its marks (its spans) changed. The words are fetched from the voice server; a
 * failed fetch throws (the watcher hears the conversation again), never reads as silence.
 */
export async function readHeardTurns(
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
  const wakeByJob = new Map<string, NonNullable<Turn["wake"]> | null>();
  const turns = all.map((t): Turn => {
    let wake = wakeByJob.get(t.jobId);
    if (wake === undefined) {
      wake = wakeRangeOf(store, t.jobId);
      wakeByJob.set(t.jobId, wake);
    }
    return {
      at: t.at,
      basis: t.basis,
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

export const markOfTurns = (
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
  ((LEADING_NAME.test(t.text) ||
    LEADING_WAKE_MARKED_PHONETIC_NAME.test(t.text)) &&
    t.wake !== undefined &&
    t.wake !== null) ||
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

/**
 * What another source's hearing made of the same words: the Pendant and the computer can both record a call, and he
 * asked once. `asked` when it asked them, `refused` when it told him it could not tell the voice, else undefined.
 */
export const twinAskOf = (
  store: Store,
  { at, ref }: { at: string; ref: string },
  pressed: ReadonlyMap<string, number>
): "asked" | "refused" | undefined => {
  const turn = parseTurnRef(ref);
  if (!turn) {
    return undefined;
  }
  const twins = twinTurnRefs(store, turn.jobId, turn.turnIndex);
  // A twin may be up to 2 s away: words begun after the press's own ended are new.
  if (twins.some((twin) => Date.parse(at) < (pressed.get(twin) ?? 0))) {
    return "asked";
  }
  const asks = readAsksForRefs(twins);
  if (
    asks.some(
      (a) => a.after.confidence !== "low" && (a.instruction?.quote ?? "") !== ""
    )
  ) {
    return "asked";
  }
  return asks.length > 0 ? "refused" : undefined;
};

/** The turns a press took, and the words of each, side by side. */
const PressCover = z.object({
  pressRefs: z.array(z.string()),
  pressTurns: PressTurns,
});

/**
 * The turns a press already asked, under its own id: a lookup by a wake's first turn alone would ask them again
 * (`pressed`; `others`: another conversation's, whose turns may be these words heard twice, and when its words ended). A press takes a turn only
 * up to its instant, so a wake said later in that turn is still his to ask: the turn then keeps only the words from
 * that wake on. Counted by wakes, since a deletion or a new transcript can change the words around them.
 */
export const takeOutPressed = (
  store: Store,
  conversation: string,
  turns: Turn[]
): { others: Map<string, number>; pressed: Set<string> } => {
  const others = new Map<string, number>();
  const pressed = new Set<string>();
  const [first] = turns;
  const last = turns.at(-1);
  if (!first || !last) {
    return { others, pressed };
  }
  const refs = pressRefsBetween(
    store,
    first.at,
    new Date(Date.parse(last.end) + ASK_JOIN_GAP_MS).toISOString()
  );
  const taken = new Map<string, string[]>();
  for (const { after, at, timing } of refs.length > 0
    ? readAsksForRefs(refs)
    : []) {
    const cover = PressCover.safeParse(after).data;
    for (const [i, ref] of (cover?.pressRefs ?? []).entries()) {
      if (after.conversation === conversation) {
        const text = cover?.pressTurns[i]?.text ?? "";
        taken.set(ref, [...(taken.get(ref) ?? []), text]);
      } else {
        others.set(ref, Date.parse(timing?.ended ?? at));
      }
    }
  }
  for (const [i, t] of turns.entries()) {
    const said = taken.get(t.ref);
    if (!said) {
      continue;
    }
    const count = said.reduce((n, text) => n + wakesIn(text).length, 0);
    const later =
      wakesIn(t.text)[count] ??
      (isSplitWake(t, turns[i + 1]) &&
      !said.some((text) => TRAILING_GREETING.test(text))
        ? TRAILING_GREETING.exec(t.text)
        : undefined);
    if (later) {
      t.text = t.text.slice(later.index);
    } else {
      pressed.add(t.ref);
    }
  }
  return { others, pressed };
};

/**
 * Each turn's start and words, when a span holds more than one: his tap or speech-end send may have taken only
 * the first of them (the intake asks the turns said after it, `laterWordsOf`).
 */
export const turnsSaidOf = (
  turns: readonly Turn[],
  indexes: readonly number[]
) =>
  indexes.length < 2
    ? {}
    : {
        turnsSaid: indexes.flatMap((i) => {
          const t = turns[i];
          return t ? [{ at: t.at, quote: t.text.trim() }] : [];
        }),
      };

export const hear = async (
  store: Store,
  conversation: string,
  since: string,
  now = clock().getTime(),
  queuedAt?: number
) => {
  const { firstAtFrom, from, turns } = await readHeardTurns(
    store,
    conversation,
    since
  );
  const { others, pressed } = takeOutPressed(store, conversation, turns);
  const candidates = spansIn(turns, from);
  const start = continuationStart(turns, conversation, firstAtFrom);
  const leadingContinuation =
    start === undefined
      ? undefined
      : continuationSpanAt(
          turns,
          start.start,
          start.anchor,
          start.rootWakeStart
        );
  // Restart replay can begin at a continuation whose original wake predates the replay window.
  const tailRoots = leadingContinuation
    ? [leadingContinuation, ...candidates]
    : candidates;
  const tailContinuations = tailRoots.flatMap((s) => {
    const tail = uncoveredTailOf(turns, s);
    return tail ? [tail] : [];
  });
  let retryAt: number | undefined;
  const last = turns.at(-1);
  const lastJobId = last ? parseTurnRef(last.ref)?.jobId : undefined;
  const accelerated =
    last !== undefined &&
    last.who !== "other" &&
    lastJobId !== undefined &&
    !isSettledAfter(store, { conversation, jobId: lastJobId }) &&
    isAcceleratedCut(store, lastJobId);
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

  const hasSilentMarkedWakeEnd = (spanTurns: readonly Turn[]): boolean => {
    const seen = new Set<string>();
    for (const t of spanTurns) {
      const jobId = parseTurnRef(t.ref)?.jobId;
      if (jobId === undefined || jobId === "" || seen.has(jobId)) {
        continue;
      }
      seen.add(jobId);
      if (readAskForRef(`wake:${jobId}`)?.after.markedWakeEnd !== undefined) {
        return true;
      }
    }
    return false;
  };

  // Asked already from the other recording of the same words: marked here too, never asked again.
  const askedElsewhere: ReturnType<typeof spansIn> = [];
  // Check every word before either dispatch path. A refusal or silent marked-wake end is final, and a
  // turn attributed to the owner by an owner answer (`basis === "owner"`) never verifies a wake span:
  // held spans stay held until NAMING_MS and then refuse.
  const verified = (
    span: ReturnType<typeof spansIn>[number] & { rootWakeStart?: string }
  ): boolean => {
    if (pressed.has(span.ref)) return false;
    const prior = readAskForRef(span.ref);
    if (
      prior?.after.confidence === "low" &&
      (prior.instruction?.quote ?? "") === ""
    )
      return false;
    const twin = prior ? undefined : twinAskOf(store, span, others);
    if (twin === "asked" || (twin && span.confidence === "low")) {
      askedElsewhere.push(span);
      return false;
    }
    const spanTurns = span.turns.flatMap((i) => turns[i] ?? []);
    // Life got these words long before this hearing, so only whose they are changed: teaching his voice credits old
    // speech to him, and none of it is a new ask. Words that just arrived are asked however old.
    if (
      queuedAt !== undefined &&
      Math.max(...spanTurns.map((t) => Date.parse(t.seen))) <
        queuedAt - LATE_NAMING_MS
    ) {
      return false;
    }
    if (hasSilentMarkedWakeEnd(spanTurns)) {
      return false;
    }
    const isUnverified = (t: Turn): boolean =>
      t.who === "unknown" || (t.who === "me" && t.basis === "owner");
    const unverified = spanTurns.flatMap((t) =>
      isUnverified(t) ? [Date.parse(t.seen)] : []
    );
    if (unverified.length) {
      if (prior) return false; // Uncovered tails have their own check.
      const deadline = Math.min(...unverified) + NAMING_MS;
      if (now < deadline) {
        holdUntil(deadline);
      } else if (twin === undefined) {
        const wakeTurn = spanTurns.find(isUnverified) ?? spanTurns[0];
        ask(
          { at: span.at, quote: "", ref: span.ref },
          {
            agent: AGENT_SERVICE_ID,
            confidence: "low",
            conversation,
            turnRefs: spanTurns.map((t) => t.ref),
            turns: span.turns,
            ...(wakeTurn ? { wakeTurnRef: wakeTurn.ref } : {}),
            ...(candidates.includes(span)
              ? markOfTurns(turns, span.turns)
              : {
                  ...(span.rootWakeStart !== undefined && {
                    rootWakeStart: span.rootWakeStart,
                  }),
                  trigger: "continuation",
                }),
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
        ...(cont.interjected && { interjected: true }),
        ...(cont.rootWakeStart !== undefined && {
          rootWakeStart: cont.rootWakeStart,
        }),
        trigger: "continuation",
        turns: cont.turns,
        ...turnsSaidOf(turns, cont.turns),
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
        ...(a.interjected && { interjected: true }),
        turns: a.turns,
        ...turnsSaidOf(turns, a.turns),
        ...markOfTurns(turns, a.turns),
      },
      "watch",
      "heard its wake",
      now,
      a.timing
    );
  }
  const allSpans = [...continuations, ...spans, ...askedElsewhere];
  const continuationCandidateRefs = [
    ...turns
      .slice(start?.start ?? 0, (start?.start ?? -1) + 1)
      .map((t) => t.ref),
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
      ...continuationCandidateRefs.filter((ref) => !pressed.has(ref)),
      ...turns
        .filter(
          (t, i): boolean =>
            !pressed.has(t.ref) && isWakeCandidateTurn(t, turns[i + 1])
        )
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
