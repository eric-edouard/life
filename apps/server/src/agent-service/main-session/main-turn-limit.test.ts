import { expect, test } from "bun:test";
import { COULD_NOT_FINISH, endWithinLimit } from "./main-turn-limit";

test("a main session's run past its limit is cancelled; one that ignores the cancel has its session stopped; either ends \"I couldn't finish that.\"", async () => {
  const calls: string[] = [];
  const ended = Promise.withResolvers<{ ok: boolean }>();
  const ignoresCancel = {
    cancel: () => {
      calls.push("cancel");
      return Promise.resolve();
    },
    stop: () => {
      calls.push("stop");
      ended.resolve({ ok: false });
      return Promise.resolve();
    },
  };
  const run = {
    begun: Promise.resolve(),
    ended: ended.promise,
    link: "fake://main",
    ref: "s1",
  };
  expect((await endWithinLimit(ignoresCancel, run, 5, 5)).end).toEqual({
    ok: false,
    why: COULD_NOT_FINISH,
  });
  expect(calls).toEqual(["cancel", "stop"]);
  const quick = { ...run, ended: Promise.resolve({ ok: true }) };
  expect((await endWithinLimit(ignoresCancel, quick, 50, 5)).end).toEqual({
    ok: true,
  });
});
