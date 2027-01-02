import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test as it, spyOn } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { ENTRY_SOUNDS_CURSOR } from "../../agent-service-reads/entry-sounds";
import { questionAskKeyOf } from "../../agent-service-reads/open-questions";
import { SOUNDLESS_ENTRIES_CURSOR } from "../../agent-service-reads/soundless-entries";
import { threadPushIdOf } from "../../agent-service-reads/thread-reads";
import { clock, DAY } from "../../core/clock";
import {
  AGENT_SERVICE_PROMPT_SUGGESTION,
  AGENT_SERVICE_STORE,
} from "../../core/paths";
import { writePrivate } from "../../core/secret";
import { setSettings } from "../../core/settings";
import * as corrections from "../../memory/corrections/corrections";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import * as matters from "../../memory/matters/matters";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { recordDelivered } from "../../memory/owner-requests/record-delivered";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import * as peopleMod from "../../memory/people/read-people";
import { CHAT_MARKS, changeLocalChatState } from "../messaging/chat-marks";
import * as openRequestsMod from "../open-requests/open-requests";
import { readLifeConversation, threadEntriesHolding } from "./life-thread";

// Made-up asks, answers and cards throughout.

const restorers: (() => void)[] = [];
let db: Database;

beforeEach(async () => {
  rmSync(OWNER_REQUESTS, { force: true });
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  mkdirSync(dirname(AGENT_SERVICE_STORE), { recursive: true });
  db = new Database(AGENT_SERVICE_STORE, { create: true, strict: true });
  db.run(SCHEMA);
  const people = await peopleMod.readPeople();
  const openSpy = spyOn(openRequestsMod, "readOpenRequests").mockResolvedValue(
    []
  );
  const peopleSpy = spyOn(peopleMod, "readPeople").mockResolvedValue(people);
  const bookSpy = spyOn(matters, "readMatterBook").mockResolvedValue([]);
  restorers.push(
    () => openSpy.mockRestore(),
    () => peopleSpy.mockRestore(),
    () => bookSpy.mockRestore()
  );
});

afterEach(() => {
  db.close();
  for (const restore of restorers.splice(0)) {
    restore();
  }
  setSettings({ agentService: null });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  rmSync(OWNER_REQUESTS, { force: true });
});

it("thread-step-deleted: a closed card on a step he deleted leaves his conversation too, as the card itself would (DRAFT_READERS.lifeThread)", async () => {
  const asked = new Date(Date.now() - 60_000);
  const { id } = await submitOwnerRequest(
    "agent_service",
    {
      context: "A made-up reason to ask.",
      deadline: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      onSilence: null,
      options: [
        { id: "yes", label: "Yes" },
        { icon: "drop", id: "no", label: "No" },
      ],
      question: "Order the cake?",
      title: "Order the cake",
    },
    asked
  );
  // The card rests on a made-up step (no matter here to hold one, so it is written into its stored line).
  writeFileSync(
    OWNER_REQUESTS,
    readFileSync(OWNER_REQUESTS, "utf-8").replace(
      `"id":"${id}",`,
      `"id":"${id}","subject":"obs_0000000000c7",`
    )
  );
  recordDelivered(id, { rules: ["good moment"], verdict: "deliver" }, asked);
  await answerSubmittedRequest(id, ["yes"], undefined, { via: "connector" });
  const refs = async () => JSON.stringify(await readLifeConversation());
  expect(await refs()).toContain(id);
  const delSpy = spyOn(corrections, "deletionsNow").mockReturnValue({
    ...NO_DELETIONS,
    refs: new Set(["obs_0000000000c7"]),
  });
  restorers.push(() => delSpy.mockRestore());
  expect(await refs()).not.toContain(id);
});

it("thread-waiting-hidden: a draft waiting its turn on another asker's card into the same chat never shows in his conversation, even delivered (DRAFT_READERS.lifeThread)", async () => {
  const asked = new Date(Date.now() - 60_000);
  const draft = {
    channel: "whatsapp",
    styleDigest: "none",
    text: "See you at seven",
    to: "Climbing group",
  };
  const readChat = () => Promise.resolve({ ...draft, chat: "120363@g.us" });
  const ask = (agent: string) =>
    submitOwnerRequest(
      "agent_service",
      {
        agent,
        context: "A made-up reason to ask.",
        deadline: new Date(Date.now() + 2 * DAY).toISOString(),
        draft,
        options: [
          { id: "send", label: "Send it", outgoing: true },
          { id: "skip", label: "Skip" },
        ],
        question: "Send this to the group?",
        title: "Reply to the group",
      },
      asked,
      readChat
    );
  const holder = await ask("agt_0a0a");
  const waiting = await ask("agt_0b0b");
  for (const id of [holder.id, waiting.id]) {
    recordDelivered(id, { rules: ["good moment"], verdict: "deliver" }, asked);
  }
  expect(agentQuestionsNow().find((d) => d.id === waiting.id)?.state).toBe(
    "waiting"
  );
  const shown = JSON.stringify(await readLifeConversation());
  expect(shown).toContain(holder.id);
  expect(shown).not.toContain(waiting.id);
});

