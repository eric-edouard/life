import { Database } from "bun:sqlite";
import { afterEach, expect, test as it, setSystemTime } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { queuedEvents } from "../../agent-service-reads/agent-service-read";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import type { ListenedSource } from "../../events/events";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  SendFailed,
  Sent,
} from "../../memory/owner-requests/submitted-request-events";
import type { SourceEvent } from "../../records/source";
import { readGmail } from "../../sources/mail/gmail-archive";
import { setAssignmentWakeConditions } from "../assignments/assignment-writes";
import {
  advance,
  ahead,
  asgOf,
  on,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { pollMessages, readPeopleOnce } from "./agent-service-polls";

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
    onMap: false,
    silentAfter: 0,
  }) as ListenedSource;

it("a wait omitting `from_me` wakes on the owner's own message; `from_me: false` does not", async () => {
  const { agentService, waiting } = setup();
  const list: SourceEvent[] = [];
  agentService.sources = [sourceOf("whatsapp", "chat", list)];
  const both = await waiting();
  const incomingOnly = await waiting();
  await setAssignmentWakeConditions(agentService, on(agentService, both), {
    events: [{ chat: "Test Ana" }],
    reason: "follow Ana chat",
    until: ahead(HOUR),
  });
  await setAssignmentWakeConditions(
    agentService,
    on(agentService, incomingOnly),
    {
      events: [{ chat: "Test Ana", from_me: false }],
      reason: "only Ana's reply",
      until: ahead(HOUR),
    }
  );
  await pollMessages(agentService, readPeopleOnce());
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
  await pollMessages(agentService, readPeopleOnce());
  expect(
    queuedEvents(agentService.db, asgOf(agentService, both)).map(
      (e) => e.event_id
    )
  ).toEqual(["whatsapp:own-1"]);
  expect(
    queuedEvents(agentService.db, asgOf(agentService, incomingOnly))
  ).toEqual([]);
});

it("a draft sent by Life never double-wakes the assignment that owns its card (direct id or Gmail sendId), while another agent still wakes", async () => {
  const { agentService, waiting } = setup();
  const whatsappList: SourceEvent[] = [];
  const gmailList: SourceEvent[] = [];
  agentService.sources = [
    sourceOf("whatsapp", "chat", whatsappList),
    sourceOf("gmail", "mail", gmailList),
  ];

  const sender = await waiting();
  const watcher = await waiting();
  const senderAsg = asgOf(agentService, sender);
  const watcherAsg = asgOf(agentService, watcher);

  for (const agent of [sender, watcher]) {
    await setAssignmentWakeConditions(agentService, on(agentService, agent), {
      events: [{ chat: "Test Ana" }, { person: "Test Ana" }],
      reason: "watch Ana",
      until: ahead(HOUR),
    });
  }
  await pollMessages(agentService, readPeopleOnce());

  // Sender asks two cards; owner approves both and Life records their send lines (a WhatsApp id, a Gmail sendId).
  const askAndAnswer = async (title: string) => {
    const asked = await submitOwnerRequest(
      AGENT_SERVICE_ID,
      {
        agent: sender,
        context: "Test context for Ana.",
        deadline: ahead(DAY),
        options: [
          { id: "send", label: "Send" },
          { id: "skip", label: "Skip" },
        ],
        question: `${title}?`,
        title,
      },
      undefined,
      undefined,
      {
        claim: (_on, _matter, _id, _merging, write) =>
          write({ assignment: senderAsg }),
      }
    );
    await answerSubmittedRequest(asked.id, ["send"]);
    return asked;
  };
  const card = await askAndAnswer("Send the file to Ana");
  const mailCard = await askAndAnswer("Mail the contract to Ana");
  appendJsonl(OWNER_REQUESTS, Sent, [
    {
      // The assignment's opening instant in another offset: compare instants, not ISO strings.
      at: "2026-11-18T01:00:00-08:00",
      eventId: "whatsapp:card-send-1",
      id: card.id,
      kind: "sent",
      moreEventIds: ["whatsapp:card-send-1-text"],
      schemaVersion: OWNER_REQUESTS_VERSION,
    },
  ]);
  // The mail went half: its line is a failure that keeps the id of what went, heard as his own send all the same.
  appendJsonl(OWNER_REQUESTS, SendFailed, [
    {
      at: clock().toISOString(),
      error:
        "may have gone: 1 of its 2 parts were sent, the next was not sent (no room)",
      eventId: "gmail:g-msg-42",
      id: mailCard.id,
      kind: "send-failed",
      schemaVersion: OWNER_REQUESTS_VERSION,
    },
  ]);

  advance(MIN);
  whatsappList.push(
    {
      at: clock().toISOString(),
      chat: "Test Ana",
      fromMe: true,
      id: "whatsapp:card-send-1",
      sender: "me",
      source: "whatsapp",
      text: "[file]",
    },
    {
      at: clock().toISOString(),
      chat: "Test Ana",
      fromMe: true,
      id: "whatsapp:card-send-1-text",
      sender: "me",
      source: "whatsapp",
      text: "Hi Ana",
    }
  );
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
  await pollMessages(agentService, readPeopleOnce());

  // Sender already got requestForOwner.answered for this card, so neither sent draft wakes it again.
  expect(queuedEvents(agentService.db, senderAsg)).toEqual([]);
  // A different agent watching Ana still wakes on all sent parts.
  expect(
    queuedEvents(agentService.db, watcherAsg).map((e) => e.event_id)
  ).toEqual([
    "whatsapp:card-send-1",
    "whatsapp:card-send-1-text",
    "gmail:thread-42/<rfc-42@example.test>",
  ]);
});

it("readGmail exposes `sendId` (`gmail:<id>`) for both live and export rows", () => {
  const archive = mkdtempSync(join(tmpdir(), "life-gmail-sendid-"));
  try {
    const db = new Database(join(archive, "gmail.sqlite"));
    seeding(db).run(`create table messages (
      id text not null, eventId text not null, chat text not null, chatName text,
      sender text, senderName text, fromMe integer not null, at text not null,
      type text not null, text text not null, deleted integer not null default 0,
      seenAt text not null, account text not null, bulk integer not null default 0, recipients text
    )`);
    seeding(db).run(
      "create table files (chat text not null, eventId text not null, files text not null)"
    );
    const insert = db.query(
      "insert into messages values (?, ?, ?, ?, ?, null, 0, ?, 'text', ?, 0, ?, ?, 0, ?)"
    );
    insert.run(
      "m1@ex.test",
      "live-1",
      "th1",
      "Subj",
      "owner@example.com",
      "2026-11-20T10:00:00.000Z",
      "Hi",
      "2026-11-20T10:00:00.000Z",
      "owner@example.com",
      "ana@example.test"
    );
    insert.run(
      "m2@ex.test",
      "export:exp-2",
      "th2",
      "Old",
      "owner@example.com",
      "2026-11-20T10:01:00.000Z",
      "Old",
      "2026-11-20T10:01:00.000Z",
      "owner@example.com",
      "ana@example.test"
    );
    db.close();
    const events = readGmail(new Date("2026-11-20T00:00:00.000Z"), undefined, {
      archive,
    });
    expect(events.map((e) => [e.id, e.sendId, e.recipients])).toEqual([
      ["gmail:th1/m1@ex.test", "gmail:live-1", ["ana@example.test"]],
      ["gmail:th2/m2@ex.test", "gmail:exp-2", ["ana@example.test"]],
    ]);
  } finally {
    rmSync(archive, { force: true, recursive: true });
  }
});
