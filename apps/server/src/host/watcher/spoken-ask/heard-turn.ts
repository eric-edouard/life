import { wakes } from "../../../core/wake-words";

// One spoken turn as the hearing reads it, and whether a wake is in it. A press reads the wake too, so words that hold
// one are never asked twice.

/** Boundary jitter tolerance when matching an on-device wake interval to a turn whose "Hey" was clipped by overlapping speech. */
const WAKE_OVERLAP_TOLERANCE_MS = 500;

type Confidence = "high" | "low";

/** One turn as the hearing sees it: whose it is (his, unattributed, someone else's) and its words. */
export interface Turn {
  at: string;
  /** How the voice server attributed its speaker: `owner` (manual answer) never verifies a wake span. */
  basis?: "owner" | "recognized" | null;
  /** When it ended, and when the voice server's feed first brought it (both `at` on a turn stored before 20 Oct). */
  end: string;
  ref: string;
  seen: string;
  text: string;
  /** Matched on-device wake detector interval on this turn's job, when present; `closedAt`, where his request ended for good. */
  wake?: { closedAt?: string; end: string; start: string } | null;
  who: "me" | "unknown" | "other";
}

/** Phrase match only. Speaker authorization covers the entire candidate in hear. */
export const wakeOf = (t: Turn): Confidence | undefined => {
  const words = wakeWords(t);
  if (words.some((w) => wakes().isName(w)) && t.who !== "other") {
    return "high";
  }
  if (words.length > 0 && t.who === "me") {
    // When the dedicated on-device wake detector already marked this exact interval and speaker ID
    // confirmed the owner's voice, a Parakeet near-miss like "Hey live" has two independent signals.
    return overlapsWakeRange(t) ? "high" : "low";
  }
  return undefined;
};

/** Each wake in `text`, and where it is. */
export const wakesIn = (text: string): RegExpExecArray[] => [
  ...text.matchAll(new RegExp(wakes().wake, "gi")),
];

/** The wake words in a turn: Life's name or a misheard one. */
export const wakeWords = (t: Turn): string[] =>
  wakesIn(t.text).flatMap((m) =>
    m[1] !== undefined && m[1] !== "" ? [m[1]] : []
  );

/** True when `t`'s capture span overlaps its job's on-device wake interval (within boundary tolerance). */
export const overlapsWakeRange = (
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
