import type { AgentRow, AssignmentRow } from "../../desk-store/desk-read";
import { instructionsFor, modeOf } from "../../memory/instructions";
import { subjectOfMatter } from "../../memory/matters/matter-filter";
import { findMatter } from "../../memory/matters/matter-store";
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
  const m = s.matter_id ? findMatter(s.matter_id) : undefined;
  const of = m ? subjectOfMatter(m) : { matter: s.matter_id ?? undefined };
  const mode = modeOf(instructionsFor(of));
  return briefText("first-turn.v2", [s.opened_by, mode]);
};
