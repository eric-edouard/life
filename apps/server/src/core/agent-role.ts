import { z } from "zod";

/**
 * A standing agent's role, one active or stopped at most: `main` (the main session: answers his words through Ask Life,
 * Siri's included), `reminders` (reserved: judges his reminders that wait for an event or a good moment, one assignment
 * each, never his to pick, move or stop). Every other agent is a worker, with no role.
 */
export const AgentRole = z.enum(["main", "reminders"]);

export type AgentRole = z.infer<typeof AgentRole>;
