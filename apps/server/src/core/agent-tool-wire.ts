// The agent tool server's wire, said once: its paths (`apps/server/src/agent-service/registered-agent-tools/agent-tool-server.ts`
// serves them), its answers and its callers' helpers, shared by the agent service and its runtimes. Imports nothing.

/** The agent tool server's paths for one agent (`/<path>/<agt_…>`), as the agent service serves them. */
export const DOOR_PATH =
  /^\/(?<path>mcp|reads|spending)\/(?<agent>agt_[0-9a-f]+)$/u;

/** Agent `agent`'s agent tool server URLs on the agent service at `origin`: its tools, the connector's reads, the spending stop. */
export const agentToolUrlsOf = (origin: string, agent: string) => ({
  mcp: `${origin}/mcp/${agent}`,
  reads: `${origin}/reads/${agent}`,
  spending: `${origin}/spending/${agent}`,
});

/** The agent tool server URLs beside agent tool server URL `url` (any of them: its origin and agent read off it); none when it is not one. */
export const agentToolUrlsAt = (
  url: string
): ReturnType<typeof agentToolUrlsOf> | undefined => {
  const at = new URL(url);
  const agent = DOOR_PATH.exec(at.pathname)?.groups?.agent;
  return agent === undefined ? undefined : agentToolUrlsOf(at.origin, agent);
};

/** A parsed JSON value as an object's fields; none when it is not one. */
const fieldsOf = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v))
    : undefined;

/** What `POST /spending/<agt_…>` takes: `usd`, billed so far in the turn; none when it is not one. */
export const parseSpend = (v: unknown): { usd: number } | undefined => {
  const usd = fieldsOf(v)?.usd;
  return typeof usd === "number" && usd >= 0 ? { usd } : undefined;
};

/** The spending stop's answer: `stop`, the line that ends the turn, null (on the wire) while under it; none for a body that is not one. */
export const parseSpendingAnswer = (
  v: unknown
): { stop: string | null } | undefined => {
  const stop = fieldsOf(v)?.stop;
  return typeof stop === "string" || stop === null ? { stop } : undefined;
};

/**
 * The tools that only read or write his files (Claude's, Codex's and pi's names, as a runtime may name them): what they hold is never sent, so the
 * guard reads none of it (`send-guard.ts`). A script one writes is
 * guarded when a shell runs it.
 */
export const FILE_TOOLS: readonly string[] = [
  "Edit",
  "Glob",
  "Grep",
  "LS",
  "MultiEdit",
  "NotebookEdit",
  "Read",
  "Write",
  "apply_patch",
  "edit",
  "find",
  "grep",
  "ls",
  "read",
  "write",
];

// Fail closed when another read is added. A read may run a command or contact a different computer.
export const CHAT_LOOKUPS: ReadonlySet<string> = new Set([
  "search",
  "fetch",
  "read_day",
  "read_current_situation",
  "read_people_and_organizations",
  "read_area_page_by_area_or_project",
  "read_chat_history",
  "read_places_visited",
  "read_observation",
  "read_memory_changes",
  "read_matters",
  "read_matter",
  "read_pending_owner_requests",
  "read_open_todo_items",
  "read_life_calendar_appointment",
  "search_chat_messages",
  "read_calendar",
  "read_payments",
]);
