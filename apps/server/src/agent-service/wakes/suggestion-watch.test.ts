import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import {
  agentWakesSince,
  isChatWatchedByAgent,
} from "../../agent-service-reads/agent-reads";
import { clock, HOUR, MIN } from "../../core/clock";
import {
  MESSAGE_RECEIVED,
  messageMatchableOf,
  messagePayloadOf,
} from "../../events/events";
import {
  isWatchedByMatter,
  MATTER_WOKE,
  mattersWatchingOf,
} from "../../host/matters/matter-waits";
import type { SuggestionChat } from "../../host/messaging/quick-suggestions";
import { probeOf } from "../../host/messaging/quick-suggestions";
import { isWakeFor } from "../../host/messaging/suggestion-sync";
import { MATTER_INDEX } from "../../memory/matters/matter-index";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { readPeople } from "../../memory/people/read-people";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import type { SourceEvent } from "../../records/source";
import type { MessagingReads } from "../../sources/shared/contract";
import { chatMessage, fakeMessaging } from "../../test-data/messaging-fake";
import type { MatterSeed } from "../../test-data/test-matters";
import { seedMatterEvents } from "../../test-data/test-matters";
import { register, setWait } from "../assignments/assignment-writes";
import { queue } from "../store/agent-service-writes";
import { ahead, on, seeding, setup } from "../test-support/test-agent-service";
import { wakeDue } from "./wake-due";

// What holds a quick suggestion back (host/messaging/suggestion-sync.ts): an agent's wait or a matter watching the chat, an agent
// woken for it. Here because it reads a real agent service, which only the agent service's own tests build.

const NOW = new Date(Date.UTC(2026, 11, 9, 12));
const CHAT = "33600000009@s.whatsapp.net";
const REF = `chat:whatsapp|${CHAT}`;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

const chatWith = (more: Partial<SuggestionChat> = {}): SuggestionChat => ({
  isGroup: false,
  languages: ["th"],
  marks: undefined,
  matter: null,
  messages: [
    chatMessage({ at: ago(MIN), id: "m2", text: "Dinner tonight?" }),
    chatMessage({ at: ago(10 * MIN), fromMe: true, id: "m1", text: "Hi" }),
  ],
  name: "Mali",
  notify: "on",
  ownerNames: ["Tom", "Thomas"],
  person: "mali",
  ref: REF,
  source: "whatsapp",
  ...more,
});

/** A made-up open matter, its watch written by each test. */
const WATCHED_MATTER: MatterSeed = {
  at: "2026-12-09T10:00:00.000Z",
  delivery: "offer",
  evidence: "strong",
  goal: "Answer Mali",
  id: "matter_333333333333",
  impact: "high",
  matterKey: "reply:mali",
  primary: {
    at: "2026-12-09T09:50:00.000Z",
    channel: "whatsapp",
    quote: "Dinner tonight?",
    ref: `msg:whatsapp|whatsapp:${CHAT}/3EB00`,
  },
  steps: [{ kind: "to_do", ref: `msg:whatsapp|whatsapp:${CHAT}/3EB00` }],
  title: "Dinner",
};

afterEach(() => {
  rmSync(MATTER_LOG, { force: true });
  rmSync(MATTER_INDEX, { force: true });
});

