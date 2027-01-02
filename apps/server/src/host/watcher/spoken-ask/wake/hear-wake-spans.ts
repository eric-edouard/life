import { z } from "zod";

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
} from "../../../../voice-server/voice-turns";
import { PressTurns } from "../../../../wire/main-session-wire";
import { readAskForRef, readAsksForRefs } from "../../../acts/asks";
import type { Turn } from "../heard-turn";
import { overlapsWakeRange, wakeOf, wakesIn, wakeWords } from "../heard-turn";
import { NAMING_MS } from "../hearing-queue";

/** True when a wake clip or diarization split "Hey" (turn `t`) and "Life" (next turn `next`) across adjacent turns. */
export const isSplitWake = (
  t: Turn | undefined,
  next: Turn | undefined
): boolean =>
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
export const isWakeMarkedLeadingName = (t: Turn): boolean =>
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
 * wake, one past where his request closed (`isPastClose`) or a pause over `ASK_JOIN_GAP_MS`.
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
 * after `from`.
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
 * Where a conversation's speech from `from` on stands for hearing.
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

/** Replay can start inside a multi-turn ask. Skip only its already heard owner turns, respecting speaker, press and pause boundaries. */
export const continuationStart = (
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
 * "hey Life" ask, or after someone else spoke in between.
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
export const uncoveredTailOf = (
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

export const isWakeCandidateTurn = (t: Turn, next: Turn | undefined): boolean =>
  wakeWords(t).length > 0 ||
  ((LEADING_NAME.test(t.text) ||
    LEADING_WAKE_MARKED_PHONETIC_NAME.test(t.text)) &&
    t.wake !== undefined &&
    t.wake !== null) ||
  (TRAILING_GREETING.test(t.text) &&
    next !== undefined &&
    LEADING_NAME.test(next.text));

export const hasPendingMisheardWake = (
  turns: readonly Turn[],
  now: number
): boolean =>
  turns.some(
    (t): boolean =>
      t.who === "unknown" &&
      wakeWords(t).some((w) => !wakes().isName(w)) &&
      now - Date.parse(t.seen) < NAMING_MS
  );

/**
 * What another source's hearing made of the same words: the Pendant and the computer can both record a call, and he
 * asked once.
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
 * The turns a press already asked, under its own id.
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
 * Each turn's start and words, when a span holds more than one.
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
