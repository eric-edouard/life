import type { T3Projection } from "./t3-wire";
import {
  IS_RUN_END,
  T3ProviderThread,
  T3Run,
  T3Subagent,
  T3TurnItem,
} from "./t3-wire";

// Whether a full-power thread's process may stay warm after its turn: only one with nothing left to act on its own.

/** T3's statuses of an item or a subagent that is over; any other, one Life doesn't know included, may still act. */
const SETTLED = new Set(["cancelled", "completed", "failed", "interrupted"]);
/** The turn items T3 counts as background work until they settle. */
const BACKGROUND_ITEMS = new Set([
  "command_execution",
  "dynamic_tool",
  "subagent",
]);
/**
 * Claude's tools that make its process start a turn by itself later. `CronCreate` is off in every session Life starts
 * (`CLAUDE_CODE_DISABLE_CRON`, `t3LaunchOf`), and T3 never lists its jobs: this is the check left if a session
 * makes one anyway.
 */
const SELF_WAKING_TOOLS = new Set(["CronCreate", "ScheduleWakeup"]);

/**
 * Why the thread `projection` shows can't be kept warm after the turn that ran `runIds`, none when nothing of it is
 * left: the turn's runs are the newest and every run has ended (while one is active, T3 lists no background work), no
 * background task, command, tool or subagent unsettled, no wake it planned for itself. What Life can't read throws or
 * is a reason, as a failed read would be: what it says is unknown.
 */
export function whyNotKeptWarm(
  projection: T3Projection,
  runIds: ReadonlySet<string>
): string | undefined {
  const runs = T3Run.array().parse(projection.runs);
  const threads = T3ProviderThread.array().parse(projection.providerThreads);
  const items = T3TurnItem.array().parse(projection.turnItems);
  const subagents = T3Subagent.array().parse(projection.subagents);
  if (runs.some((r) => !IS_RUN_END.has(r.status))) {
    return "an active run";
  }
  const newest = runs.toSorted((a, b) => a.ordinal - b.ordinal).at(-1);
  if (!(newest && runIds.has(newest.id))) {
    return "a newer run than the turn's";
  }
  if (threads.length === 0) {
    return "no provider thread";
  }
  if (threads.some((t) => t.pendingBackgroundTasks.length > 0)) {
    return "a background task";
  }
  // A turn always has his message: an empty list is one Life didn't get.
  if (items.length === 0) {
    return "no turn items";
  }
  const item = items.find(
    (i) => BACKGROUND_ITEMS.has(i.type) && !SETTLED.has(i.status)
  );
  if (item) {
    return `an unsettled ${item.type}`;
  }
  if (subagents.some((s) => !SETTLED.has(s.status))) {
    return "an unsettled subagent";
  }
  const waking = items.find(
    (i) =>
      i.runId !== null &&
      runIds.has(i.runId) &&
      SELF_WAKING_TOOLS.has(i.toolName ?? "")
  );
  return waking ? `a ${waking.toolName} call` : undefined;
}

/** A task which ran elsewhere needs a delivered result. A local Stop cannot attest to its exit. */
export function canChangeWorkerAccess(projection: T3Projection) {
  const ids = new Set(
    T3Run.array()
      .parse(projection.runs)
      .map((run) => run.id)
  );
  return (
    whyNotKeptWarm(projection, ids) === undefined &&
    T3Subagent.array()
      .parse(projection.subagents)
      .every((task) => {
        const state = task.completionDelivery?.state;
        if (state === "pending" || state === "claimed") return false;
        if (task.childThreadId === null && task.origin !== "provider_native")
          return task.status === "completed" && state === "delivered";
        return true;
      })
  );
}
