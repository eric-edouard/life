import { z } from "zod";

/**
 * A standing agent's role, one active or stopped at most: `main` (the main session: answers his words through Ask Life,
 * Siri's included). Every other agent is a worker, with no role.
 */
export const AgentRole = z.enum(["main"]);

export type AgentRole = z.infer<typeof AgentRole>;

/**
 * What one agent turn may do (`powerOf`, `agent-service-reads/assignment-power.ts`), read per turn and never stored: `full`, one
 * of his own sessions (work he or someone he knows started); `reads`, Life's reads, a card and its own assignment's
 * lifecycle alone, on every runtime (work an unknown sender started: SECURITY.md, "Agents").
 */
export type AgentPower = "full" | "reads";
