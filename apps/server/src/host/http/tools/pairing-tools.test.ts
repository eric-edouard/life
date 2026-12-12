import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Command } from "commander";
import { rowsOf } from "../../../core/jsonl";
import { SECRETS, writeSecret } from "../../../core/secret";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../../core/settings";
import { readLedger } from "../../../memory/ledger/read-ledger";
import { LEDGER } from "../../../memory/store/memory-paths";
import { OwnerChange } from "../../../records/owner-change";
import { rpc, token } from "../../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../../test-data/connector/wire-fixture";
import { isOwnerWriteOf } from "../../cli";
import { runCommander } from "../../commands/cli-output";
import {
  addPairedAppsSubcommands,
  buildAgentsCommand,
} from "../../commands/grants-command";
import { readPairedApps } from "../../connector/oauth-store";
import { designBasics } from "../../design/design-basics";
import { OWNER_CHANGES } from "../../settings/owner-changes";

// Settings' writes outside the gate through the connector (his token only) and the terminal: a paired app revoked, a
// Mac step opened (refused here for a step off the list: no pane opens in a test), a design basic set. Made-up apps.

const kept = existsSync(SECRETS.oauth)
  ? readFileSync(SECRETS.oauth, "utf8")
  : null;
afterEach(() => {
  if (kept === null) {
    rmSync(SECRETS.oauth, { force: true });
  } else {
    writeSecret("oauth", kept);
  }
});

/** Two made-up apps paired: an old phone and a chat app. */
const pairTwo = () =>
  writeSecret(
    "oauth",
    JSON.stringify({
      clients: {
        "chat-app": {
          name: "Test Chat",
          redirects: ["https://claude.ai/api/mcp/auth_callback"],
        },
        "old-phone": {
          name: "Life for iPhone",
          phoneIds: ["id-1"],
          redirects: ["life://oauth"],
        },
      },
      phoneIds: ["id-1"],
      refresh: {},
    })
  );

const his = () => token({ agent: undefined, client_id: "phone", phone: true });
const call = async (bearer: string, name: string, args: object) => {
  const { json } = await rpc(bearer, "tools/call", { arguments: args, name });
  return {
    isError: json.result.isError as boolean,
    text: json.result.content[0].text as string,
  };
};

test('his tap revokes a paired app only after his "Are you sure?"; an agent\'s token is refused all three writes', async () => {
  pairTwo();
  const unsure = await call(await his(), "revoke_paired_app", {
    client: "old-phone",
  });
  expect(unsure).toMatchObject({
    isError: true,
    text: expect.stringContaining("Are you sure?"),
  });
  const agentCalls = [
    ["revoke_paired_app", { client: "old-phone", confirmed: true }],
    ["open_mac_setup_step", { step: "ai" }],
    ["change_design", { change: { kind: "undo" } }],
    ["change_design", { change: { kind: "resetAll" } }],
  ] as const;
  const refused = await Promise.all(
    agentCalls.map(async ([name, args]) => [
      name,
      (await call(await token(), name, args)).isError,
    ])
  );
  expect(refused).toEqual(agentCalls.map(([name]) => [name, true]));
  expect(
    readPairedApps()
      .map((a) => a.client)
      .toSorted()
  ).toEqual(["chat-app", "old-phone"]);
  const revoked = await call(await his(), "revoke_paired_app", {
    client: "old-phone",
    confirmed: true,
  });
  expectWire("revoke_paired_app", JSON.parse(revoked.text));
  expect(JSON.parse(revoked.text)).toEqual({
    client: "old-phone",
    name: "Life for iPhone",
    revoked: true,
  });
  expect(readPairedApps().map((a) => a.client)).toEqual(["chat-app"]);
  expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)).toMatchObject({
    act: "paired-app",
    from: "tap",
    ref: "old-phone",
  });
});

