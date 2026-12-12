import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest } from "../../core/hash";
import { rowsOf } from "../../core/jsonl";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as platform from "../../core/platform";
import { readMessagingSignals, setSettings } from "../../core/settings";
import type { Caller } from "../../host/connector/tool-call";
import { descriptionOf, saysOf } from "../../host/http/mcp-tool";
import { CHANGE_CHAT_MARKS } from "../../host/http/tools/messaging-tools";
import { CHANGE_SETTING } from "../../host/http/tools/setting-tools";
import { SHARED_WRITES as SHARED } from "../../host/http/tools/shared-writes";
import {
  CHAT_MARKS,
  CHAT_READ_THROUGH,
  readChatMarks,
} from "../../host/messaging/chat-marks";
import { OWNER_CHANGES } from "../../host/settings/owner-changes";
import { TYPED_ONLY_REFUSAL } from "../../memory/owner-requests/request-submission";
import { OwnerChange } from "../../records/owner-change";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { register } from "../assignments/assignment-writes";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import {
  fetchAtReadsOf,
  listAgentTools,
  seeding,
} from "../test-support/test-agent-service";
import { agentToolCallerOf } from "./agent-tool-caller";

// The fourteen writes the connector and the agent tool server share (one definition each, `host/http/tools/shared-write.ts`): what each
// surface lists for them, name, description, schema and annotations, pinned as a digest of its `tools/list` entry. A
// digest changes only with a deliberate change of what a client reads: update it in that change's PR. Each has one text
// (`says`): the connector's line, and through the agent tool server its role line then that line, or its whole text to an agent with no
// reads beside its agent tool server.

const DIGESTS: Record<string, Record<"connector" | "agentTool", string>> = {
  remove_or_restore_life_appointment: {
    connector: "defbab0da31fcf53",
    agentTool: "560b6af4b0ad5aa9",
  },
  change_local_chat_state: {
    connector: "e1f5f5bc4324bbad",
    agentTool: "562be4357237bc66",
  },
  change_design: {
    connector: "371eb2a55cb5fbab",
    agentTool: "ffb574d4a6b73047",
  },
  change_directory_entry: {
    connector: "7e4da3841166e1ff",
    agentTool: "17a71724883ee531",
  },
  change_registered_agent: {
    connector: "dbf451932c56595b",
    agentTool: "d04ed4aa3afecc4b",
  },
  change_setting: {
    connector: "8ae3b6b4cb94aeab",
    agentTool: "44dffa406987b16b",
  },
  change_todo_item: {
    connector: "2e1826c58bd6e3c0",
    agentTool: "698d753a6b9d21c9",
  },
  correct_memory: {
    connector: "02282b86d0b724fa",
    agentTool: "9e68f18c5076c013",
  },
  delete_from_memory: {
    connector: "f5c3224766a79d7c",
    agentTool: "7e06a0087b8d8ff0",
  },
  open_mac_setup_step: {
    connector: "46c5c01237d45895",
    agentTool: "a6214bf933ad8304",
  },
  apply_owner_instruction: {
    connector: "d74589954daa5977",
    agentTool: "1811e3cbafcc6d61",
  },
  submit_request_for_owner: {
    connector: "1000b93d88d9619a",
    agentTool: "b6bcfbf6aa369f1c",
  },
  revoke_paired_app: {
    connector: "718c7d3092860c8c",
    agentTool: "909af9aa46aaa20e",
  },
  save_owner_words_to_memory: {
    connector: "e35601b97390c331",
    agentTool: "ba05fc4142d6bfca",
  },
};

const dir = mkdtempSync(join(tmpdir(), "life-shared-writes-"));
const agentService: AgentService = {
  db: openAgentServiceStore(join(dir, "desk.sqlite")),
  runtimes: { fake: fakeRuntime().runtime },
};

type Listed = { description: string; name: string }[];

/** The main session's agent tool server, which lists all fourteen (one main session per agent service: made once). */
const main = register(agentService, {
  brief: "Test brief",
  folder: dir,
  runtime: "fake",
});
seeding(agentService.db).run("update agent set role = 'main' where id = ?", [
  main,
]);
const mainSessionTools = () => listAgentTools(agentService, main);

const digestsOf = (tools: Listed) =>
  Object.fromEntries(
    tools
      .filter((t) => t.name in DIGESTS)
      .map((t) => [t.name, digest("sha256", JSON.stringify(t), 16)])
  );

test("each shared write lists exactly as before on the connector and through the agent tool server", async () => {
  const { json } = await rpc(await token(), "tools/list");
  const connector = digestsOf(json.result.tools);
  // His own Life's main session: the reads beside its agent tool server (`isReadingViaAgentTools`).
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  const agentTool = digestsOf(await mainSessionTools());
  own.mockRestore();
  expect(
    Object.fromEntries(
      Object.keys(DIGESTS).map((name) => [
        name,
        { connector: connector[name], agentTool: agentTool[name] },
      ])
    )
  ).toEqual(DIGESTS);
});

