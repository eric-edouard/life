import type {
  AgentRow,
  AssignmentRow,
} from "../../agent-service-reads/agent-service-read";
import { instructionsFor, modeOf } from "../../memory/ledger/instructions";
import { matterSubjectOf } from "../../memory/matters/matter-filter";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { briefText } from "../../models/prompt-parts";

// What an assignment's first turn does, as its contract tells it (`agent-packet.ts`). No plan card (his yes of 25 Nov
// 2026, question 19): an agent starts work without asking and asks only what is his, each on the exact thing.

/** What an assignment's first turn does: the caretaker's by its role, else who gave it and his mode on its matter. */
export const firstTurnOf = (
  a: Pick<AgentRow, "role">,
  s: Pick<AssignmentRow, "id" | "matter_id" | "opened_by">
) => {
  if (a.role === "caretaker") {
    return briefText("caretaker-first-turn.v1");
  }
  const id = s.matter_id ? readMergedInto()(s.matter_id) : undefined;
  const m = id ? readMatterById(id) : undefined;
  const of = m ? matterSubjectOf(m) : { matter: id };
  const mode = modeOf(instructionsFor(of));
  return briefText("first-turn.v3", [s.opened_by, mode]);
};
