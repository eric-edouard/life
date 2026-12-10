import type { z } from "zod";
import { clock } from "../../core/clock";
import type { InstructionRequest, OwnerInstruction } from "./instructions";
import { isLiveOf } from "./instructions";
import { recordInstruction } from "./record-instruction";
import { applyRuleToOpenMatters } from "./rule-matches";

// The one way an instruction of his comes in, whatever the door (the connector's and the main session's
// `record_instruction`, `bun life instructions`): the line kept, then what it does to the open work at once. Its own file:
// `instructions.ts` importing the rule's readers would close an import cycle. What it does to matters is passed in
// (`matterOpsOf`): matters sit above the ledger.

/** What an instruction does to matters: a rule's (`RuleMatterOps`) and a `catch`'s re-read of its scope (`startCatchUp`). */
export type InstructionMatterOps = Parameters<
  typeof applyRuleToOpenMatters
>[1] & {
  startCatchUp: (line: OwnerInstruction) => Promise<void>;
};

/**
 * Keeps his instruction `r` (`recordInstruction`), then, while it holds, applies it: a `suppress` or `out` closes the open
 * matters it covers, a `catch` re-reads its scope's last days in the background (`isCatchUpAwaited`: before it returns,
 * for a command that exits after). No model runs for any other effect; a line already ended (End: `until` now) changes
 * nothing more. Returns the line and the matters it closed.
 */
export async function applyInstruction(
  r: z.input<typeof InstructionRequest>,
  { startCatchUp, ...apply }: InstructionMatterOps,
  isCatchUpAwaited = false
) {
  const line = recordInstruction(r);
  if (!isLiveOf(line, new Set(), clock())) {
    return { closed: [], line };
  }
  const catchUp = startCatchUp(line);
  const closed = await applyRuleToOpenMatters(line, apply);
  if (isCatchUpAwaited) {
    await catchUp;
  }
  return { closed, line };
}
