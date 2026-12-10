import type { AgentStatus } from "../core/agent-lifecycle";

/** An agent's activity projection; the stored active lifecycle is shown as running or waiting. */
export type ProjectedAgentStatus =
  | Exclude<AgentStatus, "active">
  | "running"
  | "waiting";

/** Whether a projected agent still has an active assignment. */
export const isActiveAgentStatus = (status: string) =>
  status === "running" || status === "waiting";
