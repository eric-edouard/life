import { HOUR } from "../../core/clock";
import type { AssignmentRow } from "../../desk-store/desk-read";
import {
  type HandOutFacts,
  type HandOutMatter,
  handOutGateOf,
} from "../../memory/matters/matter-list";

// The hand-out: what the desk gives an agent by itself, on every matter of his that needs work (his word of 20 Nov
// 2026, and of 3 Dec 2026: Life starts on his matters without his Start, within the spending stop; the desk on is the
// hand-out on). Code picks the matters from his ranking and the worker that takes each (`agentForMatterOf`); the agent reads
// the matter as data. Pure, as `wake-rule.ts`'s wait contract is: the tick (`hand-out-tick.ts`) reads and assigns.

/** How many matters the hand-out keeps at work at once (`isWorkingOf`): the work in flight, never his cards or his day. */
export const WORKING_AT_ONCE = 3;

/**
 * The matters to start an agent on, at most `room`: the first of `matters` (his ranking) that pass every gate of
 * `handOutGateOf` (`facts`, with `isHeld`, the hold rule `isHeldOf`); none when none qualifies.
 */
export function handOutOf(i: {
  facts: HandOutFacts;
  matters: readonly HandOutMatter[];
  room: number;
}) {
  return i.matters
    .filter((m) => handOutGateOf(m, i.facts) === null)
    .slice(0, Math.max(0, i.room));
}

/** The wait a new assignment opens with (`openAssignment`): due at once, never its agent's own. */
export const FIRST_TURN_WAIT = "first turn";

/** How long a handed-out agent has to ask a card or set a wait, from its first turn's beginning. */
export const DECISION_WITHIN_MS = 2 * HOUR;

/** The outcome of an assignment closed for neither asking nor waiting in time. */
export const NO_DECISION_OUTCOME = `no card and no wait within ${DECISION_WITHIN_MS / HOUR} hours`;

/**
 * Whether an assignment the desk opened is still at work: open, no card asked (`hasAsked`) and no wait of its agent's
 * own, even one run out (one that works, then waits, is done working: a turn that ends with neither leaves the desk's
 * default wait). One he opened never counts.
 */
export const isWorkingOf = (
  a: Pick<
    AssignmentRow,
    "closed_at" | "opened_by" | "wait_is_default" | "wait_reason"
  >,
  hasAsked: boolean
) =>
  a.opened_by === "desk" &&
  a.closed_at === null &&
  !hasAsked &&
  !(a.wait_is_default === 0 && a.wait_reason !== FIRST_TURN_WAIT);

/** Whether an assignment the desk opened is over its time: still at work (`isWorkingOf`), its own first turn began (`first_begun_at`) `DECISION_WITHIN_MS` ago or more. */
export const isDecisionOverdue = (
  a: Parameters<typeof isWorkingOf>[0] & { first_begun_at: string | null },
  hasAsked: boolean,
  now: number
) =>
  isWorkingOf(a, hasAsked) &&
  a.first_begun_at !== null &&
  now - Date.parse(a.first_begun_at) >= DECISION_WITHIN_MS;
