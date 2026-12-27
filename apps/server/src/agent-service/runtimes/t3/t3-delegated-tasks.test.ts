import { expect, test } from "bun:test";

import { localTaskSessionKey } from "../../../core/agent-acts";
import { delegatedTasksOf } from "./t3-delegated-tasks";
import { T3Subagent } from "./t3-wire";

test("remote app_owned delegated task stays owed through temporary disconnect until delivery, terminal failure or cancellation, and cleans up on null-to-local transition", () => {
  const followed: string[] = [];
  const linked: [string, boolean][] = [];
  let changes = 0;
  const tasks = delegatedTasksOf({
    changed: () => {
      changes += 1;
    },
    client: {
      follow: (threadId) => {
        followed.push(threadId);
        return () => undefined;
      },
    },
    heard: () => undefined,
    linked: (key, isLinked) => {
      linked.push([key, isLinked]);
    },
    toolStarted: () => undefined,
    usdOf: () => 0,
  });
  const hear = tasks.follow("root-1", (id) => id === "run-1");
  const emit = (payload: Record<string, unknown>, seq: number) =>
    hear({
      event: { payload: T3Subagent.parse(payload), type: "subagent.updated" },
      kind: "event",
      sequence: seq,
    });

  // Remote task arrives with childThreadId: null and remoteChild set -> owed, never followed/linked locally.
  emit(
    {
      childThreadId: null,
      completionDelivery: { state: "pending" },
      id: "task-remote-1",
      origin: "app_owned",
      remoteChild: { environmentId: "env-peer", threadId: "peer-thr-1" },
      runId: "run-1",
      status: "running",
      threadId: "root-1",
    },
    1
  );
  expect(tasks.isOwed()).toBe(true);
  expect(followed).toEqual([]);
  expect(linked).toEqual([]);
  const changesAfterStart = changes;

  // Temporary disconnect leaves the task unsettled (still running) -> stays owed.
  emit(
    {
      childThreadId: null,
      completionDelivery: { state: "pending" },
      id: "task-remote-1",
      origin: "app_owned",
      remoteChild: {
        environmentId: "env-peer",
        stoppedThere: false,
        threadId: "peer-thr-1",
      },
      runId: "run-1",
      status: "running",
      threadId: "root-1",
    },
    2
  );
  expect(tasks.isOwed()).toBe(true);
  expect(changes).toBeGreaterThan(changesAfterStart);

  // Completed on peer, delivery still pending -> still owed.
  emit(
    {
      childThreadId: null,
      completionDelivery: { state: "pending" },
      id: "task-remote-1",
      origin: "app_owned",
      remoteChild: { environmentId: "env-peer", threadId: "peer-thr-1" },
      runId: "run-1",
      status: "completed",
      threadId: "root-1",
    },
    3
  );
  expect(tasks.isOwed()).toBe(true);

  // Delivered -> no longer owed.
  emit(
    {
      childThreadId: null,
      completionDelivery: { state: "delivered" },
      id: "task-remote-1",
      origin: "app_owned",
      remoteChild: { environmentId: "env-peer", threadId: "peer-thr-1" },
      runId: "run-1",
      status: "completed",
      threadId: "root-1",
    },
    4
  );
  expect(tasks.isOwed()).toBe(false);

  // Terminal failure after disconnect settles cleanly.
  emit(
    {
      childThreadId: null,
      completionDelivery: { state: "pending" },
      id: "task-remote-2",
      origin: "app_owned",
      runId: "run-1",
      status: "running",
      threadId: "root-1",
    },
    5
  );
  expect(tasks.isOwed()).toBe(true);
  emit(
    {
      childThreadId: null,
      completionDelivery: { state: "delivered" },
      id: "task-remote-2",
      origin: "app_owned",
      runId: "run-1",
      status: "failed",
      threadId: "root-1",
    },
    6
  );
  expect(tasks.isOwed()).toBe(false);

  // Explicit cancellation settles cleanly once delivered.
  emit(
    {
      childThreadId: null,
      completionDelivery: { state: "pending" },
      id: "task-remote-3",
      origin: "app_owned",
      runId: "run-1",
      status: "running",
      threadId: "root-1",
    },
    7
  );
  expect(tasks.isOwed()).toBe(true);
  emit(
    {
      childThreadId: null,
      completionDelivery: { state: "delivered" },
      id: "task-remote-3",
      origin: "app_owned",
      runId: "run-1",
      status: "cancelled",
      threadId: "root-1",
    },
    8
  );
  expect(tasks.isOwed()).toBe(false);

  // Null-to-local transition: starts with childThreadId: null, then acquires a local childThreadId.
  emit(
    {
      childThreadId: null,
      completionDelivery: { state: "pending" },
      id: "task-local-1",
      origin: "app_owned",
      runId: "run-1",
      status: "pending",
      threadId: "root-1",
    },
    9
  );
  expect(tasks.isOwed()).toBe(true);
  emit(
    {
      childThreadId: "child-thr-1",
      completionDelivery: { state: "pending" },
      id: "task-local-1",
      origin: "app_owned",
      runId: "run-1",
      status: "running",
      threadId: "root-1",
    },
    10
  );
  expect(followed).toEqual(["child-thr-1"]);
  expect(linked).toEqual([
    ["child-thr-1", true],
    [localTaskSessionKey("task-local-1"), true],
  ]);
  // Settling the local child flips isOwed() to false (no stale pendingOrRemote entry left behind).
  emit(
    {
      childThreadId: "child-thr-1",
      completionDelivery: { state: "delivered" },
      id: "task-local-1",
      origin: "app_owned",
      runId: "run-1",
      status: "completed",
      threadId: "root-1",
    },
    11
  );
  expect(tasks.isOwed()).toBe(false);

  // unlink() unlinks only the local child and its task key, never remote tasks.
  tasks.unlink();
  expect(linked).toEqual([
    ["child-thr-1", true],
    [localTaskSessionKey("task-local-1"), true],
    ["child-thr-1", false],
    [localTaskSessionKey("task-local-1"), false],
  ]);
  tasks.close();
});
