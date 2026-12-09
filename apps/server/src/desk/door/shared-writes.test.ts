import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest } from "../../core/hash";
import { OWNER_CHANGES, readOwnerChanges } from "../../core/owner-changes";
import { readMessagingSignals, setSettings } from "../../core/settings";
import {
  CHAT_MARKS,
  CHAT_READ_THROUGH,
  readChatMarks,
} from "../../host/chat-marks";
import type { Caller } from "../../host/http/mcp-tool";
import { CHANGE_REGISTERED_AGENT } from "../../host/http/tools/agent-tools";
import { CHANGE_APPOINTMENT } from "../../host/http/tools/appointment-tools";
import { REQUEST_DECISION } from "../../host/http/tools/decision-tools";
import { CHANGE_DESIGN } from "../../host/http/tools/design-tools";
import {
  CHANGE_DIRECTORY_ENTRY,
  CORRECT_MEMORY,
  DELETE_FROM_MEMORY,
  TELL_LIFE,
} from "../../host/http/tools/his-word-tools";
import { RECORD_INSTRUCTION } from "../../host/http/tools/instruction-tools";
import { CHANGE_CHAT_MARKS } from "../../host/http/tools/messaging-tools";
import {
  OPEN_MAC_STEP,
  REVOKE_PAIRED_APP,
} from "../../host/http/tools/mac-and-app-tools";
import { CHANGE_SETTING } from "../../host/http/tools/setting-tools";
import { wholeTextOf } from "../../host/http/tools/shared-write";
import { CHANGE_TODO_ITEM } from "../../host/http/tools/todo-list-tools";
import { TYPED_ONLY_REFUSAL } from "../../memory/decisions/decision-request";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { register } from "../assignments/assignment-writes";
import { type Desk, openDesk } from "../store/desk-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { doorToolsOf } from "../test-support/test-desk";
import { doorCallerOf } from "./door-caller";

// The fourteen writes the connector and the door share (one definition each, `host/http/tools/shared-write.ts`): what each
// surface lists for them, name, description, schema and annotations, pinned as a digest of its `tools/list` entry. A
// digest changes only with a deliberate change of what a client reads: update it in that change's PR. Each has one text
// (`says`): the connector's line, and at the door its role line then its whole text.

const SHARED_WRITES: Record<string, Record<"connector" | "door", string>> = {
  change_appointment: {
    connector: "f2c466855ae7af4a",
    door: "595b3d331838b52f",
  },
  change_chat_marks: {
    connector: "7ee9a2e9fcaae598",
    door: "b22b88e4ea3429e5",
  },
  change_design: { connector: "11e3fa80267ce1f1", door: "451b6a343e3b9368" },
  change_directory_entry: {
    connector: "80c6a53f639f888a",
    door: "986b544310764be9",
  },
  change_registered_agent: {
    connector: "578461b992ea90e9",
    door: "6f87f2f980f28f53",
  },
  change_setting: { connector: "132d9ff282b83933", door: "4afb790acb76cbdd" },
  change_todo_item: { connector: "2288cfbbbba46acf", door: "268cecdd2a8f186a" },
  correct_memory: { connector: "5b3d70c7bc2fa59b", door: "e5a11272f086b93a" },
  delete_from_memory: {
    connector: "29b2af3700d38aa7",
    door: "62eea15d35112484",
  },
  open_mac_step: { connector: "b2a0a51e745d7b2b", door: "a2b14d25b7c19cce" },
  record_instruction: {
    connector: "bc70ce9a6889a959",
    door: "2435cee1394211ab",
  },
  request_decision: { connector: "5704d048d0276928", door: "22246d0ae5078a80" },
  request_decision: { connector: "973adf4a25b0338a", door: "026ffd69b44b06a8" },
  revoke_paired_app: {
    connector: "3f7f5cfe043806e6",
    door: "4d1c98db381f2333",
  },
  tell_life: { connector: "8c1d8aa5ce2f9953", door: "3c34af3fbe1b025e" },
};

const dir = mkdtempSync(join(tmpdir(), "life-shared-writes-"));
const desk: Desk = {
  db: openDesk(join(dir, "desk.sqlite")),
  runtimes: { fake: fakeRuntime().runtime },
};

type Listed = { description: string; name: string }[];

/** The main session's door, which lists all fourteen (one main session per desk: made once). */
const main = register(desk, {
  brief: "Test brief",
  folder: dir,
  runtime: "fake",
});
desk.db.run("update agent set role = 'main' where id = ?", [main]);
const mainDoorTools = () => doorToolsOf(desk, main);

const digestsOf = (tools: Listed) =>
  Object.fromEntries(
    tools
      .filter((t) => t.name in SHARED_WRITES)
      .map((t) => [t.name, digest("sha256", JSON.stringify(t), 16)])
  );

test("each shared write lists exactly as before on the connector and at the door", async () => {
  const { json } = await rpc(await token(), "tools/list");
  const connector = digestsOf(json.result.tools);
  const door = digestsOf(await mainDoorTools());
  expect(
    Object.fromEntries(
      Object.keys(SHARED_WRITES).map((name) => [
        name,
        { connector: connector[name], door: door[name] },
      ])
    )
  ).toEqual(SHARED_WRITES);
});

