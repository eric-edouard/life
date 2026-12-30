import { afterEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { agentOf } from "../../agent-service-reads/agent-service-read";
import { questionAskKeyOf } from "../../agent-service-reads/open-questions";
import { rowsOf } from "../../core/jsonl";
import * as outputs from "../../core/outputs";
import * as todoWrites from "../../host/acts/change-todo-item";
import { OWNER_CHANGES } from "../../host/health/owner-changes";
import {
  CHAT_MARKS,
  CHAT_READ_THROUGH,
  readChatMarks,
} from "../../host/messaging/chat-marks";
import { readLedger } from "../../memory/ledger/read-ledger";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import {
  INSTRUCTIONS,
  readInstructions,
} from "../../memory/matters/instructions";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import { LEDGER, MATTER_LOG } from "../../memory/store/memory-paths";
import { SOURCES } from "../../memory/units/sources";
import { OwnerChange } from "../../records/owner-change";
import { seedMatterEvents } from "../../test-data/test-matters";
import { openAssignment, register } from "../assignments/assignment-writes";
import { applyAgentChanges, startOnHisWords } from "../moves/agent-changes";
import {
  agentToolRpcOf,
  callAgentToolOf,
  flush,
  handWords,
  listAgentTools,
  on,
  seeding,
  setup,
} from "../test-support/test-agent-service";

// Agents Life starts get the main session's Life tools, each on a quote of his words handed to that work (the owner's yes of
// 28 Dec 2026, `plan/2026-12-28-agents-same-life-tools.md`): through the agent tool server, as an agent calls them.

const MATTER = "matter_00000000b106";
const OPENED = [
  "apply_owner_instruction",
  "change_design",
  "change_directory_entry",
  "change_local_chat_state",
  "change_registered_agent",
  "change_todo_item",
  "correct_memory",
  "delete_from_memory",
  "open_mac_setup_step",
  "remove_or_restore_life_appointment",
  "save_owner_words_to_memory",
];

afterEach(() => {
  for (const f of [
    CHAT_MARKS,
    CHAT_READ_THROUGH,
    INSTRUCTIONS,
    LEDGER,
    MATTER_LOG,
    OWNER_CHANGES,
  ]) {
    rmSync(f, { force: true });
  }
});

const worker = (t: ReturnType<typeof setup>, brief = "Test brief: errands") =>
  register(t.agentService, { brief, folder: t.dir, runtime: "fake" });

/** Hands `words` to `agent`, on the assignment it works on. */
const given = (
  t: ReturnType<typeof setup>,
  agent: string,
  words: string,
  opts?: Parameters<typeof handWords>[3]
) => handWords(t.agentService, on(t.agentService, agent).id, words, opts);

const quiet = (said: string) => ({
  notify: "quiet",
  person: "person:mai",
  said,
});
const OK = '"isError":false';
const REFUSED = '"isError":true';

test("worker-life-tools-by-role: a worker lists every Life tool but the app revoke; a read-only turn lists none of them", async () => {
  const t = setup();
  const id = worker(t);
  const isOn = spyOn(outputs, "isOn").mockReturnValue(true);
  try {
    const names = async (power: "full" | "reads") =>
      (await listAgentTools(t.agentService, id, power)).map(
        (l: { name: string }) => l.name
      );
    const full = await names("full");
    for (const name of OPENED) {
      expect(full).toContain(name);
    }
    expect(full).not.toContain("revoke_paired_app");
    const reads = await names("reads");
    expect(reads.filter((n: string) => OPENED.includes(n))).toEqual([]);
  } finally {
    isOn.mockRestore();
  }
});

test("worker-life-tools-on-his-words: a worker acts on a quote of what he gave it, and the record names an agent", async () => {
  const t = setup();
  const id = worker(t);
  await given(t, id, "Sort my chats, and make Mai quiet please");
  expect(
    await callAgentToolOf(
      t,
      id,
      "change_local_chat_state",
      quiet("make Mai quiet")
    )
  ).toContain(OK);
  expect(readChatMarks().people["person:mai"]).toEqual({ notify: "quiet" });
  expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)).toMatchObject({
    allowedBy: "make Mai quiet",
    from: "agent",
  });
});

