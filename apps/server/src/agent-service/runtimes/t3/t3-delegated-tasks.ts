import { localTaskSessionKey } from "../../../core/agent-acts";
import type { Usage } from "../../contracts/contract";
import type { T3Client } from "./t3-client";
import { helperActivityOf } from "./t3-helper-activity";
import { runFollowerOf } from "./t3-run-events";
import type { T3StreamItem } from "./t3-wire";
import { T3Run, T3Subagent, t3RowsOf } from "./t3-wire";

// What a turn's delegated tasks cost (`delegate_task`, T3's own) and whether they still owe it a result: the runtime
// follows the child thread of each task its runs made, and theirs, until the turn ends. A child's usage is priced by its
// own task row (`usdOf`, the runtime's) and its tool calls count, both in the turn's spending stop; the turn records
// the sum as its `delegatedUsd`. No ledger: T3 runs the child and delivers its result, Life only listens.

/** A task's state that settles it, in T3's words (`OrchestrationV2Subagent.status`). */
const SETTLED: ReadonlySet<string> = new Set([
  "cancelled",
  "completed",
  "failed",
  "interrupted",
]);

/** A result T3 has not yet handed a run of the parent (`completionDelivery.state`). */
const UNDELIVERED: ReadonlySet<string> = new Set(["claimed", "pending"]);

/**
 * Whether task `t` still owes its parent: a task T3 runs (`app_owned`) that runs, or whose result T3 has to deliver. A
 * provider's own subagent may idle unparked for ever and delivers nothing through T3, so it never holds a turn. Pure.
 */
const isOwing = (t: T3Subagent) =>
  t.origin === "app_owned" &&
  (!SETTLED.has(t.status) ||
    UNDELIVERED.has(t.completionDelivery?.state ?? ""));

/** The tasks a stream item says thread `threadId` delegated: each with its child thread. Pure. */
const tasksIn = (threadId: string, item: T3StreamItem | { kind: "ended" }) => {
  const rows =
    item.kind === "snapshot"
      ? t3RowsOf(T3Subagent, item.projection.subagents ?? [])
      : [];
  if (item.kind === "event" && item.event.type === "subagent.updated") {
    rows.push(item.event.payload);
  }
  return rows.filter((t) => (t.threadId ?? threadId) === threadId);
};

/** The runs a stream item names. Pure. */
const runIdsIn = (item: T3StreamItem | { kind: "ended" }) => {
  if (item.kind === "snapshot") {
    return t3RowsOf(T3Run, item.projection.runs).map((r) => r.id);
  }
  return item.kind === "event" && item.event.type === "run.updated"
    ? [item.event.payload.id]
    : [];
};

/**
 * One turn's delegated tasks: `follow(thread, isRun)` gives the listener for a thread's stream (the turn's own, then
 * each child's), `usd()` what they cost so far, `isOwed()` whether one still owes a result, `close()` stops listening,
 * `unlink()` ends their acts' count under the turn. `heard` runs at each new cost, `changed` at each task's new row,
 * `toolStarted` at each child tool call.
 */