test("a Mac step off the list is refused naming the steps; a design basic is set by his tap", async () => {
  const off = await call(await his(), "open_mac_setup_step", {
    step: "password",
  });
  expect(off).toMatchObject({
    isError: true,
    text: expect.stringContaining("no Mac step `password`"),
  });
  const [name, basic] = Object.entries(designBasics)[0] ?? [];
  const set = await call(await his(), "change_design", {
    change: { kind: "set", name, value: basic?.default },
  });
  expect(set.isError).toBe(false);
  expectWire("change_design", JSON.parse(set.text), true);
  expect(JSON.parse(set.text).basics[name ?? ""]).toBe(basic?.default);
  // designResetAllIsOneUndo: owner tap resets multiple changed basics in one connector call, undone in one step.
  const firstSet = await call(await his(), "change_design", {
    change: { kind: "set", name: "answer.body.size", value: "23" },
  });
  expect(firstSet.isError).toBe(false);
  const reset = await call(await his(), "change_design", {
    change: { kind: "resetAll" },
  });
  expect(reset.isError).toBe(false);
  expect(JSON.parse(reset.text).basics["answer.body.size"]).toBe(
    designBasics["answer.body.size"]?.default
  );
  const undone = await call(await his(), "change_design", {
    change: { kind: "undo" },
  });
  expect(undone.isError).toBe(false);
  expect(JSON.parse(undone.text).basics["answer.body.size"]).toBe("23");
  await call(await his(), "change_design", { change: { kind: "undo" } });
});

test("the terminal revokes only with his words and --yes, and a registered agent never runs it", async () => {
  pairTwo();
  const err = spyOn(console, "error").mockImplementation(() => undefined);
  const out = spyOn(console, "log").mockImplementation(() => undefined);
  const runPair = (args: string[]) =>
    runCommander(
      (slot) => addPairedAppsSubcommands(new Command("pair"), slot),
      args
    );
  try {
    expect(
      await runPair(["revoke", "chat-app", "--said", "revoke the chat app"])
    ).toBe(2);
    expect(
      await runPair([
        "revoke",
        "chat-app",
        "--said",
        "revoke the chat app",
        "--yes",
      ])
    ).toBe(0);
  } finally {
    err.mockRestore();
    out.mockRestore();
  }
  expect(readPairedApps().map((a) => a.client)).toEqual(["old-phone"]);
  expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)).toMatchObject({
    allowedBy: "revoke the chat app",
    from: "terminal",
  });
  for (const [command, verb] of [
    ["pair", "revoke"],
    ["agents", "change"],
    ["send-guard", "repos"],
    ["settings", "mac-step"],
  ] as const) {
    expect([command, isOwnerWriteOf(command, verb)]).toEqual([command, true]);
  }
  // All pairing verbs are owner-only; registered agents already have their existing agent tool server.
  expect(isOwnerWriteOf("pair", "list")).toBe(true);
});

test("agents-cli-terminal-via: bun life agents change records session/terminal as its ledger source instead of connector/chat", async () => {
  const beforeSettings = readSettings();
  const hadLedger = existsSync(LEDGER) ? readFileSync(LEDGER, "utf8") : null;
  setSettings({ desk: { runtimes: {} } });
  const out = spyOn(console, "log").mockImplementation(() => undefined);
  const err = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const code = await runCommander(buildAgentsCommand, [
      "change",
      JSON.stringify({ action: "hand_over", agent: "agt_1", runtime: "pi" }),
      "--said",
      "move that agent to pi",
    ]);
    expect(code).toBe(0);
    const entry = readLedger().at(-1);
    expect(entry).toMatchObject({
      kind: "ask",
      via: "session",
      why: "asked in the terminal",
    });
    expect(entry?.instruction?.ref).toStartWith("session:");
    expect(entry?.instruction?.quote).toBe("move that agent to pi");
  } finally {
    out.mockRestore();
    err.mockRestore();
    writeSettings(SETTINGS, beforeSettings);

    if (hadLedger === null) {
      rmSync(LEDGER, { force: true });
    } else {
      writeFileSync(LEDGER, hadLedger);
    }
  }
});

test("settings-non-phone-cannot-confirm: external owner tokens cannot spoof revocation, design or Mac-step taps", async () => {
  pairTwo();
  const external = await token({ agent: undefined, client_id: "phone" });
  for (const [name, args] of [
    ["revoke_paired_app", { client: "old-phone", confirmed: true }],
    [
      "revoke_paired_app",
      { client: "old-phone", confirmed: true, said: "revoke it" },
    ],
    ["revoke_paired_app", { client: "old-phone", said: "revoke it" }],
    ["change_design", { change: { kind: "undo" } }],
    ["open_mac_setup_step", { step: "pair" }],
  ] as const) {
    // biome-ignore lint/performance/noAwaitInLoops: rejected writes share the same grants and design store
    expect((await call(external, name, args)).isError).toBe(true);
  }
  expect(readPairedApps().some((app) => app.client === "old-phone")).toBe(true);
});
