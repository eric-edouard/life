import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { briefText } from "../../models/prompt-parts";

// What an assignment's first turn does, as its contract tells it (`agent-packet.ts`). No plan card (his yes of 25 Nov
// 2026, question 19): an agent starts work without asking and asks only what is his, each on the exact thing.

/** What an assignment's first turn does: who gave it; his standing instructions reach it in force (`readInForce`). */
export const firstTurnOf = (s: Pick<AssignmentRow, "opened_by">) =>
  briefText("first-turn.v8", [s.opened_by]);