it("a deletion outside the current page changes its version and only the phone gets the original key", async () => {
  const key = "12345678-1234-1234-1234-123456789abc";
  db.run(
    "insert into thread_entry (asked_at, words, ask_key) values (?, ?, ?)",
    [new Date(clock().getTime() - 7 * DAY).toISOString(), "Old ask", key]
  );
  const refs = new Set<string>();
  const delSpy = spyOn(corrections, "deletionsNow").mockReturnValue({
    ...NO_DELETIONS,
    refs,
  });
  restorers.push(() => delSpy.mockRestore());
  const first = await readLifeConversation({ isHisPhone: true });
  refs.add("thread:1");
  const next = await readLifeConversation({
    ifNot: first.version,
    isHisPhone: true,
  });
  expect(next).toMatchObject({ deleted: [{ askKey: key, id: 1 }], items: [] });
  expect(next.version).not.toBe(first.version);
  expect(JSON.stringify(await readLifeConversation())).not.toContain(key);
});

it("openQuestions names the entries whose question waits, on the first page alone, and a tap or a settle changes the version", async () => {
  const now = clock().toISOString();
  const ask = (id: number, answer: string, key: string | null = null) =>
    db.run(
      "insert into thread_entry (id, ask_key, asked_at, words, answer, answered_at) values (?, ?, ?, 'Plan Saturday', ?, ?)",
      [id, key, now, answer, now]
    );
  const fence = (body: unknown) =>
    `Train or car?\n\n\`\`\`life:question\n${JSON.stringify(body)}\n\`\`\`\n`;
  ask(1, fence({ answers: ["Train", "Car"] }));
  ask(2, fence({ answers: ["Morning", "Evening"] }));
  const both = await readLifeConversation({ isHisPhone: true });
  expect(both).toMatchObject({ openQuestions: [1, 2] });
  const older = await readLifeConversation({
    before: new Date(clock().getTime() - DAY).toISOString(),
  });
  expect(older).not.toHaveProperty("openQuestions");
  ask(3, "Noted.", questionAskKeyOf(1));
  const one = await readLifeConversation({ ifNot: both.version });
  expect(one).toMatchObject({ openQuestions: [2] });
  ask(4, fence({ settles: [{ entry: 2 }] }));
  expect(await readLifeConversation({ ifNot: one.version })).toMatchObject({
    openQuestions: [],
  });
});

it("a saved answer keeps its words and sibling settings when a key leaves the catalog", async () => {
  const at = new Date(clock().getTime() - 60_000).toISOString();
  const answer =
    'Before.\n```life:settings\n{"keys":["retired.key","connection"]}\n```\nAfter.';
  db.run(
    "insert into thread_entry (asked_at, words, answer, answered_at) values (?, 'Where?', ?, ?)",
    [at, answer, at]
  );
  expect(await readLifeConversation({ isHisPhone: true })).toMatchObject({
    items: [{ answer, words: "Where?" }],
  });
});

it("answer-names-a-person: a name he knows opens its page on every client, whoever wrote the answer", async () => {
  const at = new Date(clock().getTime() - 60_000).toISOString();
  db.run(
    "insert into thread_entry (id, asked_at, words, answer, answered_at) values (1, ?, 'Who wrote?', 'Test Ana asked about Friday.', ?)",
    [at, at]
  );
  expect(await readLifeConversation()).toMatchObject({
    items: [
      {
        answer: "[Test Ana](life:person:test-ana) asked about Friday.",
        words: "Who wrote?",
      },
    ],
  });
});

