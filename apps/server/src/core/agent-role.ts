import { z } from "zod";

/**
 * A standing agent's role, one active or stopped at most: `main` (the main session: answers his words through Ask Life,
 * Siri's included), `reminders` (reserved: judges his reminders that wait for an event or a good moment, one assignment
 * each, never his to pick, move or stop). Every other agent is a worker, with no role.
 */
export const AgentRole = z.enum([
  "main",
  "peers",
  "reminders",
  "host_update",
  "plugin_chat",
]);

export type AgentRole = z.infer<typeof AgentRole>;

/** User-facing names of standing roles whose brief is Life's own system prompt. */
export const ROLE_NAMES: Record<AgentRole, string> = {
  plugin_chat: "Plugin chat",
  host_update: "Life update",
  main: "Ask Life",
  peers: "Peer Link",
  reminders: "Reminders",
};

const SYSTEM_WORKER_BRIEF = /^You are one of .+'s agents:/u;

/** User-facing title for an agent: never leaks Life's own system prompts (`main`, `peers`, `reminders`, or `worker-brief`). */
export function agentDisplayTitleOf(
  a: { brief: string; name?: string | null; role?: AgentRole | null },
  maxLength = 160
): string {
  if (a.name !== undefined && a.name !== null && a.name !== "") {
    return a.name;
  }
  if (a.role !== undefined && a.role !== null) {
    return ROLE_NAMES[a.role];
  }
  if (SYSTEM_WORKER_BRIEF.test(a.brief.trimStart())) {
    return "Worker";
  }
  return (a.brief.trim().split("\n")[0] ?? "").slice(0, maxLength);
}

/**
 * What one agent turn may do (`powerOf`, `agent-service-reads/assignment-power.ts`), read per turn and never stored: `full`, one
 * of his own sessions (work he or someone he knows started); `reads`, Life's reads, a card and its own assignment's
 * lifecycle alone, on every runtime (work an unknown sender started: SECURITY.md, "Agents").
 */
export type AgentPower = "full" | "reads";
