import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { HOUR } from "../../core/clock";
import type {
  AutomaticAssignmentCandidate,
  AutomaticAssignmentFacts,
} from "../../memory/matters/matter-list";
import { automaticAssignmentBlockOf } from "../../memory/matters/matter-list";
import { FIRST_TURN_WAIT } from "../assignments/assignment-writes";

// The hand-out: what the agent service gives an agent by itself, on every matter of his that needs work (his word of 20 Nov
// 2026, and of 3 Dec 2026: Life starts on his matters without his Start, within the spending stop; the agent service on is the
// hand-out on). Code picks the matters from his ranking and the worker that takes each (`agentForMatterOf`); the agent reads
// the matter as data. Pure, as `wake-rule.ts`'s wait contract is: the tick (`assign-next-matters.ts`) reads and assigns.

/** How many matters the hand-out keeps at work at once (`isAutomaticAssignmentWorking`): the work in flight, never his cards or his day. */
export const MAX_CONCURRENT_AUTOMATIC_ASSIGNMENTS = 3;

/**
 * The matters to start an agent on, at most `room`: the first of `matters` (his ranking) that pass every gate of
 * `automaticAssignmentBlockOf` (`facts`, with `isHeld`, the hold rule `isHeldOf`); none when none qualifies.
 */
export function nextMatterAssignmentsOf(i: {
  facts: AutomaticAssignmentFacts;
  matters: readonly AutomaticAssignmentCandidate[];
  room: number;
}) {
  return i.matters
    .filter((m) => automaticAssignmentBlockOf(m, i.facts) === null)
    .slice(0, Math.max(0, i.room));
}

/** How long a handed-out agent has to ask a card or set a wait, from its first turn's beginning. */
export const FIRST_REQUEST_OR_WAIT_DEADLINE_MS = 2 * HOUR;

/** The outcome of an assignment closed for neither asking nor waiting in time. */
export const NO_REQUEST_OR_WAIT_OUTCOME = `no card and no wait within ${FIRST_REQUEST_OR_WAIT_DEADLINE_MS / HOUR} hours`;

/**
 * Whether an assignment the agent service opened is still at work: open, no card asked (`hasAsked`) and no wait of its agent's
 * own, even one run out (one that works, then waits, is done working: a turn that ends with neither leaves the agent service's
 * default wait). One he opened never counts.
 */
export const isAutomaticAssignmentWorking = (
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

/** Whether an assignment the agent service opened is over its time: still at work (`isAutomaticAssignmentWorking`), its own first turn began (`first_begun_at`) `FIRST_REQUEST_OR_WAIT_DEADLINE_MS` ago or more. */
export const isFirstRequestOrWaitOverdue = (
  a: Parameters<typeof isAutomaticAssignmentWorking>[0] & {
    first_begun_at: string | null;
  },
  hasAsked: boolean,
  now: number
) =>
  isAutomaticAssignmentWorking(a, hasAsked) &&
  a.first_begun_at !== null &&
  now - Date.parse(a.first_begun_at) >= FIRST_REQUEST_OR_WAIT_DEADLINE_MS;