it("soundless-entry: one posted without a sound says so to a phone that reads it before its push", async () => {
  const at = new Date(clock().getTime() - 60_000).toISOString();
  for (const id of [1, 2]) {
    db.run(
      "insert into thread_entry (id, asked_at, words, answer, answered_at) values (?, ?, 'Morning?', 'All clear.', ?)",
      [id, at, at]
    );
  }
  db.run("insert into cursor (name, value) values (?, '[2]')", [
    SOUNDLESS_ENTRIES_CURSOR,
  ]);
  const read = await readLifeConversation();
  const items = "items" in read ? read.items : [];
  expect(items.map((e) => "isSoundless" in e)).toStrictEqual([false, true]);
});

it("answer-sound: his phone is told what one answer plays, on the ask that shares it too; an outside assistant is not", async () => {
  const at = new Date(clock().getTime() - 60_000).toISOString();
  const sound = "snd_0123456789abcdef";
  for (const id of [1, 2]) {
    db.run(
      "insert into thread_entry (id, asked_at, words, answer, answered_at) values (?, ?, 'Booked?', 'Yes.', ?)",
      [id, at, at]
    );
  }
  db.run(
    "insert into thread_entry (id, asked_at, words, answer, answered_at, turn_id) values (3, ?, 'And paid?', '', ?, 7), (4, ?, 'Which seats?', 'Row C.', ?, 7)",
    [at, at, at, at]
  );
  db.run("insert into cursor (name, value) values (?, ?)", [
    ENTRY_SOUNDS_CURSOR,
    JSON.stringify([
      [2, sound],
      [4, "default"],
    ]),
  ]);
  const soundsFor = async (isHisPhone: boolean) => {
    const read = await readLifeConversation({ isHisPhone });
    return ("items" in read ? read.items : []).map((e) =>
      "sound" in e ? e.sound : null
    );
  };
  expect(await soundsFor(true)).toStrictEqual([
    null,
    sound,
    "default",
    "default",
  ]);
  expect(new Set(await soundsFor(false))).toStrictEqual(new Set([null]));
});

it("answer-names-a-hidden-person: someone he hid never links, even while he shows what he hid", async () => {
  const at = new Date(clock().getTime() - 60_000).toISOString();
  db.run(
    "insert into thread_entry (id, asked_at, words, answer, answered_at) values (1, ?, 'Who wrote?', 'Test Ana asked about Friday.', ?)",
    [at, at]
  );
  await changeLocalChatState(
    { hiddenInLife: true, person: "person:test-ana" },
    { clientId: "phone" },
    undefined,
    (r) => r
  );
  restorers.push(() => rmSync(CHAT_MARKS, { force: true }));
  expect(await readLifeConversation({ includeHidden: true })).toMatchObject({
    items: [{ answer: "Test Ana asked about Friday." }],
  });
});

it("voice-provider-hidden: his own ask about someone he hid shows in his chat and never goes to a voice provider", async () => {
  const at = new Date(clock().getTime() - 60_000).toISOString();
  const add = (id: number, words: string, refs: string[]) =>
    db.run(
      "insert into thread_entry (id, asked_at, words, answer, answered_at, refs) values (?, ?, ?, 'Done.', ?, ?)",
      [id, at, words, at, JSON.stringify(refs)]
    );
  add(1, "What did she say?", ["person:test-ana"]);
  add(2, "Is it raining?", []);
  await changeLocalChatState(
    { hiddenInLife: true, person: "person:test-ana" },
    { clientId: "phone" },
    undefined,
    (r) => r
  );
  restorers.push(() => rmSync(CHAT_MARKS, { force: true }));
  const idsOf = async (o: Parameters<typeof readLifeConversation>[0]) => {
    const page = await readLifeConversation(o);
    return "items" in page
      ? page.items.flatMap((i) => (i.kind === "entry" ? [i.id] : []))
      : [];
  };
  expect(await idsOf({})).toEqual([1, 2]);
  expect(await idsOf({ isForProvider: true })).toEqual([2]);
});

