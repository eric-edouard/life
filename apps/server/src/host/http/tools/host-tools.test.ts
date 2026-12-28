import { afterEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { writeJson } from "../../../core/files";
import { rowsOf } from "../../../core/jsonl";
import { LIFE_STATE_DIR } from "../../../core/paths";
import { OwnerChange } from "../../../records/owner-change";
import { rpc, token } from "../../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../../test-data/connector/wire-fixture";
import { OWNER_CHANGES } from "../../health/owner-changes";
import { hostPlatform } from "../../platform/host-platform";

const Answer = z.union([
  z.object({
    result: z.object({
      content: z.array(z.object({ text: z.string() })),
      isError: z.boolean(),
    }),
  }),
  z.object({ error: z.object({ message: z.string() }) }),
]);
const call = async (bearer: string, args: object) => {
  const response = await rpc(bearer, "tools/call", {
    arguments: args,
    name: "sleep_host",
  });
  const answer = Answer.parse(response.json);
  if ("error" in answer) {
    return { isError: true, text: answer.error.message };
  }
  return {
    isError: answer.result.isError,
    text: answer.result.content[0]?.text,
  };
};

/** The host's power, made up: nothing in a test run ever sleeps or holds the real computer. */
const fake = () => ({
  hold: spyOn(hostPlatform.power, "hold").mockResolvedValue(true),
  read: spyOn(hostPlatform.power, "read").mockResolvedValue({
    battery: 80,
    idleSeconds: 5,
    isGranted: true,
    isHeld: true,
    isHot: false,
    isOnBattery: false,
  }),
  sleepNow: spyOn(hostPlatform.power, "sleepNow").mockResolvedValue(undefined),
});
const KEPT_FILE = join(LIFE_STATE_DIR, "never-sleep.json");

let spies: ReturnType<typeof fake> | undefined;
afterEach(() => {
  for (const spy of Object.values(spies ?? {})) {
    spy.mockRestore();
  }
  rmSync(KEPT_FILE, { force: true });
});

test("sleep-host-phone-only: only his phone's tap with its confirm sleeps the host; agents, other apps and an unconfirmed call never do", async () => {
  writeJson(KEPT_FILE, { held: true });
  spies = fake();
  const refused = [
    [await token(), { confirmed: true }],
    [
      await token({ agent: undefined, client_id: "chat-app" }),
      { confirmed: true },
    ],
    // A token naming the phone's client without the phone's proof is not his phone.
    [
      await token({ agent: undefined, client_id: "phone" }),
      { confirmed: true },
    ],
    [await token({ agent: undefined, client_id: "phone", phone: true }), {}],
  ] as const;
  for (const [bearer, args] of refused) {
    expect((await call(bearer, args)).isError).toBe(true);
  }
  expect(spies.sleepNow).not.toHaveBeenCalled();

  const done = await call(
    await token({ agent: undefined, client_id: "phone", phone: true }),
    { confirmed: true }
  );
  expect(done.isError).toBe(false);
  expectWire("sleep_host", JSON.parse(done.text ?? "null"));
  expect(spies.hold).toHaveBeenCalledWith(false);
  expect(spies.sleepNow).toHaveBeenCalledTimes(1);
  expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)).toMatchObject({
    act: "host",
    allowedBy: "his tap in his app",
    ref: "sleep-now",
  });
});
