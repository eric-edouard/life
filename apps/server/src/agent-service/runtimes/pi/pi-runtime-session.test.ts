import { describe, expect, it, setDefaultTimeout, test } from "bun:test";
import { runtimeFakeCommand } from "../../test-support/runtime-fakes";
import {
  TEST_LAUNCH_WITHIN_MS,
  TEST_RUNTIME_TIMEOUT_MS,
} from "../../test-support/test-launch";
import { setupPiRuntime } from "../../test-support/test-pi-runtime";
import type { PiRow } from "./pi-connection";
import { piRuntime } from "./pi-runtime";

setDefaultTimeout(TEST_RUNTIME_TIMEOUT_MS);

const { agent, row } = setupPiRuntime();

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

describe("pi launch constraints", () => {
  it("a prompt pi takes as a command ends its turn at once", async () => {
    const run = await piRuntime(row, TEST_LAUNCH_WITHIN_MS).start(
      agent,
      "/life-desk"
    );
    expect(await run.ended).toEqual({
      ok: false,
      why: "pi handled the prompt as a command",
    });
  });

  it("pi runs its one model by the agent service's word, and refuses another", async () => {
    const pi = piRuntime(row, TEST_LAUNCH_WITHIN_MS);
    expect(
      (await (await pi.start({ ...agent, model: "flash" }, "Hi.")).ended).ok
    ).toBe(true);
    await expect(pi.start({ ...agent, model: "opus" }, "Hi.")).rejects.toThrow(
      "one model"
    );
  });
});
