import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rowsOf } from "../../core/files";
import { digest } from "../../core/hash";
import { OWNER_CHANGES, OwnerChange } from "../../core/owner-changes";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as platform from "../../core/platform";
import { readMessagingSignals, setSettings } from "../../core/settings";
import {
  CHAT_MARKS,
  CHAT_READ_THROUGH,
  readChatMarks,
} from "../../host/chat-marks";
import type { Caller } from "../../host/http/mcp-tool";
import { descriptionOf, saysOf } from "../../host/http/mcp-tool";
import { CHANGE_CHAT_MARKS } from "../../host/http/tools/messaging-tools";
import { CHANGE_SETTING } from "../../host/http/tools/setting-tools";
import { TYPED_ONLY_REFUSAL } from "../../memory/decisions/decision-request";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { register } from "../assignments/assignment-writes";
import { type Desk, openDesk } from "../store/desk-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { doorToolsOf, fetchAtReadsOf } from "../test-support/test-desk";
import { doorCallerOf } from "./door-caller";
import { SHARED_AT_DOOR } from "./door-mcp";

// The fourteen writes the connector and the door share (one definition each, `host/http/tools/shared-write.ts`): what each
// surface lists for them, name, description, schema and annotations, pinned as a digest of its `tools/list` entry. A
// digest changes only with a deliberate change of what a client reads: update it in that change's PR. Each has one text
// (`says`): the connector's line, and at the door its role line then that line, or its whole text to an agent with no
// reads beside its door.

const SHARED_WRITES: Record<string, Record<"connector" | "door", string>> = {
  change_appointment: {
    connector: "2e85b8a9f4f31bcc",
    door: "595b3d331838b52f",
  },
  change_chat_marks: {
    connector: "7135f30822482ce0",
    door: "1f7fd9b55290aa30",
  },
  change_design: { connector: "911f0b71d9f6aae5", door: "be2e5e7fead8cf33" },
  change_directory_entry: {
    connector: "cf616ed8fbbb7e99",
    door: "2cbc32e40d2943f7",
  },
  change_registered_agent: {
    connector: "2556aabf2d24dd86",
    door: "7f3e2f601877f449",
  },
  change_setting: { connector: "f418d62f22b76cc6", door: "51fe90ade2953e2c" },
  change_todo_item: { connector: "2288cfbbbba46acf", door: "268cecdd2a8f186a" },
  correct_memory: { connector: "2235ca39896644ef", door: "958cbe93c9a35757" },
  delete_from_memory: {
    connector: "f5c3224766a79d7c",
    door: "4e098fa1bc100a33",
  },
  open_mac_step: { connector: "efb29016e12eae2e", door: "ca9b47336d3c2724" },
  record_instruction: {
    connector: "090e285b20da9d71",
    door: "cc5747ecf6142279",
  },
  request_decision: { connector: "1517424dc143684c", door: "3a6f95f7f103f242" },
  revoke_paired_app: {
    connector: "414d9233d88c2af8",
    door: "299b0377b8792838",
  },
  tell_life: { connector: "b36c060eca4a3e53", door: "34c069023f6c1598" },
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
  // His own Life's main session: the reads beside its door (`isReadingAtDoor`).
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  const door = digestsOf(await mainDoorTools());
  own.mockRestore();
  expect(
    Object.fromEntries(
      Object.keys(SHARED_WRITES).map((name) => [
        name,
        { connector: connector[name], door: door[name] },
      ])
    )
  ).toEqual(SHARED_WRITES);
});

test("each shared write has one text: the connector shows its line, the door its role line then the same, or its whole text with no reads beside it", async () => {
  const { json } = await rpc(await token(), "tools/list");
  const connector: Listed = json.result.tools;
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  const door: Listed = await mainDoorTools();
  own.mockReturnValue(false);
  const noReads: Listed = await mainDoorTools();
  own.mockRestore();
  const said = (tools: Listed, name: string) =>
    tools.find((t) => t.name === name)?.description;
  const mainOnly =
    "The main session only, on his words (`said`, his own words of this ask, verbatim): ";
  const mainOrCaretaker =
    "The main session, on his words (`said`, his own words of this ask, verbatim), or the caretaker, on his complaint's (`said`, the words of a complaint it is fixing, verbatim): ";
  for (const w of SHARED_AT_DOOR) {
    const [line, page] = saysOf(w.says);
    const role =
      { "caretaker,main": mainOrCaretaker, main: mainOnly }[
        [...w.doorRoles].sort().join()
      ] ?? "";
    expect([w.name, said(connector, w.name)]).toEqual([
      w.name,
      descriptionOf(w.name, line, page !== undefined, w.isHisOnly),
    ]);
    expect([w.name, said(door, w.name)]).toEqual([
      w.name,
      descriptionOf(w.name, `${role}${line}`, page !== undefined),
    ]);
    expect([w.name, said(noReads, w.name)]).toEqual([
      w.name,
      `${role}${page ?? line}`,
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
      rowsOf(OWNER_CHANGES, OwnerChange)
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

/** What `fetch(ref)` answers on agent `id`'s reads beside its door, in his own Life. */
async function fetchAtReads(id: string, ref: string) {
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  try {
    return await fetchAtReadsOf(desk, id, ref);
  } finally {
    own.mockRestore();
  }
}

test("the reads beside a door open the tool pages of the shared writes its role holds, and name them on a miss", async () => {
  const page = saysOf(CHANGE_SETTING.says)[1] ?? "";
  expect(await fetchAtReads(main, "ask/change_setting")).toContain(
    page.slice(0, 80)
  );
  const worker = register(desk, {
    brief: "Test brief: a made-up worker",
    folder: dir,
    runtime: "fake",
  });
  const missed = await fetchAtReads(worker, "ask/change_setting");
  expect(missed).toContain("no page ask/change_setting");
  expect(missed).toContain("ask/request_decision");
  expect(missed).not.toContain("ask/correct_memory");
});
