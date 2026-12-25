import { expect, test } from "bun:test";

import {
  fakeT3Runtime,
  t3RuntimeOf,
  t3TestAgent,
} from "../../test-support/t3-runtime-harness";
import { readT3Usage } from "./t3-usage";

const backup = { instanceId: "claudeAgent", model: "sonnet" };
const limit = {
  kind: "session" as const,
  windowDurationMins: 300,
  resetsAt: "2032-01-03T00:15:00Z",
};
const decision = { accounts: [], backup, limit, selection: backup };
const subscription = { codex: "chatgpt", claudeAgent: "max" };
const selection = {
  ...t3TestAgent().selection,
  setupProvider: "codex" as const,
};

test("a confirmed T3 backup takes Continue on the same thread, then hands back after reset", async () => {
  let exhausted = true;
  const inputs: unknown[] = [];
  const f = fakeT3Runtime({
    subscription,
    resolveSelection: (input) => {
      inputs.push(input);
      return exhausted
        ? decision
        : { ...decision, limit: undefined, selection: t3TestAgent().selection };
    },
  });
  const records: unknown[] = [];
  const rt = t3RuntimeOf(f.deps);
  const a = t3TestAgent({
    selection,
    recordBackup: (model) => {
      records.push(model);
    },
  });
  const ref = "life-main-existing";
  for (const [id, message] of [
    ["id_1", "Continue"],
    ["id_2", "Hello"],
  ] as const) {
    const run = await rt.talk(a, ref, message, () => undefined);
    expect(run.ref).toBe(ref);
    f.run(ref, id, "completed");
    // A turn that succeeded on the backup says so too: the primary never saw it.
    const end = await run.ended;
    expect([end.ok, end.usedBackup === true]).toEqual([true, exhausted]);
    exhausted = false;
  }
  expect(records).toEqual([backup]);
  expect(inputs).toContainEqual({
    primary: t3TestAgent().selection,
    projectId: expect.stringMatching(/^life-/u) as unknown,
  });
  const sends = f.calls.filter(
    (c) => c.kind === "dispatch" && c.value.type === "message.dispatch"
  );
  expect(sends.map((c) => c.value.modelSelection)).toEqual([
    backup,
    t3TestAgent().selection,
  ]);
  await rt.stop(ref);
});

test("no switch without a valid T3 decision, an allowed recipient and the backup's own subscription", async () => {
  for (const opts of [
    { reply: null },
    { reply: { ...decision, limit: undefined } },
    { reply: { ...decision, backup: null } },
    { reply: { ...decision, selection: { ...backup, model: "unapproved" } } },
    { reply: decision, recipients: ["codex"] },
    { reply: decision, unlisted: ["claudeAgent"] },
    { reply: decision, auth: "apikey" },
    { reply: decision, pinned: true },
  ]) {
    const f = fakeT3Runtime({
      subscription: { ...subscription, claudeAgent: opts.auth ?? "max" },
      unlisted: opts.unlisted,
      resolveSelection: () => opts.reply,
    });
    const rt = t3RuntimeOf(f.deps);
    const a = t3TestAgent({
      selection,
      recipients: opts.recipients,
      ...(opts.pinned === true
        ? {}
        : {
            recordBackup: () => {
              throw new Error("unexpected switch");
            },
          }),
    });
    const run = await rt.talk(a, null, "Hello", () => undefined);
    expect(
      f.calls.find((c) => c.kind === "launch")?.value.modelSelection
    ).toEqual(t3TestAgent().selection);
    f.run(run.ref, "id_2", "completed");
    await run.ended;
    await rt.stop(run.ref);
  }
});

test("an unavailable or malformed T3 status never blocks the primary or exposes arbitrary fields", async () => {
  expect(
    await readT3Usage({ rpc: () => Promise.reject(new Error("offline")) })
  ).toBeUndefined();
  expect(
    await readT3Usage({
      rpc: () =>
        Promise.resolve({
          ...decision,
          limit: { ...limit, resetsAt: "unknown" },
        }),
    })
  ).toBeUndefined();
  expect(
    await readT3Usage({
      rpc: () => Promise.resolve({ ...decision, raw: "private" }),
    })
  ).toEqual(decision);
});

test("a new thread launches and accounts for tokens on the chosen backup", async () => {
  const f = fakeT3Runtime({ subscription, resolveSelection: () => decision });
  const billed: string[] = [];
  const rt = t3RuntimeOf({
    ...f.deps,
    usdOf: (instance, model) => {
      billed.push(`${instance}:${model}`);
      return 0.1;
    },
  });
  const run = await rt.talk(
    t3TestAgent({ selection, recordBackup: () => {} }),
    null,
    "Hello",
    () => undefined
  );
  expect(
    f.calls.find((c) => c.kind === "launch")?.value.modelSelection
  ).toEqual(backup);
  f.run(run.ref, "id_2", "running");
  f.usage(run.ref, 10, 4);
  f.run(run.ref, "id_2", "completed");
  await run.ended;
  expect(new Set(billed)).toEqual(new Set(["claudeAgent:sonnet"]));
  await rt.stop(run.ref);
});

test("an invalid T3 backup or selection cannot hide other T3 accounts or authorize a switch, while a user-chosen OpenRouter model is preserved", async () => {
  const invalid = { instanceId: "pi", model: "   " };
  const otherOpenRouter = { instanceId: "pi", model: "openrouter/other" };
  const accounts = [
    { instanceId: "codex", limit },
    {
      instanceId: "claudeAgent",
      reserves: [
        {
          model: "sonnet",
          over: true,
          observedAt: "2032-01-03T00:00:00Z",
          expiresAt: "2032-01-03T00:05:00Z",
        },
      ],
    },
  ];
  for (const picked of [null, invalid]) {
    const result = await readT3Usage({
      rpc: () =>
        Promise.resolve({
          accounts,
          limit,
          backup: invalid,
          selection: picked,
        }),
    });
    expect(result).toEqual({ accounts, limit, backup: null, selection: null });
  }
  const allowed = await readT3Usage({
    rpc: () =>
      Promise.resolve({
        accounts,
        limit,
        backup: otherOpenRouter,
        selection: otherOpenRouter,
      }),
  });
  expect(allowed).toEqual({
    accounts,
    limit,
    backup: otherOpenRouter,
    selection: otherOpenRouter,
  });
});
