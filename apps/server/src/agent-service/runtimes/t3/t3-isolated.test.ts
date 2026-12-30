import { expect, test } from "bun:test";

import {
  fakeT3Runtime,
  t3TestAgent,
  t3RuntimeOf,
} from "../../test-support/t3-runtime-harness";

const model = "openrouter/example/test";
function fixture() {
  const f = fakeT3Runtime({ piModel: model });
  const doors: string[][] = [];
  const closed: string[] = [];
  f.client.armMcpDoors = (input) => {
    doors.push(Object.keys(input.doors));
    return Promise.resolve();
  };
  f.client.disarmMcpDoors = () =>
    Promise.resolve({
      hadStrayWhileDisarmed: false,
      inFlightAtDisarm: 0,
    });
  f.client.unloadThread = () => Promise.resolve();
  const agent = t3TestAgent({
    assignmentId: "scope",
    isMainSession: false,
    selection: { instanceId: "pi", model },
    isolated: {
      arm: (thread, selected) => {
        expect(selected).toBe(model);
        return {
          door: {
            url: `http://127.0.0.1:1/isolated/${thread}`,
            bearer: "test",
          },
          close: () => {
            closed.push(thread);
          },
        };
      },
    },
  });
  return { f, doors, closed, agent, runtime: t3RuntimeOf(f.deps, "pi") };
}
test("a fresh isolated worker holds only the provider door and waits for strict cleanup", async () => {
  const { f, agent, doors, closed, runtime } = fixture();
  const done = Promise.withResolvers<void>();
  const unloading = Promise.withResolvers<void>();
  f.client.unloadThread = () => {
    unloading.resolve();
    return done.promise;
  };
  const run = await runtime.start(agent, "Look up today.");
  expect(run.ref).toStartWith("life-isolated-worker-");
  expect(doors).toEqual([["isolated_provider"]]);
  f.run(run.ref, "id_2", "running");
  f.run(run.ref, "id_2", "completed");
  await unloading.promise;
  expect(closed).toEqual([run.ref]);
  expect(doors).toHaveLength(1);
  done.resolve();
  expect((await run.ended).ok).toBe(true);
});
test("no ordinary fallback after access changes or a missing isolation hook", async () => {
  const { f, agent, runtime } = fixture();
  await expect(
    runtime.start({ ...agent, isAccessCurrent: () => false }, "one")
  ).rejects.toThrow();
  await expect(
    runtime.start(
      {
        ...agent,
        selection: { instanceId: "pi", model: "openrouter/example/missing" },
      },
      "unsupported"
    )
  ).rejects.toMatchObject({ refusal: { reason: "isolated_unavailable" } });
  delete f.client.armMcpDoors;
  await expect(runtime.start(agent, "two")).rejects.toThrow();
  expect(f.calls.filter((c) => c.kind === "launch")).toHaveLength(0);
});

test("an unresolved peer blocks only the affected continuation across restart and reconnect", async () => {
  for (const status of ["cancelled", "interrupted", "completed"]) {
    const { agent, runtime, f } = fixture();
    const projection = f.client.projection;
    let delivered = false;
    f.client.projection = async (threadId) => ({
      ...(await projection(threadId)),
      runs: [
        {
          id: "old",
          activeAttemptId: null,
          ordinal: 1,
          startedAt: null,
          status: "completed",
          threadId,
          userMessageId: "ask",
        },
      ],
      subagents: [
        {
          childThreadId: null,
          origin: "app_owned",
          runId: "old",
          status,
          completionDelivery: { state: delivered ? "delivered" : "pending" },
        },
      ],
    });
    const resumed = { ...agent, previousWorkerSession: "prior" };
    await expect(runtime.start(resumed, "continue")).rejects.toMatchObject({
      refusal: { reason: "previous_work_unconfirmed" },
    });
    expect(f.calls.some((c) => c.kind === "launch")).toBe(false);
    delivered = true;
    const retry =
      status === "completed"
        ? undefined
        : await runtime
            .start(resumed, "retry")
            .catch((error: unknown) => error);
    expect(retry).toEqual(
      status === "completed"
        ? undefined
        : expect.objectContaining({
            refusal: { reason: "previous_work_unconfirmed" },
          })
    );
    const run = await runtime.start(
      status === "completed" ? resumed : { ...agent, assignmentId: "other" },
      "fresh"
    );
    expect(f.calls.filter((c) => c.kind === "launch")).toHaveLength(1);
    f.run(run.ref, "id_2", "completed");
    await run.ended;
  }
});

test("failed unload after an interrupted launch is rechecked even for a fresh thread", async () => {
  const { agent, runtime, f, closed } = fixture();
  const launch = f.client.launch;
  f.client.launch = () => Promise.reject(new Error("lost launch"));
  f.client.unloadThread = () => Promise.reject(new Error("unconfirmed"));
  await expect(runtime.start(agent, "one")).rejects.toThrow("lost launch");
  expect(closed).toHaveLength(1);
  f.client.launch = launch;
  await expect(runtime.start(agent, "two")).rejects.toMatchObject({
    refusal: { reason: "previous_work_unconfirmed" },
  });
  const reaped: string[] = [];
  f.client.unloadThread = (id) => {
    reaped.push(id);
    return Promise.resolve();
  };
  const fresh = await runtime.start(agent, "three");
  expect(reaped).toEqual(closed);
  expect(fresh.ref).not.toBe(closed[0]);
  f.run(fresh.ref, "id_4", "completed");
  await fresh.ended;
});