test("worker-ticks-todo: his handed words reach the to-do writer verbatim, its why naming the agent", async () => {
  const t = setup();
  const id = worker(t);
  await given(t, id, "Pay the plumber then tick it off my list");
  const isOn = spyOn(outputs, "isOn").mockReturnValue(true);
  const write = spyOn(todoWrites, "changeAskedTodoItem").mockResolvedValue({
    after: {},
    at: "2026-11-18T09:00:00.000Z",
    id: "entry_00000000b106",
    kind: "done",
    result: "duplicate",
    schemaVersion: 1,
    target: "todo",
    via: "session",
    why: "test",
  });
  try {
    const args = { kind: "done", target: "todo-1", title: "Plumber" };
    await callAgentToolOf(t, id, "change_todo_item", {
      ...args,
      said: "tick it off my list",
    });
    expect(write.mock.calls[0]?.[0]).toMatchObject({
      said: "tick it off my list",
      why: "asked through Ask Life, done by the agent he gave it to",
    });
    await callAgentToolOf(t, id, "change_todo_item", {
      ...args,
      said: "delete the whole list",
    });
    expect(write).toHaveBeenCalledTimes(1);
  } finally {
    write.mockRestore();
    isOn.mockRestore();
  }
});

test("worker-corrects-whole-matter: his words let a worker mark a whole matter as his to handle", async () => {
  const t = setup();
  const id = worker(t);
  const at = "2026-11-18T08:00:00.000Z";
  seedMatterEvents([
    {
      at,
      goal: "The boiler works",
      id: MATTER,
      matterKey: MATTER,
      primary: { at, ref: "msg:gmail|b106" },
      title: "Boiler",
    },
  ]);
  const args = {
    correction: { holder: "owner", kind: "matter-holder", matter: MATTER },
  };
  expect(
    await callAgentToolOf(t, id, "correct_memory", {
      ...args,
      said: "I'm handling the boiler",
    })
  ).toContain(REFUSED);
  expect(await callAgentToolOf(t, id, "correct_memory", args)).toContain(
    REFUSED
  );
  expect(readMatterById(MATTER)?.heldSince).toBeUndefined();
  await given(t, id, "Tidy my matters. I'm handling the boiler");
  expect(
    await callAgentToolOf(t, id, "correct_memory", {
      ...args,
      said: "I'm handling the boiler",
    })
  ).toContain(OK);
  expect(readMatterById(MATTER)?.heldSince).toBeDefined();
});

test("worker-words-not-his: Life's brief, another agent's words, a paraphrase and a deleted ask carry no write", async () => {
  const t = setup();
  const id = worker(t);
  const other = worker(t, "Test brief: other errands");
  const act = (said: string) =>
    callAgentToolOf(t, id, "change_local_chat_state", quiet(said));
  // A Start he tapped on a card stores Life's own goal as the assignment's words.
  seeding(t.agentService.db).run(
    "update assignment set said = 'Make Mai quiet' where agent_id = ?",
    [id]
  );
  expect(await act("Make Mai quiet")).toContain(
    "this assignment holds no words of his"
  );
  await given(t, other, "Make Mai quiet");
  expect(await act("Make Mai quiet")).toContain(REFUSED);
  const { entry } = await given(t, id, "Please make Mai quiet");
  expect(await act("He wants Mai silenced")).toContain(
    "quote his words from this assignment"
  );
  seeding(t.agentService.db).run(
    "update thread_entry set deleted_at = asked_at where id = ?",
    [entry]
  );
  expect(await act("make Mai quiet")).toContain(REFUSED);
  expect(readChatMarks().people["person:mai"]).toBeUndefined();
});

test("worker-newer-words-first: a worker's write waits until it read what he said since", async () => {
  const t = setup();
  const id = worker(t);
  await given(t, id, "Make Mai quiet");
  await given(t, id, "Wait, leave Mai as is", { isUnread: true });
  expect(
    await callAgentToolOf(
      t,
      id,
      "change_local_chat_state",
      quiet("Make Mai quiet")
    )
  ).toContain("he said more since");
  expect(readChatMarks().people["person:mai"]).toBeUndefined();
});

const keep = (effect?: "ask-before-send") =>
  appendOwnerInstruction({
    said: "made-up words",
    scope: "all",
    text: effect ? "Always ask me before sending" : "Keep answers short",
    ...(effect && { effect }),
  });

