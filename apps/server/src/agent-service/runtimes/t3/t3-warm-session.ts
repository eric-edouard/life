import type { T3Projection } from "./t3-wire";
import { T3ProviderThread, T3Subagent, T3TurnItem } from "./t3-wire";

// Whether a main session's Claude process may stay warm after its turn: only one with nothing left to act on its own.

/** T3's statuses of work under way (`isOrchestrationV2WorkActive`). */
const ACTIVE = new Set(["pending", "running", "waiting"]);
/** The turn items T3 counts as background work while they are active. */
const BACKGROUND_ITEMS = new Set([
  "command_execution",
  "dynamic_tool",
  "subagent",
]);
/**
 * Claude's tools that make its process start a turn by itself later. `CronCreate` is off in every session Life starts
 * (`CLAUDE_CODE_DISABLE_CRON`, `t3LaunchOf`), and T3 never lists its jobs: this is the check left if his own Claude
 * settings turn it on again.
 */
const SELF_WAKING_TOOLS = new Set(["CronCreate", "ScheduleWakeup"]);

/**
 * Why the thread `projection` shows can't be kept warm after the turn that ran `runIds`, none when nothing of it is
 * left: no background task, command, tool or subagent under way, no wake it planned for itself. A row Life can't read
 * throws, as a failed read would: what it says is unknown.
 */
export function whyNotKeptWarm(
  projection: T3Projection,
  runIds: ReadonlySet<string>
): string | undefined {
  const threads = T3ProviderThread.array().parse(projection.providerThreads);
  const items = T3TurnItem.array().parse(projection.turnItems);
  const subagents = T3Subagent.array().parse(projection.subagents ?? []);
  if (threads.some((t) => t.pendingBackgroundTasks.length > 0)) {
    return "a background task";
  }
  const item = items.find(
    (i) => BACKGROUND_ITEMS.has(i.type) && ACTIVE.has(i.status)
  );
  if (item) {
    return `an active ${item.type}`;
  }
  if (subagents.some((s) => ACTIVE.has(s.status))) {
    return "an active subagent";
  }
  const waking = items.find(
    (i) =>
      i.runId !== null &&
      runIds.has(i.runId) &&
      SELF_WAKING_TOOLS.has(i.toolName ?? "")
  );
  return waking ? `a ${waking.toolName} call` : undefined;
}
