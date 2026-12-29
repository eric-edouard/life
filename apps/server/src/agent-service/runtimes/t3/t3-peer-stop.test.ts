import { expect, test } from "bun:test";

import {
  fakeT3Runtime,
  t3Dispatched,
  t3RuntimeOf,
  t3TestAgent,
} from "../../test-support/t3-runtime-harness";
import { IS_RUN_END, T3Subagent } from "./t3-wire";

const peer = {
  environmentId: "fixture-peer",
  runId: "remote-run",
  stopCount: 2,
  threadId: "remote-thread",
};
const task = {
  childThreadId: null,
  id: "remote-task",
  origin: "app_owned",
  runId: "run_1",
  threadId: "id_1",
};

test("a local Stop settles without a remote reply and late peer delivery does not replay work", async () => {
  const f = fakeT3Runtime();
  const runtime = t3RuntimeOf(f.deps);
  const run = await runtime.start(
    t3TestAgent({ isMainSession: false }),
    "Delegate once."
  );
  expect(run.ref).toBe(task.threadId);
  const update = (status: string, stoppedThere: boolean, sequence: number) => {
    f.play(task.threadId, {
      event: {
        payload: T3Subagent.parse({
          ...task,
          status,
          remoteChild: { ...peer, stoppedThere },
        }),
        type: "subagent.updated",
      },
      kind: "event",
      sequence,
    });
  };
  f.run(task.threadId, "id_2", "running");
  update("running", false, 2);
  f.run(task.threadId, "id_2", "completed");
  expect(t3Dispatched(f, "thread.stop")).toEqual([]);
  await runtime.stop(task.threadId);
  expect(await run.ended).toMatchObject({ ok: false, why: "cancelled" });
  expect(
    t3Dispatched(f, "thread.stop").some(
      (row) =>
        row.reason === "Life stopped the turn" &&
        row.stopDelegatedTasks === true &&
        row.threadId === task.threadId
    )
  ).toBe(true);
  // The peer reconnects after local settlement. Its late report cannot reopen this turn.
  update("cancelled", true, 3);
  await Promise.resolve();
  expect(f.calls.filter((c) => c.kind === "launch")).toHaveLength(1);
  expect(t3Dispatched(f, "message.dispatch")).toEqual([]);
});

test("Life sees the same local cancellation with and without a remote stop marker", () => {
  const row = (stoppedThere: boolean) =>
    T3Subagent.parse({
      ...task,
      status: "cancelled",
      remoteChild: { ...peer, stoppedThere },
    });
  expect(row(false)).toEqual(row(true));
});

// Proposed readback only. No such authoritative descendant report exists on the current wire.
test("only current peer evidence for the entire run confirms exit, independently of effects", () => {
  const observation = {
    ...peer,
    taskId: task.id,
    status: "cancelled",
    descendantsQuiescent: true,
  };
  const exitOf = (
    report: Partial<typeof observation> | "refused" | "timeout" | "lost"
  ) =>
    typeof report !== "string" &&
    report.environmentId === peer.environmentId &&
    report.threadId === peer.threadId &&
    report.taskId === task.id &&
    report.runId === peer.runId &&
    report.stopCount === peer.stopCount &&
    IS_RUN_END.has(report.status ?? "") &&
    report.descendantsQuiescent === true
      ? "confirmed"
      : "unknown";

  // A refusal, timeout or lost acknowledgement supplies no authoritative readback.
  expect(exitOf("refused")).toBe("unknown");
  expect(exitOf("timeout")).toBe("unknown");
  expect(exitOf("lost")).toBe("unknown");
  for (const change of [
    { environmentId: "other-peer" },
    { threadId: "other-thread" },
    { taskId: "other-task" },
    { runId: undefined },
    { runId: "older-run" },
    { stopCount: 1 },
    { status: "running" },
    { descendantsQuiescent: false },
    { descendantsQuiescent: undefined },
  ]) {
    expect(exitOf({ ...observation, ...change })).toBe("unknown");
  }
  // Only a fresh read on reconnect can settle exit. It says nothing about an earlier action.
  expect(exitOf(observation)).toBe("confirmed");
  expect(exitOf({ ...observation, status: "completed" })).toBe("confirmed");
});
