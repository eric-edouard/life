import { clock, MIN } from "../../../../core/clock";
import { AGENT_SERVICE_ID } from "../../../../core/life-names";
import { TRAILING_GREETING } from "../../../../core/wake-words";
import {
  isAcceleratedCut,
  isSettledAfter,
} from "../../../../voice-server/voice-server-speech";
import type { Store } from "../../../../voice-server/voice-store";
import { parseTurnRef, writeMarks } from "../../../../voice-server/voice-turns";
import { ask, readAskForRef } from "../../../acts/asks";
import type { Turn } from "../heard-turn";
import { LATE_NAMING_MS, NAMING_MS } from "../hearing-queue";
import {
  continuationSpanAt,
  continuationStart,
  hasPendingMisheardWake,
  isBareGreeting,
  isWakeCandidateTurn,
  markOfTurns,
  readHeardTurns,
  spansIn,
  takeOutPressed,
  turnsSaidOf,
  twinAskOf,
  uncoveredTailOf,
} from "./hear-wake-spans";

export {
  continuationSpanAt,
  isBareGreeting,
  markOfTurns,
  readHeardTurns,
  spansIn,
  speechIn,
  takeOutPressed,
  turnsSaidOf,
  twinAskOf,
} from "./hear-wake-spans";

// Hears "hey Life" in his recorded speech: his turns that follow are a span (someone else's words in between are left
// out and end nothing; the ask says only that someone spoke, `interjected`). Every span is recorded in the store as a
// mark (`writeMarks`): Life keeps what he says to it. Every span is also an ask of the agent service (`ask`), which routes it to
// one agent (`agent-service/main-session/spoken-and-told-ask-intake.ts`). No model call: the two words wake it, and the agent judges the rest.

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
