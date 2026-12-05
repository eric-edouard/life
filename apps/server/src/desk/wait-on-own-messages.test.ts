import { afterEach, expect, setSystemTime, test } from "bun:test";
import { clock, DAY, HOUR, MIN } from "../core/clock";
import { appendJsonl } from "../core/files";
import { DESK_AGENT } from "../core/names";
import { queuedEvents } from "../host/desk-read";
import type { Messaging } from "../host/events";
import { DECISIONS, DECISIONS_VERSION, Sent } from "../memory/decision-lines";
import { answerDecision, requestDecision } from "../memory/decisions";
import type { SourceEvent } from "../records/source";
import { setWait } from "./agent-actions";
import { pollMessages, readPeopleOnce } from "./desk-clock";
import { advance, ahead, asgOf, on, setup } from "./test-desk";

afterEach(() => {
  setSystemTime();
});

const sourceOf = (
  name: "whatsapp" | "gmail",
  kind: "chat" | "mail",
  list: SourceEvent[]
) =>
  ({
    incoming: (from: number) => ({
      end: list.length,
      rows: list
        .map((e, row) => ({ at: e.at, id: e.id, row }))
        .filter((r) => r.row >= from),
    }),
    kind,
    label: name,
    name,
    read: (since: Date) => list.filter((e) => e.at >= since.toISOString()),
    silentAfter: 0,
  }) as Messaging;

test("a wait omitting `from_me` wakes on the owner's own message; `from_me: false` does not", async () => {
  const { desk, waiting } = setup();
  const list: SourceEvent[] = [];
  desk.sources = [sourceOf("whatsapp", "chat", list)];
  const both = await waiting();
  const incomingOnly = await waiting();
  await setWait(desk, on(desk, both), {
    events: [{ chat: "Test Ana" }],
    reason: "follow Ana chat",
    until: ahead(HOUR),
  });
  await setWait(desk, on(desk, incomingOnly), {
    events: [{ chat: "Test Ana", from_me: false }],
    reason: "only Ana's reply",
    until: ahead(HOUR),
  });
  await pollMessages(desk, readPeopleOnce());
  advance(MIN);
  list.push({
    at: clock().toISOString(),
    chat: "Test Ana",
    fromMe: true,
    id: "whatsapp:own-1",
    sender: "me",
    source: "whatsapp",
    text: "Sent the contract",
  });
  await pollMessages(desk, readPeopleOnce());
  expect(
    queuedEvents(desk.db, asgOf(desk, both)).map((e) => e.event_id)
  ).toEqual(["whatsapp:own-1"]);
  expect(queuedEvents(desk.db, asgOf(desk, incomingOnly))).toEqual([]);
});

test("a draft sent by Life never double-wakes the assignment that owns its card (direct id or Gmail sendId), while another agent still wakes", async () => {
  const { desk, waiting } = setup();
  const whatsappList: SourceEvent[] = [];
  const gmailList: SourceEvent[] = [];
  desk.sources = [
    sourceOf("whatsapp", "chat", whatsappList),
    sourceOf("gmail", "mail", gmailList),
  ];

  const sender = await waiting();
  const watcher = await waiting();
  const senderAsg = asgOf(desk, sender);
  const watcherAsg = asgOf(desk, watcher);

  for (const agent of [sender, watcher]) {
    // biome-ignore lint/performance/noAwaitInLoops: two agents set waits sequentially
    await setWait(desk, on(desk, agent), {
      events: [{ chat: "Test Ana" }, { person: "Test Ana" }],
      reason: "watch Ana",
      until: ahead(HOUR),
    });
  }
  await pollMessages(desk, readPeopleOnce());

  // Sender asks a card; owner approves and Life records two Sent lines (one WhatsApp id, one Gmail sendId).
  const card = await requestDecision(DESK_AGENT, {
    agent: sender,
    context: "Test context for Ana.",
    deadline: ahead(DAY),
    options: [
      { id: "send", label: "Send" },
      { id: "skip", label: "Skip" },
    ],
    question: "Send both to Ana?",
    title: "Send to Ana",
  });
  desk.db.run("insert into card (decision_id, assignment_id) values (?, ?)", [
    card.id,
    senderAsg,
  ]);
  await answerDecision(card.id, ["send"]);
  const sentLines = [
    {
      at: clock().toISOString(),
      eventId: "whatsapp:card-send-1",
      id: card.id,
      kind: "sent",
      schemaVersion: DECISIONS_VERSION,
    },
    {
      at: clock().toISOString(),
      draftIndex: 1,
      eventId: "gmail:g-msg-42",
      id: card.id,
      kind: "sent",
      schemaVersion: DECISIONS_VERSION,
    },
  ];
  appendJsonl(DECISIONS, Sent, sentLines);

  advance(MIN);
  whatsappList.push({
    at: clock().toISOString(),
    chat: "Test Ana",
    fromMe: true,
    id: "whatsapp:card-send-1",
    sender: "me",
    source: "whatsapp",
    text: "Hi Ana",
  });
  gmailList.push({
    at: clock().toISOString(),
    chat: "gmail:thread-42",
    chatName: "Contract",
    fromMe: true,
    id: "gmail:thread-42/<rfc-42@example.test>",
    recipients: ["Test Ana"],
    sender: "owner@example.com",
    sendId: "gmail:g-msg-42",
    source: "gmail",
    text: "Attached",
  });
  await pollMessages(desk, readPeopleOnce());

  // Sender already got decision.answered for this card, so neither sent draft wakes it again.
  expect(queuedEvents(desk.db, senderAsg)).toEqual([]);
  // A different agent watching Ana still wakes on both sends.
  expect(queuedEvents(desk.db, watcherAsg).map((e) => e.event_id)).toEqual([
    "whatsapp:card-send-1",
    "gmail:thread-42/<rfc-42@example.test>",
  ]);
});
