import type { AgentRow, AssignmentRow } from "../../desk-store/desk-read";
import { instructionsFor, modeOf } from "../../memory/instructions";
import {
  readMatterByIdIndexed,
  readMergedInto,
} from "../../memory/matters/matter-index";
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
  const m = id ? readMatterByIdIndexed(id) : undefined;
  const of = m
    ? {
        channels: [
          ...new Set([
            ...(m.sources ?? [m.primary]).flatMap((src) =>
              src.channel ? [src.channel] : []
            ),
            ...(m.watch?.triggers.flatMap((e) =>
              e.from_me && e.chat ? [e.chat] : []
            ) ?? []),
          ]),
        ],
        matter: m.id,
        people: m.people,
        projects: m.projects,
      }
    : { matter: id };
  const mode = modeOf(instructionsFor(of));
  return briefText("first-turn.v2", [s.opened_by, mode]);
};