it("an agent's open card and Life's own open question wait side by side, each there once", async () => {
  // This card is really open: the stub of every other test here says nothing waits.
  spyOn(openRequestsMod, "readOpenRequests").mockRestore();
  const asked = new Date(Date.now() - 60_000);
  const { id } = await submitOwnerRequest(
    "agent_service",
    {
      agent: "agt_0a0a",
      context: "A made-up reason to ask.",
      deadline: new Date(Date.now() + 2 * DAY).toISOString(),
      onSilence: null,
      options: [
        { id: "yes", label: "Yes" },
        { icon: "drop", id: "no", label: "No" },
      ],
      question: "Order the cake?",
      title: "Order the cake",
    },
    asked
  );
  recordDelivered(id, { rules: ["good moment"], verdict: "deliver" }, asked);
  const now = clock().toISOString();
  db.run(
    "insert into thread_entry (id, asked_at, words, answer, answered_at) values (1, ?, 'Plan my trip', ?, ?)",
    [
      now,
      'Train or car?\n\n```life:question\n{"answers":["Train","Car"]}\n```\n',
      now,
    ]
  );
  const read = await readLifeConversation({ isHisPhone: true });
  if (!("items" in read)) {
    throw new Error("the whole thread was read");
  }
  expect(read).toMatchObject({ openQuestions: [1] });
  expect(
    read.items.flatMap((i) => ("ref" in i && i.ref === id ? [i.state] : []))
  ).toEqual(["needs_you"]);
});

it("promptSuggestion is included only for the latest answered entry, bumps version, and hides on older pages or deletions", async () => {
  const now = clock().toISOString();
  db.run(
    "insert into thread_entry (id, asked_at, words, answer, answered_at, turn_id) values (1, ?, 'Check flights', 'Found 2 flights.', ?, 10)",
    [now, now]
  );
  rmSync(AGENT_SERVICE_PROMPT_SUGGESTION, { force: true });
  const before = await readLifeConversation({ isHisPhone: true });
  expect(
    "promptSuggestion" in before ? before.promptSuggestion : undefined
  ).toBeUndefined();

  writePrivate(
    AGENT_SERVICE_PROMPT_SUGGESTION,
    JSON.stringify({ entry: 1, text: "Book the morning one" })
  );
  const withSuggestion = await readLifeConversation({
    ifNot: before.version,
    isHisPhone: true,
  });
  expect(withSuggestion).toMatchObject({
    promptSuggestion: { entry: 1, text: "Book the morning one" },
  });
  expect(withSuggestion.version).not.toBe(before.version);

  // It is offered under his newest message of the turn, the one it was made for.
  db.run(
    "insert into thread_entry (id, asked_at, words, answer, answered_at, turn_id) values (2, ?, 'Non-stop only', '', ?, 10)",
    [now, now]
  );
  writePrivate(
    AGENT_SERVICE_PROMPT_SUGGESTION,
    JSON.stringify({ entry: 2, text: "Book the morning one" })
  );
  const steered = await readLifeConversation({ isHisPhone: true });
  expect(steered).toMatchObject({
    promptSuggestion: { entry: 2, text: "Book the morning one" },
  });

  // Older page never carries promptSuggestion.
  const older = await readLifeConversation({
    before: new Date(clock().getTime() - DAY).toISOString(),
    isHisPhone: true,
  });
  expect(
    "promptSuggestion" in older ? older.promptSuggestion : undefined
  ).toBeUndefined();

  // A newer unanswered ask hides the previous turn's suggestion.
  db.run(
    "insert into thread_entry (id, asked_at, words) values (3, ?, 'Wait, check hotels too')",
    [now]
  );
  const running = await readLifeConversation({ isHisPhone: true });
  expect(
    "promptSuggestion" in running ? running.promptSuggestion : undefined
  ).toBeUndefined();
  rmSync(AGENT_SERVICE_PROMPT_SUGGESTION, { force: true });
});

it("reply-header: his words on a matter say so on the page and by push, not once he hid it, and a deletion finds its title", async () => {
  const matter = "matter_0000000000a1";
  db.run(
    "insert into thread_entry (id, asked_at, words, screen) values (1, ?, 'Ask Sam too', ?)",
    [
      new Date(clock().getTime() - 60_000).toISOString(),
      JSON.stringify({ open: matter, tab: "thread", title: "Cabin trip" }),
    ]
  );
  const about = { kind: "matter", line: "Matter", ref: matter };
  const pushId = threadPushIdOf(1);
  expect(await readLifeConversation()).toMatchObject({ items: [{ about }] });
  expect(await readLifeConversation({ pushId })).toMatchObject({
    items: [{ about }],
  });
  expect(
    threadEntriesHolding((texts) => texts.includes("Cabin trip"))
  ).toHaveLength(1);
  await changeLocalChatState(
    { hiddenInLife: true, matter },
    { clientId: "phone" },
    undefined,
    (r) => r
  );
  restorers.push(() => rmSync(CHAT_MARKS, { force: true }));
  for (const read of [
    await readLifeConversation(),
    await readLifeConversation({ pushId }),
  ]) {
    expect(JSON.stringify(read)).not.toContain("Cabin trip");
  }
});
