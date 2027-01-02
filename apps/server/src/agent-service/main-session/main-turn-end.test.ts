import { expect, test } from "bun:test";

import type { RunEnd } from "../contracts/contract";
import { COULD_NOT_START, endOfMainTurn } from "./main-turn-end";

// How a main session's run ends: no clock of Life's ends one that works.

const never = new Promise<void>(() => {
  // Never settles.
});
const runOf = (
  begun: Promise<void> = Promise.resolve()
): {
  calls: string[];
  ended: PromiseWithResolvers<RunEnd>;
  run: Parameters<typeof endOfMainTurn>[1];
  runtime: Parameters<typeof endOfMainTurn>[0];
} => {
  const calls: string[] = [];
  const ended = Promise.withResolvers<RunEnd>();
  return {
    calls,
    ended,
    run: { begun, ended: ended.promise, ref: "s1" },
    runtime: {
      cancel: () => {
        calls.push("cancel");
        return Promise.resolve();
      },
      stop: () => {
        calls.push("stop");
        ended.resolve({ ok: false });
        return Promise.resolve();
      },
    },
  };
};

test("a run that began is never ended by a clock, however long past every bound it works", async () => {
  const { calls, ended, run, runtime } = runOf();
  const end = endOfMainTurn(runtime, run, never, {
    beginWithin: 2,
    stopWait: 2,
  });
  await Bun.sleep(30);
  expect(calls).toEqual([]);
  ended.resolve({ ok: true });
  expect(await end).toEqual({ end: { ok: true }, isEndedSettled: true });
});

test("his Stop on a run that ignores its cancel stops the session, and ends it cancelled", async () => {
  const { calls, run, runtime } = runOf();
  const { end } = await endOfMainTurn(runtime, run, Promise.resolve(), {
    stopWait: 5,
  });
  expect(end).toEqual({ ok: false, why: "cancelled" });
  // The cancel itself went with his Stop.
  expect(calls).toEqual(["stop"]);
});

test("his Stop on a run that ends on its cancel leaves the session open", async () => {
  const { calls, ended, run, runtime } = runOf();
  const end = endOfMainTurn(runtime, run, Promise.resolve(), { stopWait: 50 });
  ended.resolve({ ok: false, why: "cancelled" });
  expect((await end).end).toEqual({ ok: false, why: "cancelled" });
  expect(calls).toEqual([]);
});

test("a run that never begins is cancelled, stopped and said not started", async () => {
  const { calls, run, runtime } = runOf(never);
  const release = Promise.withResolvers<void>();
  runtime.cancel = () => {
    calls.push("cancel");
    return release.promise;
  };
  const { end } = await endOfMainTurn(runtime, run, never, {
    beginWithin: 2,
    onLate: () => {
      calls.push("closed");
    },
    stopWait: 2,
  });
  release.resolve();
  expect(end).toEqual({ ok: false, why: COULD_NOT_START });
  expect(calls).toEqual(["closed", "cancel", "stop"]);
});
