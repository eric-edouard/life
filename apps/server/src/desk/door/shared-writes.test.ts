import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest } from "../../core/hash";
import {
  readMessagingSignals,
  readSettings,
  setSettings,
} from "../../core/settings";
import type { Caller } from "../../host/http/mcp-tool";
import { CHANGE_REGISTERED_AGENT } from "../../host/http/tools/agent-tools";
import { CHANGE_APPOINTMENT } from "../../host/http/tools/appointment-tools";
import { REQUEST_DECISION } from "../../host/http/tools/decision-tools";
import {
  CHANGE_DIRECTORY_ENTRY,
  CHANGE_SETTING,
  CORRECT_MEMORY,
  DELETE_FROM_MEMORY,
  TELL_LIFE,
} from "../../host/http/tools/his-word-tools";
import { wholeTextOf } from "../../host/http/tools/shared-write";
import { CHANGE_TODO_ITEM } from "../../host/http/tools/todo-list-tools";
import { TYPED_ONLY_REFUSAL } from "../../memory/decisions/decision-request";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { register } from "../assignments/assignment-writes";
import { type Desk, openDesk } from "../store/desk-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { doorToolsOf } from "../test-support/test-desk";
import { doorCallerOf } from "./door-caller";

// The nine writes the connector and the door share (one definition each, `host/http/tools/shared-write.ts`): what each
// surface lists for them, name, description, schema and annotations, pinned as a digest of its `tools/list` entry. A
// digest changes only with a deliberate change of what a client reads: update it in that change's PR. Each has one text
// (`says`): the connector's line, and at the door its role line then its whole text.

const SHARED_WRITES: Record<string, Record<"connector" | "door", string>> = {
  change_appointment: {
    connector: "f2c466855ae7af4a",
    door: "595b3d331838b52f",
  },
  change_directory_entry: {
    connector: "e74e1e7beb6589f3",
    door: "5a9879b99b277958",
  },
  change_registered_agent: {
    connector: "4ce9586a5ce4d30b",
    door: "7ac50ea50cc7c559",
  },
  change_setting: { connector: "47f262511cdd5fb2", door: "7e855f698cb51df6" },
  change_todo_item: { connector: "2288cfbbbba46acf", door: "268cecdd2a8f186a" },
  correct_memory: { connector: "5b3d70c7bc2fa59b", door: "e5a11272f086b93a" },
  delete_from_memory: {
    connector: "707b5e36b924e1dc",
    door: "2f9c6180c8e8ad48",
  },
  request_decision: { connector: "0bb9de2e2cc8f2a8", door: "0dcc0a8d9b95f40e" },
  tell_life: { connector: "8c1d8aa5ce2f9953", door: "3c34af3fbe1b025e" },
};

const dir = mkdtempSync(join(tmpdir(), "life-shared-writes-"));
const desk: Desk = {
  db: openDesk(join(dir, "desk.sqlite")),
  runtimes: { fake: fakeRuntime().runtime },
};

type Listed = { description: string; name: string }[];

/** The main session's door, which lists all nine (one main session per desk: made once). */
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

test("messaging-switches-off-the-door: change_setting's `messaging` is refused at the door and to any app but his phone; his phone's is taken", async () => {
  const on = { messaging: { readReceipts: { whatsapp: true } } };
  const door = doorCallerOf(
    desk,
    { role: "main" } as never,
    {} as never,
    undefined,
    {} as Caller
  );
  for (const caller of [door, settingCaller(false)]) {
    expect(() =>
      CHANGE_SETTING.run({ ...on, said: "Turn on read receipts" }, caller)
    ).toThrow("Not done: turn this on in Settings → Messaging.");
  }
  expect(readSettings().messaging).toBeUndefined();
  try {
    const now = (await CHANGE_SETTING.run(on, settingCaller(true))) as {
      messaging: unknown;
    };
    expect(now.messaging).toEqual({
      readReceipts: { whatsapp: true },
      typing: {},
    });
    expect(readMessagingSignals("whatsapp")).toEqual({
      readReceipts: true,
      typing: false,
    });
  } finally {
    setSettings({ messaging: null });
  }
});

test("face-id-turn-down-confirms: Face ID before Send set off by his words waits on his Face ID on his phone", async () => {
  const answer = (await CHANGE_SETTING.run(
    {
      phone: { key: "face_id_before_send", value: "off" },
      said: "Stop asking Face ID before I send",
    },
    settingCaller(false)
  )) as { phone: string };
  expect(answer.phone).toContain("once he confirms with his Face ID there");
});
