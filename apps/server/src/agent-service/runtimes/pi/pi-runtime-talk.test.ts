import { expect, setDefaultTimeout, test } from "bun:test";
import { untilAnswers } from "../../../core/proc";
import {
  TEST_LAUNCH_WITHIN_MS,
  TEST_RUNTIME_TIMEOUT_MS,
} from "../../test-support/test-launch";
import { setupPiRuntime } from "../../test-support/test-pi-runtime";
import type { Update } from "../contract";
import { piRuntime } from "./pi-runtime";

setDefaultTimeout(TEST_RUNTIME_TIMEOUT_MS);

const { agent, row, provider, isHung } = setupPiRuntime();

test("a cancel ends what a talk runs and keeps its session open", async () => {
  const pi = piRuntime(row, TEST_LAUNCH_WITHIN_MS);
  const one = await pi.talk(agent, null, "Hi.", () => undefined);
  expect((await one.ended).ok).toBe(true);
  const from = provider.asked.length;
  const hung = await pi.talk(agent, one.ref, "[hang]", () => undefined);
  await untilAnswers(
    async () => isHung(from) || undefined,
    "the hung turn",
    20_000,
    20
  );
  await pi.cancel(one.ref);
  expect(await hung.ended).toMatchObject({ ok: false, why: "cancelled" });
  // Kept, idle: an agent service turn may use the warm process.
  expect(await pi.state(one.ref)).toBe("idle");
  await pi.stop(one.ref);
});

test("talk keeps one pi across prompts and tells what its model says", async () => {
  const pi = piRuntime(row, TEST_LAUNCH_WITHIN_MS);
  const heard: Update[] = [];
  const one = await pi.talk(agent, null, "Hi.", (u) => heard.push(u));
  expect((await one.ended).ok).toBe(true);
  expect(heard).toContainEqual({ kind: "words", text: "hello" });
  expect(await pi.state(one.ref)).toBe("idle");
  const two = await pi.talk(agent, null, "Again.", () => undefined);
  expect(two.ref).toBe(one.ref);
  expect((await two.ended).ok).toBe(true);
  await pi.stop(one.ref);
  expect(await pi.state(one.ref)).toBe("idle");
});

test("a stop ends a running turn as cancelled", async () => {
  const pi = piRuntime(row, TEST_LAUNCH_WITHIN_MS);
  const from = provider.asked.length;
  const run = await pi.start(agent, "[hang]");
  await untilAnswers(
    async () => isHung(from) || undefined,
    "the hung turn",
    20_000,
    20
  );
  await pi.stop(run.ref);
  expect(await run.ended).toMatchObject({ ok: false, why: "cancelled" });
  await expect(run.begun).rejects.toThrow();
});

// Without the extension pi has no provider (it exits) and no guard; the open's own check (`PI_EXTENSION_COMMAND`)
// stands behind that for an extension that fails part way.
test("an answer holding a line separator is heard whole", async () => {
  const heard: Update[] = [];
  const run = await piRuntime(row, TEST_LAUNCH_WITHIN_MS).talk(
    agent,
    null,
    "[sep]",
    (u) => heard.push(u)
  );
  expect(await run.ended).toMatchObject({ ok: true, usage: { tokensOut: 2 } });
  expect(heard).toContainEqual({ kind: "words", text: "one\u2028two" });
});