export function delegatedTasksOf(o: {
  turnId?: number;
  changed: () => void;
  client: Pick<T3Client, "follow">;
  heard: () => void;
  /** Thread `child` is followed as one of the turn's tasks (`isLinked`), or no longer. */
  linked: (child: string, isLinked: boolean) => void;
  /** Optional listener receiving every stream item emitted on a delegated child thread. */
  onChildStream?: (
    childThreadId: string,
    item: T3StreamItem | { kind: "ended" }
  ) => void;
  toolStarted: () => void;
  usdOf: (task: T3Subagent, usage: Usage) => number;
}) {
  const tasks = new Map<
    string,
    {
      id?: string;
      row: T3Subagent;
      runs: Map<string, number>;
      unfollow: () => void;
    }
  >();
  /** `app_owned` tasks without a local `childThreadId` yet (or delegated to a linked peer), tracked by `task.id` for `isOwed()`. */
  const pendingOrRemote = new Map<string, T3Subagent>();
  const activity =
    o.turnId === undefined ? undefined : helperActivityOf(o.turnId);
  let isClosed = false;
  const trackPendingOrRemote = (
    task: T3Subagent,
    taskId: string | undefined,
    isRun: (runId: string | null) => boolean
  ) => {
    if (task.origin !== "app_owned" || taskId === undefined) {
      return;
    }
    if (pendingOrRemote.has(taskId) || (!isClosed && isRun(task.runId))) {
      pendingOrRemote.set(taskId, task);
      o.changed();
    }
  };
  const follow =
    (parent: string, isRun: (runId: string | null) => boolean) =>
    (item: T3StreamItem | { kind: "ended" }) => {
      const rows = tasksIn(parent, item);
      if (rows.length || item.kind === "snapshot" || item.kind === "ended") {
        activity?.update(
          parent,
          rows.filter((t) => isRun(t.runId)),
          item.kind !== "event"
        );
      }
      for (const task of rows) {
        const taskId =
          task.id !== undefined && task.id !== "" ? task.id : undefined;
        if (task.childThreadId === null) {
          trackPendingOrRemote(task, taskId, isRun);
          continue;
        }
        const child = task.childThreadId;
        if (taskId !== undefined) {
          pendingOrRemote.delete(taskId);
        }
        const known = tasks.get(child);
        if (known) {
          if (known.id === undefined && taskId !== undefined) {
            known.id = taskId;
            o.linked(localTaskSessionKey(taskId), true);
          }
          known.row = task;
          o.changed();
          continue;
        }
        if (isClosed || !isRun(task.runId)) {
          continue;
        }
        // Every run of the child counts (one per wake, a grandchild's result too): one follower each, summed.
        const runs = new Map<string, number>();
        const followers: ReturnType<typeof runFollowerOf>[] = [];
        const entry = {
          id: taskId,
          row: task,
          runs,
          unfollow: (): void => undefined,
        };
        tasks.set(child, entry);
        o.linked(child, true);
        if (taskId !== undefined) {
          o.linked(localTaskSessionKey(taskId), true);
        }
        const followRun = (runId: string) => {
          runs.set(runId, 0);
          followers.push(
            runFollowerOf((r) => r.id === runId, {
              begun: () => undefined,
              ended: () => undefined,
              toolStarted: o.toolStarted,
              update: () => undefined,
              used: (usage) => {
                runs.set(runId, o.usdOf(task, usage));
                o.heard();
              },
            })
          );
        };
        const deeper = follow(child, (id) => id !== null && runs.has(id));
        entry.unfollow = o.client.follow(child, (i) => {
          o.onChildStream?.(child, i);
          for (const id of runIdsIn(i)) {
            if (!runs.has(id)) {
              followRun(id);
            }
          }
          for (const f of followers) {
            f.hear(i);
          }
          deeper(i);
        });
      }
    };
  return {
    close() {
      isClosed = true;
      activity?.close();
      for (const t of tasks.values()) {
        t.unfollow();
      }
    },
    follow,
    /** Whether the turn delegated anything, settled or not. */
    hasAny: () => tasks.size > 0 || pendingOrRemote.size > 0,
    isOwed: () =>
      [...tasks.values()].some((t) => isOwing(t.row)) ||
      [...pendingOrRemote.values()].some((row) => isOwing(row)),
    /** Its tasks' acts no longer count under the turn: once Life's Stop of them settled. */
    unlink() {
      for (const [child, entry] of tasks.entries()) {
        o.linked(child, false);
        if (entry.id !== undefined) {
          o.linked(localTaskSessionKey(entry.id), false);
        }
      }
    },
    usd() {
      let usd = 0;
      for (const t of tasks.values()) {
        for (const runUsd of t.runs.values()) {
          usd += runUsd;
        }
      }
      return usd;
    },
  };
}