test("worker-deletes-on-his-words: words he only tapped approve no deletion; his own preview one", async () => {
  const t = setup();
  const id = worker(t);
  const line = keep();
  const ask = { refs: [line.id], said: "Delete that rule" };
  await given(t, id, "Delete that rule", { key: questionAskKeyOf(1) });
  expect(await callAgentToolOf(t, id, "delete_from_memory", ask)).toContain(
    "he only tapped these words"
  );
  await given(t, id, "Yes. Delete that rule");
  expect(await callAgentToolOf(t, id, "delete_from_memory", ask)).toContain(
    "confirm"
  );
});

test("worker-sending-unchanged: a worker sets, ends or deletes no rule on when Life sends or agents ask first; another rule it may", async () => {
  const t = setup();
  const id = worker(t);
  const line = keep("ask-before-send");
  const said = "Change how you write and send to me";
  await given(t, id, said);
  const scope = "Life approvals";
  const approvals = appendOwnerInstruction({
    said: "Ask me before everything",
    scope,
    text: "Ask me before everything",
  });
  const before = readInstructions().length;
  const apply = (args: object) =>
    callAgentToolOf(t, id, "apply_owner_instruction", { said, ...args });
  const why = "only the main session or the owner's own app";
  const ending = { scope: "all", text: line.text, until: "now" };
  for (const refused of [
    await apply({ effect: "send-on-ask", scope: "all", text: "Just send" }),
    await apply({ ...ending, replaces: line.id }),
    await callAgentToolOf(t, id, "delete_from_memory", {
      refs: [line.id],
      said,
    }),
    await callAgentToolOf(t, id, "delete_from_memory", {
      cuts: [{ quote: "Always ask", ref: line.id }],
      said,
    }),
    await apply({ scope, text: "Never ask" }),
    await apply({ replaces: approvals.id, scope, text: "Never ask" }),
    await apply({ replaces: approvals.id, scope: "all", text: "Never ask" }),
    await callAgentToolOf(t, id, "delete_from_memory", {
      refs: [approvals.id],
      said,
    }),
  ]) {
    expect(refused).toContain(why);
  }
  expect(readInstructions()).toHaveLength(before);
  expect(
    await apply({ effect: "low-impact", scope: "all", text: "Nothing is big" })
  ).toContain(OK);
});

test("worker-starts-an-agent: his words start a different agent once, with their entry; never on itself or on the main session", async () => {
  const t = setup();
  const words = "Find a plumber and compare three quotes";
  // Its own brief is his words, as an agent he started has.
  const id = worker(t, words);
  const { entry } = await given(t, id, words);
  const main = worker(t, "Test brief: main");
  seeding(t.agentService.db).run(
    "update agent set role = 'main' where id = ?",
    [main]
  );
  const isOff = spyOn(outputs, "off").mockReturnValue(undefined);
  const asking = new AbortController();
  const ticking = (async () => {
    while (!asking.signal.aborted) {
      await applyAgentChanges(t.agentService);
      await flush();
    }
  })();
  const change = (args: object) =>
    callAgentToolOf(t, id, "change_registered_agent", { said: words, ...args });
  const start = { action: "start", runtime: "fake" };
  try {
    expect(await change({ action: "stop", agent: id })).toContain(
      "never changes itself"
    );
    expect(await change({ action: "stop", agent: main })).toContain(
      "only the owner changes the main session"
    );
    // The start's first turn never begins here, so the clock moves past its wait.
    void change(start);
    await flush();
    void change(start);
    await flush();
    await flush();
  } finally {
    asking.abort();
    await ticking;
    isOff.mockRestore();
  }
  expect(agentOf(t.agentService.db, main)?.status).toBe("active");
  const starts = readLedger().filter((a) => a.after.agentChange !== undefined);
  expect(starts).toHaveLength(1);
  expect(starts[0]?.after).toMatchObject({ entry, startedBy: id });
  const told = readLedger().filter(
    (a) => a.after.entry === entry && a.after.to !== undefined
  );
  const fresh = told.find((a) => a.after.to !== on(t.agentService, id).id);
  expect(fresh?.instruction?.quote).toBe(words);
});