// Regression case suggestions-never-race-agent: the real `watched` and `wokenSince` pieces, over an agent service and a matter log.
test("suggestions-only-when-needed: a chat an agent's wait or a matter watches is watched, by the newest writer in a group too", async () => {
  const people = await readPeople();
  const GROUP = "120363000000000002@g.us";
  const fromAna = chatMessage({
    at: ago(MIN),
    id: `whatsapp:${GROUP}/3EB09`,
    sender: "Test Ana",
    text: "who's in?",
  });
  const group = chatWith({
    isGroup: true,
    messages: [fromAna],
    person: null,
    ref: `chat:whatsapp|${GROUP}`,
  });
  const probe = probeOf(group, GROUP, people);
  // The probe is the real arrival as a filter sees it (`messageMatchableOf`): its writer, its stored chat key.
  const arrival: SourceEvent = {
    at: fromAna.at,
    chat: GROUP,
    fromMe: false,
    id: fromAna.id,
    sender: "Test Ana",
    source: "whatsapp",
    text: fromAna.text,
  };
  const real = messageMatchableOf(
    messagePayloadOf(arrival, people),
    arrival,
    people
  );
  expect(probe).toMatchObject({
    chat: real.chat,
    isGroup: real.isGroup,
    people: real.people,
  });

  const { agentService, dir: folder } = setup();
  const id = register(agentService, {
    brief: "Test brief: answer Ana",
    folder,
    runtime: "fake",
  });
  await wakeDue(agentService);
  expect(isChatWatchedByAgent(agentService.db, probe, people)).toBe(false);
  await setWait(agentService, on(agentService, id), {
    events: [{ person: "test-ana" }],
    reason: "Ana's answer",
    until: ahead(HOUR),
  });
  expect(isChatWatchedByAgent(agentService.db, probe, people)).toBe(true);
  // Another writer in that group wakes no one: the suggestion goes on.
  expect(
    isChatWatchedByAgent(
      agentService.db,
      probeOf(
        { ...group, messages: [{ ...fromAna, sender: "+33600000077" }] },
        GROUP,
        people
      ),
      people
    )
  ).toBe(false);

  // A matter watching the 1:1 chat.
  const oneToOne = probeOf(chatWith(), CHAT, people);
  expect(isWatchedByMatter(oneToOne, people)).toBe(false);
  const [m] = seedMatterEvents([WATCHED_MATTER]);
  appendMatterEvent({
    at: ago(HOUR),
    by: "code",
    kind: "watch",
    matterId: m?.id ?? "",
    watch: { ends: false, expects: "her answer", triggers: [{ chat: CHAT }] },
  });
  expect(isWatchedByMatter(oneToOne, people)).toBe(true);
  expect(mattersWatchingOf(oneToOne, people).map((x) => x.title)).toEqual([
    "Dinner",
  ]);
});

test("suggestions-only-when-needed: an agent woken for the chat since its first arrival (standing wait, matter) makes none; an earlier wake or another chat does", async () => {
  const { agentService, waiting } = setup();
  const id = await waiting();
  const since = clock();
  const LID = "900000000000001@lid";
  const IM_CHAT = "+33600000010";
  // A WhatsApp `@lid` folds to its phone JID, as the source names the chat now; an iMessage id names no chat, its
  // source finds it.
  const reads: Record<string, MessagingReads> = {
    imessage: {
      ...fakeMessaging([]).reads,
      chatOfMessage: (m) => (m === "imessage:G1" ? IM_CHAT : undefined),
    },
    whatsapp: {
      ...fakeMessaging([]).reads,
      readChatKeyOf: () => (key) => (key === LID ? CHAT : key),
    },
  };
  const woken = (ref = REF) =>
    agentWakesSince(agentService.db, since.toISOString()).some((w) =>
      isWakeFor(ref, w, (source) => reads[source])
    );
  const message = (eventId: string, chat: string, at = clock()) => {
    queue(agentService.db, MESSAGE_RECEIVED, [
      {
        assignment: on(agentService, id).id,
        eventId,
        payload: {
          at: at.toISOString(),
          chat,
          id: eventId,
          person: null,
          source: "whatsapp",
        },
      },
    ]);
    seeding(agentService.db).run(
      "update event set received_at = ? where event_id = ?",
      [at.toISOString(), eventId]
    );
  };
  message("m0", CHAT, new Date(since.getTime() - MIN));
  message("m1", "other");
  expect(woken()).toBe(false);

  message("m2", LID);
  expect(woken()).toBe(true);
  seeding(agentService.db).run("delete from event");

  queue(agentService.db, MATTER_WOKE, [
    {
      assignment: on(agentService, id).id,
      eventId: "w1",
      payload: {
        at: since.toISOString(),
        eventId: "w1",
        matter: "matter_222222222222",
        source: {
          at: since.toISOString(),
          sourceRef: `msg:whatsapp|whatsapp:${LID}/3EB02`,
        },
        why: "watch",
      },
    },
  ]);
  expect(woken()).toBe(true);
  seeding(agentService.db).run("delete from event");

  const imessageWake = (eventId: string, guid: string) =>
    queue(agentService.db, MATTER_WOKE, [
      {
        assignment: on(agentService, id).id,
        eventId,
        payload: {
          at: since.toISOString(),
          eventId,
          matter: "matter_222222222222",
          source: {
            at: since.toISOString(),
            sourceRef: `msg:imessage|imessage:${guid}`,
          },
          why: "watch",
        },
      },
    ]);
  const IM_REF = `chat:imessage|${IM_CHAT}`;
  imessageWake("w2", "MISSING");
  expect(woken(IM_REF)).toBe(false);
  imessageWake("w3", "G1");
  expect(woken(IM_REF)).toBe(true);
  expect(woken()).toBe(false);
});