test("each shared write has one text: the connector shows its line, the door its role line then its whole text", async () => {
  const { json } = await rpc(await token(), "tools/list");
  const connector: Listed = json.result.tools;
  const door: Listed = await mainDoorTools();
  const said = (tools: Listed, name: string) =>
    tools.find((t) => t.name === name)?.description;
  const mainOnly =
    "The main session only, on his words (`said`, his own words of this ask, verbatim): ";
  const mainOrCaretaker =
    "The main session, on his words (`said`, his own words of this ask, verbatim), or the caretaker, on his complaint's (`said`, the words of a complaint it is fixing, verbatim): ";
  for (const w of [
    REQUEST_DECISION,
    CHANGE_REGISTERED_AGENT,
    CORRECT_MEMORY,
    DELETE_FROM_MEMORY,
    CHANGE_TODO_ITEM,
    CHANGE_APPOINTMENT,
    TELL_LIFE,
    CHANGE_SETTING,
    CHANGE_DIRECTORY_ENTRY,
    RECORD_INSTRUCTION,
    CHANGE_CHAT_MARKS,
    CHANGE_DESIGN,
    OPEN_MAC_STEP,
    REVOKE_PAIRED_APP,
  ]) {
    const line = typeof w.says === "string" ? w.says : w.says[0];
    const role = { "caretaker,main": mainOrCaretaker, main: mainOnly }[
      [...w.doorRoles].sort().join()
    ];
    expect([w.name, said(connector, w.name)]).toEqual([w.name, line]);
    expect([w.name, said(door, w.name)]).toEqual([
      w.name,
      `${role ?? ""}${wholeTextOf(w)}`,
    ]);
  }
});

// typed-card-only-from-his-app: his typed card is his phone's alone, never the main session's, even forced in.
test("the door's request_decision shows no `typed`, and its caller refuses one forced in", async () => {
  const listed = (await mainDoorTools()).find(
    (t) => t.name === "request_decision"
  ) as unknown as { inputSchema: { properties: object } };
  expect(listed.inputSchema.properties).not.toHaveProperty("typed");
  const caller = doorCallerOf(
    desk,
    { role: "main" } as never,
    {} as never,
    undefined,
    {} as Caller
  );
  await expect(
    caller.askCard({
      typed: { draft: { channel: "whatsapp", text: "Hi", to: "Mai" } },
    })
  ).rejects.toThrow(TYPED_ONLY_REFUSAL);
});

/** A caller of `change_setting` as each surface builds it: the door's main session, a plain app on his token, his phone. */
const settingCaller = (isHisPhone: boolean) =>
  ({
    acted: () => undefined,
    hisWords: (said?: string) => said ?? "",
    isHisPhone,
    isSpoken: () => false,
  }) as never;

test("messaging-switches-off-the-door: change_setting's `messaging` keys are refused at the door and to any app but his phone; his phone's are taken", async () => {
  const on = {
    changes: [{ key: "messaging.readReceipts", value: { whatsapp: true } }],
  };
  const door = doorCallerOf(
    desk,
    { role: "main" } as never,
    {} as never,
    undefined,
    {} as Caller
  );
  // The door is refused before the gate (his words of no ask); any app but his phone, by the gate's `phone` rule.
  await expect(
    CHANGE_SETTING.run({ ...on, said: "Turn on read receipts" }, door)
  ).rejects.toThrow("Not done");
  await expect(
    CHANGE_SETTING.run(
      { ...on, said: "Turn on read receipts" },
      settingCaller(false)
    )
  ).rejects.toThrow("changes only on his phone");
  expect(readMessagingSignals("whatsapp").readReceipts).toBe(false);
  try {
    const now = await CHANGE_SETTING.run(on, settingCaller(true));
    expect(now).toEqual([
      {
        default: {},
        key: "messaging.readReceipts",
        value: { whatsapp: true },
      },
    ]);
    // The phone reads its switch's proof from this answer (`ChatSignalsResult`).
    expectWire("change_setting", now);
    expect(readMessagingSignals("whatsapp")).toEqual({
      readReceipts: true,
      typing: false,
    });
  } finally {
    setSettings({ messaging: null });
  }
});

// chat-marks-his-words: Ask Life marks a chat on his words of this ask, never on words he did not say.
test("chat-marks-his-words: the door's change_chat_marks writes on his words and refuses words of no ask", async () => {
  const quiet = { notify: "quiet" as const, person: "person:mai" };
  const door = doorCallerOf(
    desk,
    { role: "main" } as never,
    {} as never,
    undefined,
    {} as Caller
  );
  await expect(
    CHANGE_CHAT_MARKS.run({ ...quiet, said: "Make Mai quiet" }, door)
  ).rejects.toThrow("Not done");
  const acted: unknown[] = [];
  const askLife = {
    acted: (a: unknown) => acted.push(a),
    hisWords: (said?: string) => said ?? "",
    isSpoken: () => true,
    surface: "door",
  } as never;
  try {
    await CHANGE_CHAT_MARKS.run({ ...quiet, said: "Make Mai quiet" }, askLife);
    expect(readChatMarks().people["person:mai"]).toEqual({ notify: "quiet" });
    expect(
      readOwnerChanges()
        .filter((c) => c.act === "chat-marks")
        .map((c) => [c.allowedBy, c.from, c.ref])
    ).toEqual([["Make Mai quiet", "spoken", "person:mai"]]);
    expect(acted).toEqual([{ kind: "done" }]);
  } finally {
    for (const f of [CHAT_MARKS, CHAT_READ_THROUGH, OWNER_CHANGES]) {
      rmSync(f, { force: true });
    }
  }
});