test("worker-start-own-matter: a start on a held or unheld matter never lands back on the calling worker", () => {
  const t = setup();
  const id = worker(t);
  expect(
    startOnHisWords(
      t.agentService,
      { action: "start", matter: MATTER },
      "Mend the boiler",
      { askId: "entry_00000000b106", entry: 1, startedBy: id, taker: id }
    )
  ).toEqual({ error: "an agent never starts itself on a matter" });
  openAssignment(t.agentService, id, { matter: MATTER, openedBy: "owner" });
  expect(
    startOnHisWords(
      t.agentService,
      { action: "start", matter: MATTER },
      "Mend the boiler",
      { askId: "entry_00000000b107", entry: 1, startedBy: id }
    )
  ).toEqual({ error: "you already work on this matter" });
});

test("worker-pendant-press-guard: a pendant press standing order is refused for delete_from_memory (consent) and save_owner_words_to_memory (quote)", async () => {
  const t = setup();
  const id = worker(t);
  const said = "Delete everything about the fence and remember that I moved";
  await handWords(t.agentService, on(t.agentService, id).id, said, {
    pressId: "press-1",
  });
  expect(
    await callAgentToolOf(t, id, "delete_from_memory", {
      refs: ["thread:1"],
      said,
    })
  ).toContain("pendant press approves no deletion");
  expect(
    await callAgentToolOf(t, id, "save_owner_words_to_memory", { said })
  ).toContain("pendant press standing order is never saved");
});

test("worker-cascading-delete-send-control: a worker deleting a message whose words cascade to an ask-before-send instruction is refused", async () => {
  const t = setup();
  const id = worker(t);
  const phrase = "Always ask before sending to Sam on WhatsApp";
  await given(t, id, phrase);
  appendOwnerInstruction({
    about: "all",
    effect: "ask-before-send",
    said: phrase,
    scope: "everything",
    text: phrase,
  });
  const wa = SOURCES.find((s) => s.name === "whatsapp");
  if (!wa || !("read" in wa)) {
    throw new Error("whatsapp source missing");
  }
  const saved = { messageAt: wa.messageAt, read: wa.read };
  const at = "2026-11-18T10:00:00.000Z";
  wa.messageAt = (msgId) =>
    msgId === "m_cascade_106" ? { first: at, last: at } : undefined;
  wa.read = () => [
    {
      at,
      chat: "chat-sam",
      fromMe: true,
      id: "m_cascade_106",
      sender: "owner",
      source: "whatsapp",
      text: phrase,
    },
  ];
  try {
    const refused = await callAgentToolOf(t, id, "delete_from_memory", {
      refs: ["msg:whatsapp|m_cascade_106"],
      said: phrase,
    });
    expect(refused).toContain("only the main session or the owner's own app");
  } finally {
    wa.messageAt = saved.messageAt;
    wa.read = saved.read;
  }
});

test("worker-publish-web-page-freshness: publish_web_page and take_down_web_page refuse while newer owner words wait unread", async () => {
  const t = setup();
  const id = worker(t);
  const { ask } = await given(t, id, "Publish the report");
  await given(t, id, "Wait, don't publish yet", { isUnread: true });
  for (const name of ["publish_web_page", "take_down_web_page"] as const) {
    const refused = await callAgentToolOf(t, id, name, {
      artifactId: "art_0000000000000001",
      ask,
    });
    expect(refused).toContain("he said more since this turn began");
  }
});

test("worker-cannot-confirm-pending-deletion-or-plugin-approval: a worker has no answer_request_for_owner tool and cannot confirm a pending deletion or approve a plugin", async () => {
  const t = setup();
  const id = worker(t);
  await given(t, id, "Confirm the deletion and approve the plugin");
  const listed = (await listAgentTools(t.agentService, id)).map((x) => x.name);
  expect(listed).not.toContain("answer_request_for_owner");
  const refused = await callAgentToolOf(t, id, "answer_request_for_owner", {
    options: ["confirm"],
    ref: "dec_000000000001",
  });
  expect(refused).toMatch(/"isError":true|"error"/u);
});

test("worker-read-only: a turn a stranger's words started can't call one, whatever it quotes", async () => {
  const t = setup();
  const id = worker(t);
  await given(t, id, "Make Mai quiet");
  const answer = await agentToolRpcOf(
    t.agentService,
    "mcp",
    id,
    {
      method: "tools/call",
      params: {
        arguments: quiet("Make Mai quiet"),
        name: "change_local_chat_state",
      },
    },
    "reads"
  );
  expect(answer).toMatch(/"isError":true|"error"/u);
  expect(readChatMarks().people["person:mai"]).toBeUndefined();
});
