import { z } from "zod";

/**
 * A standing agent's role, one active or stopped at most: `main` (the main session: answers his words through Ask Life,
 * Siri's included), `reminders` (reserved: judges his reminders that wait for an event or a good moment, one assignment
 * each, never his to pick, move or stop). Every other agent is a worker, with no role.
 */
export const AgentRole = z.enum(["main", "peers", "reminders"]);

export type AgentRole = z.infer<typeof AgentRole>;

/** User-facing names of standing roles whose brief is Life's own system prompt. */
export const AGENT_ROLE_NAMES: Record<AgentRole, string> = {
  main: "Ask Life",
  peers: "Peer Link",
  reminders: "Reminders",
};

/**
 * What one agent turn may do (`powerOf`, `agent-service-reads/assignment-power.ts`), read per turn and never stored: `full`, one
 * of his own sessions (work he or someone he knows started); `reads`, Life's reads, a card and its own assignment's
 * lifecycle alone, on every runtime (work an unknown sender started: SECURITY.md, "Agents").
 */
export type AgentPower = "full" | "reads";
