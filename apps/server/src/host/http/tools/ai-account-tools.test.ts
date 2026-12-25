import { afterEach, expect, spyOn, test } from "bun:test";

import { z } from "zod";

import { rowsOf } from "../../../core/jsonl";
import { OwnerChange } from "../../../records/owner-change";
import { rpc, token } from "../../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../../test-data/connector/wire-fixture";
import * as setup from "../../connector/provider-setup-call";
import * as changes from "../../health/owner-changes";
import { OWNER_CHANGES } from "../../health/owner-changes";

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
    name: "change_ai_account",
  });
  const answer = Answer.parse(response.json);
  if ("error" in answer) {
    return { isError: true, text: answer.error.message };
  }
  return {
    isError: answer.result.isError,
    text: answer.result.content[0]?.text ?? "",
  };
};
const phone = () =>
  token({ agent: undefined, client_id: "phone", phone: true });

const USE = {
  act: "use_saved_reset",
  confirmed: true,
  instanceId: "claude_2",
  savedCount: 1,
};
const ALLOW = {
  act: "allow_usage_access",
  confirmed: true,
  instanceId: "claude_2",
};
const usage = {
  checkedAt: "2026-12-22T10:00:00.000Z",
  driver: "claudeAgent",
  instanceId: "claude_2",
  label: "Claude work",
  savedResets: { count: 0 },
  windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 0 }],
};

/** The agent service, made up: no test asks a real account. */
const answering = (reply: setup.ProviderSetupReply) =>
  spyOn(setup, "callProviderSetup").mockResolvedValue(reply);
let door: ReturnType<typeof answering> | undefined;
afterEach(() => door?.mockRestore());

test("ai-account-phone-only: agents, other apps, a phone's name without its proof and an unconfirmed tap ask nothing", async () => {
  door = answering({ json: { usage }, kind: "done" });
  const { confirmed: _yes, ...unconfirmed } = USE;
  const { savedCount: _seen, ...uncounted } = USE;
  for (const [bearer, args] of [
    [await token(), USE],
    [await token({ agent: undefined, client_id: "chat-app" }), USE],
    [await token({ agent: undefined, client_id: "phone" }), USE],
    [await phone(), unconfirmed],
    [await phone(), { ...USE, confirmed: false }],
    [await phone(), uncounted],
    [await phone(), { ...USE, instanceId: "" }],
    [await phone(), { ...ALLOW, act: "sign_out" }],
  ] as const) {
    expect((await call(bearer, args)).isError).toBe(true);
  }
  expect(door).not.toHaveBeenCalled();
});

test("his phone's confirmed tap asks once, on the one account, and answers its fresh usage", async () => {
  door = answering({ json: { usage }, kind: "done" });
  const used = await call(await phone(), USE);
  expect(used.isError).toBe(false);
  expectWire("change_ai_account", JSON.parse(used.text));
  expect(JSON.parse(used.text)).toEqual({ result: "done", usage });
  expect(await call(await phone(), ALLOW)).toMatchObject({ isError: false });
  expect(door.mock.calls.map(([body]): unknown => JSON.parse(body))).toEqual([
    {
      confirmed: true,
      instanceId: "claude_2",
      op: "use-saved-reset",
      savedCount: 1,
    },
    { confirmed: true, instanceId: "claude_2", op: "allow-usage-access" },
  ]);
  expect(rowsOf(OWNER_CHANGES, OwnerChange).slice(-2)).toMatchObject([
    { act: "host", ref: "ai-account:claude_2", what: "used a saved reset" },
    { what: "allowed usage access" },
  ]);
});

test("a refusal says why; a lost answer is unsure, never failed; another account's usage is never shown", async () => {
  door = answering({ kind: "refused", why: "No saved reset left." });
  const refused = await call(await phone(), USE);
  expect(refused).toMatchObject({ isError: true });
  expect(refused.text).toContain("No saved reset left.");
  door.mockRestore();

  door = answering({ kind: "lost", why: "The operation timed out." });
  const lost = await call(await phone(), USE);
  expect(lost.isError).toBe(false);
  expectWire("change_ai_account_unsure", JSON.parse(lost.text));
  expect(JSON.parse(lost.text)).toEqual({
    note: "Your saved reset may have been used. Check this account's usage before trying again.",
    result: "unsure",
  });
  expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)?.what).toBe(
    "may have used a saved reset"
  );
  expect(door).toHaveBeenCalledTimes(1);
  door.mockRestore();

  door = answering({
    json: { usage: { ...usage, instanceId: "claudeAgent" } },
    kind: "done",
  });
  expect(JSON.parse((await call(await phone(), USE)).text)).toEqual({
    result: "done",
  });
});

test("a used reset is still done when its owner change can't be written", async () => {
  door = answering({ json: { usage }, kind: "done" });
  const record = spyOn(changes, "recordOwnerChange").mockImplementation(() => {
    throw new Error("disk full");
  });
  const used = await call(await phone(), USE);
  expect(record).toHaveBeenCalledTimes(1);
  record.mockRestore();
  expect(used.isError).toBe(false);
  expect(JSON.parse(used.text)).toEqual({ result: "done", usage });
});

test("turning on asks T3 to enable its OpenRouter instance, and no other", async () => {
  door = answering({ json: [], kind: "done" });
  const on = { act: "turn_on", confirmed: true, instanceId: "pi" };
  expect((await call(await phone(), { ...on, instanceId: "x" })).isError).toBe(
    true
  );
  expect(door).not.toHaveBeenCalled();
  const done = await call(await phone(), on);
  expect(JSON.parse(done.text)).toEqual({ result: "done" });
  expect(door.mock.calls.map(([body]): unknown => JSON.parse(body))).toEqual([
    { instanceId: "pi", op: "enable" },
  ]);
  expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)?.what).toBe(
    "turned on an AI account"
  );
});
