import { MIN } from "./clock";

/** Speech is one conversation until nobody speaks for this long: the voice server's grouping and Life's spoken conversations cut at it. */
export const CONVERSATION_ENDS_AFTER = 5 * MIN;

/**
 * A recording ends on silence when nobody spoke for this long after its audio (the voice server's `endedOnSilence`, the cutter's
 * rule 3): the voice server's cutter closes its block at it, and Life reads a recording past it as complete.
 */
export const RECORDING_ENDS_ON_SILENCE_AFTER = MIN / 2;

/**
 * A pause longer than this between two of his turns (one's end to the next's start) closes a spoken ask
 * (`host/watcher/spoken-ask/wake/hear-wake-words.ts`). His phone reads it from the thread (`read_life_conversation`'s `askJoinGapMs`) to
 * say whether more speech still joins, and the voice server's Pendant page shows a wake and the speech joining it as one
 * passage (`apps/voice-server/src/reads/latest-turns.ts`).
 */
export const ASK_JOIN_GAP_MS = 15_000;

/**
 * Two "Hey Life" starts this close are one wake, for Life and the voice server alike (his phone's own detector has its
 * half: Kit's `SpokenAskState.Wake.isSame`). A sent entry whose speech starts later than this after its wake is a
 * follow-up of it (`thread-entries.ts`).
 */
export const WAKE_TOLERANCE_MS = 1000;

/** How long his phone's mark on a "Hey Life" is: it knows the wake only once the mark ends. */
export const WAKE_MARK_MS = 1500;
