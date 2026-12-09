import { expect, setDefaultTimeout, test } from "bun:test";
import { untilAnswers } from "../../../core/proc";
import { runtimeFakeCommand } from "../../test-support/runtime-fakes";
import {
  TEST_LAUNCH_WITHIN_MS,
  TEST_RUNTIME_TIMEOUT_MS,
} from "../../test-support/test-launch";
import { setupPiRuntime } from "../../test-support/test-pi-runtime";
import type { Update } from "../contract";
import type { PiRow } from "./pi-connection";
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
  // Kept, idle: a desk turn may use the warm process.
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
test("no turn runs on a pi whose Life extension did not load", async () => {
  const unguarded: PiRow = {
    ...row,
    async spawn(...args) {
      const s = await row.spawn(...args);
      const at = s.command.indexOf("-e");
      return {
        ...s,
        command: s.command.filter((_, i) => i !== at && i !== at + 1),
      };
    },
  };
  await expect(
    piRuntime(unguarded, TEST_LAUNCH_WITHIN_MS).start(agent, "Your brief.")
  ).rejects.toThrow();
});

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

const HOLDER_READY = /^\d+ ready\n$/;

test("pi-foreign-session-holder-ready: a session another process holds reads as running, and is never sent beside it; Life's own warm one lets it go", async () => {
  const pi = piRuntime(row, TEST_LAUNCH_WITHIN_MS);
  const held = await pi.talk(agent, null, "Hi.", () => undefined);
  await held.ended;
  expect(await pi.state(held.ref)).toBe("idle");
  // The shell waits for its child: the holder is not Life's own direct child and inherits its pipes.
  const holder = runtimeFakeCommand(
    'console.log(process.pid + " ready"); process.stdin.resume();'
  );
  const launcher = Bun.spawn(
    [
      "bash",
      "-c",
      `exec 3<&0; (exec -a "pi --session ${held.ref}" ${holder.map((arg) => JSON.stringify(arg)).join(" ")} <&3) & wait`,
    ],
    { stderr: "inherit", stdin: "pipe", stdout: "pipe" }
  );
  const output = launcher.stdout.getReader();
  let pid: number | undefined;
  try {
    const ready = await output.read();
    const line = new TextDecoder().decode(ready.value);
    expect(line).toMatch(HOLDER_READY);
    pid = Number(line.split(" ")[0]);
    expect(await pi.state(held.ref)).toBe("running");
    await expect(pi.send(agent, held.ref, "A wake.")).rejects.toThrow();
  } finally {
    if (pid) {
      process.kill(pid, "SIGTERM");
    }
    launcher.stdin.end();
    expect((await output.read()).done).toBe(true);
    await launcher.exited;
    await pi.stop(held.ref);
  }
  expect(await pi.state(held.ref)).toBe("idle");
});

test("a prompt pi takes as a command ends its turn at once", async () => {
  const run = await piRuntime(row, TEST_LAUNCH_WITHIN_MS).start(
    agent,
    "/life-desk"
  );
  expect(await run.ended).toEqual({
    ok: false,
    why: "pi handled the prompt as a command",
  });
});

test("pi runs its one model by the desk's word, and refuses another", async () => {
  const pi = piRuntime(row, TEST_LAUNCH_WITHIN_MS);
  expect(
    (await (await pi.start({ ...agent, model: "flash" }, "Hi.")).ended).ok
  ).toBe(true);
  await expect(pi.start({ ...agent, model: "opus" }, "Hi.")).rejects.toThrow(
    "one model"
  );
});
