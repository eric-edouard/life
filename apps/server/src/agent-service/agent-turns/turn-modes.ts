import {
  HOST_UPDATED_CAUSE,
  MAIN_ASK,
} from "../../agent-service-reads/agent-service-read";
import type { TurnOutcome } from "../../records/registered-agent";

// What each mode of turn does at settle and at recovery, read by its stored cause: a new mode adds one row here and
// its context in `run-agent-turn.ts`, never a branch in the shared core.

const WAKE_RULE: TurnRule = { isEndedByCaller: false };

const RULES: Record<string, TurnRule> = {
  plugin_chat: { endsAs: "replied", isEndedByCaller: true },
  [HOST_UPDATED_CAUSE]: { endsAs: "replied", isEndedByCaller: true },
  [MAIN_ASK]: { endsAs: "replied", isEndedByCaller: true },
};

export interface TurnRule {
  /**
   * Its run ending well is this outcome, whatever the agent tool server wrote, and nothing else ever counts as done: a lost turn of
   * it fails and a restart cuts it (his ask is `replied`). None: the agent tool server's outcome, else a reminder, then the default wait.
   */
  endsAs?: TurnOutcome;
  /** While this process drives it, its caller ends it: recovery leaves it be (his ask's `endOfMainTurn`). */
  isEndedByCaller: boolean;
}

/** The rule of a turn caused by `cause` (any clock wake's by default). */
export const turnRuleOf = (cause: string): TurnRule =>
  RULES[cause] ?? WAKE_RULE;

/** The causes whose turns a restart always cuts, as their rule's `endsAs` says. */
export const CUT_ALWAYS_CAUSES: string[] = Object.entries(RULES)
  .filter(([, rule]) => rule.endsAs !== undefined)
  .map(([cause]) => cause);

const REMINDER =
  "Before you stop, call `set_assignment_wake_conditions` (what you wait for, until when) or `finish_assignment`.";

const SETTLE_REMINDER =
  "Before you stop, call `settle_reminder`: `tell`, `quiet` or `wait`.";

/** State-aware nudge sent when an agent turn ends without waiting or finishing. */
export function nudgeTextOf(
  role: string | null,
  {
    hasMatter,
    hasUnreadQuestion,
    isReads,
  }: { hasMatter: boolean; hasUnreadQuestion: boolean; isReads: boolean }
): string {
  if (role === "reminders") {
    return SETTLE_REMINDER;
  }
  if (role === "peers") {
    return "Call `reply_to_peer` once to answer this peer ask (or pass `askOwner: true` to ask the owner).";
  }
  const stop = hasMatter
    ? isReads
      ? "Before you stop, call `set_assignment_wake_conditions` (what you wait for, until when) or `finish_assignment` — stopping without one closes this assignment."
      : "Before you stop, call `end_matter_steps` (if the goal is met with proof), `set_assignment_wake_conditions` (what you wait for, until when), or `finish_assignment` — stopping without one closes this assignment."
    : REMINDER;
  return hasUnreadQuestion
    ? `The owner asked a question about your work: call \`read_assignment_question\` and \`answer_assignment_question\` first. ${stop}`
    : stop;
}
