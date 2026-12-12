import {
  COMPACTION,
  MAIN_ASK,
} from "../../agent-service-reads/agent-service-read";
import type { TurnOutcome } from "../../records/registered-agent";

// What each mode of turn does at settle and at recovery, read by its stored cause: a new mode adds one row here and
// its context in `run-agent-turn.ts`, never a branch in the shared core.

const WAKE_RULE: TurnRule = { isLimitedByCaller: false };

const RULES: Record<string, TurnRule> = {
  [COMPACTION]: { isLimitedByCaller: true },
  [MAIN_ASK]: { endsAs: "replied", isLimitedByCaller: true },
};

export interface TurnRule {
  /**
   * Its run ending well is this outcome, whatever the agent tool server wrote, and nothing else ever counts as done: a lost turn of
   * it fails and a restart cuts it (his ask is `replied`). None: the agent tool server's outcome, else a reminder, then the default wait.
   */
  endsAs?: TurnOutcome;
  /** While this process drives it, its caller's own limit ends it: recovery leaves it be (his ask's `MAIN_TURN_LIMIT`, a compaction's). */
  isLimitedByCaller: boolean;
}

/** The rule of a turn caused by `cause` (any clock wake's by default). */
export const turnRuleOf = (cause: string): TurnRule =>
  RULES[cause] ?? WAKE_RULE;

/** The causes whose turns a restart always cuts, as their rule's `endsAs` says. */
export const CUT_ALWAYS_CAUSES: string[] = Object.entries(RULES)
  .filter(([, rule]) => rule.endsAs !== undefined)
  .map(([cause]) => cause);