test("each shared write has one text: the connector shows its line, the agent tool server its role line then the same, or its whole text with no reads beside it", async () => {
  const { json } = await rpc(await token(), "tools/list");
  const connector: Listed = json.result.tools;
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  const agentTool: Listed = await mainSessionTools();
  own.mockReturnValue(false);
  const noReads: Listed = await mainSessionTools();
  own.mockRestore();
  const said = (tools: Listed, name: string) =>
    tools.find((t) => t.name === name)?.description;
  const mainOnly =
    "The main session only, on his words (`said`, his own words of this ask, verbatim): ";
  const mainOrCaretaker =
    "The main session, on his words (`said`, his own words of this ask, verbatim), or the caretaker, on his complaint's (`said`, the words of a complaint it is fixing, verbatim): ";
  for (const w of SHARED) {
    const [line, page] = saysOf(w.says);
    const role =
      { "caretaker,main": mainOrCaretaker, main: mainOnly }[
        [...w.allowedAgentRoles].sort().join()
      ] ?? "";
    expect([w.name, said(connector, w.name)]).toEqual([
      w.name,
      descriptionOf(w.name, line, page !== undefined, w.isHisOnly),
    ]);
    expect([w.name, said(agentTool, w.name)]).toEqual([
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
test("the agent tool server's submit_request_for_owner shows no `typed`, and its caller refuses one forced in", async () => {
  const listed = (await mainSessionTools()).find(
    (t) => t.name === "submit_request_for_owner"
  ) as unknown as { inputSchema: { properties: object } };
  expect(listed.inputSchema.properties).not.toHaveProperty("typed");
  const caller = agentToolCallerOf(
    agentService,
    { role: "main" } as never,
    {} as never,
    undefined,
    {} as Caller
  );
  await expect(
    caller.submitRequestForOwner({
      typed: { draft: { channel: "whatsapp", text: "Hi", to: "Mai" } },
    })
  ).rejects.toThrow(TYPED_ONLY_REFUSAL);
});

/** A caller of `change_setting` as each surface builds it: the agent tool server's main session, a plain app on his token, his phone. */
const settingCaller = (isHisPhone: boolean) =>
  ({
    acted: () => undefined,
    hisWords: (said?: string) => said ?? "",
    isHisPhone,
    isSpoken: () => false,
  }) as never;

test("messaging-switches-off-the-door: change_setting's `messaging` keys are refused through the agent tool server and to any app but his phone; his phone's are taken", async () => {
  const on = {
    changes: [{ key: "messaging.readReceipts", value: { whatsapp: true } }],
  };
  const agentTool = agentToolCallerOf(
    agentService,
    { role: "main" } as never,
    {} as never,
    undefined,
    {} as Caller
  );
  // The agent tool server is refused before the gate (his words of no ask); any app but his phone, by the gate's `phone` rule.
  await expect(
    CHANGE_SETTING.run({ ...on, said: "Turn on read receipts" }, agentTool)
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
test("chat-marks-his-words: the agent tool server's change_local_chat_state writes on his words and refuses words of no ask", async () => {
  const quiet = { notify: "quiet" as const, person: "person:mai" };
  const agentTool = agentToolCallerOf(
    agentService,
    { role: "main" } as never,
    {} as never,
    undefined,
    {} as Caller
  );
  await expect(
    CHANGE_CHAT_MARKS.run({ ...quiet, said: "Make Mai quiet" }, agentTool)
  ).rejects.toThrow("Not done");
  const acted: unknown[] = [];
  const askLife = {
    acted: (a: unknown) => acted.push(a),
    byOf: (said?: string) => ({ from: "spoken", said: said ?? "" }),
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

/** What `fetch(ref)` answers on agent `id`'s reads beside its agent tool server, in his own Life. */
async function fetchAtReads(id: string, ref: string) {
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  try {
    return await fetchAtReadsOf(agentService, id, ref);
  } finally {
    own.mockRestore();
  }
}

test("the reads beside an agent tool server open the tool pages of the shared writes its role holds, and name them on a miss", async () => {
  const page = saysOf(CHANGE_SETTING.says)[1] ?? "";
  expect(await fetchAtReads(main, "ask/change_setting")).toContain(
    page.slice(0, 80)
  );
  const worker = register(agentService, {
    brief: "Test brief: a made-up worker",
    folder: dir,
    runtime: "fake",
  });
  const missed = await fetchAtReads(worker, "ask/change_setting");
  expect(missed).toContain("no page ask/change_setting");
  expect(missed).toContain("ask/submit_request_for_owner");
  expect(missed).not.toContain("ask/correct_memory");
});
