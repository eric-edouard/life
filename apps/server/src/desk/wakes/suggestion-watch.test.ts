import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { clock, HOUR, MIN } from "../../core/clock";
import {
  agentWakesSince,
  isChatWatchedByAgent,
} from "../../desk-store/agent-reads";
import {
  ARRIVAL_CONFIRMED,
  MESSAGE_RECEIVED,
  messageMatchableOf,
  messagePayloadOf,
} from "../../events/events";
import {
  isWatchedByMatter,
  MATTER_WOKE,
  mattersWatchingOf,
} from "../../host/matter-waits";
import { probeOf, type SuggestionChat } from "../../host/quick-suggestions";
import { isWakeFor } from "../../host/suggestion-sync";
import { appendMatterEvent } from "../../memory/matters/matter-events";
import { MATTER_INDEX } from "../../memory/matters/matter-index";
import { MATTER_LOG } from "../../memory/memory-files";
import { readPeople } from "../../memory/who";
import type { Matter } from "../../records/matter-version";
import type { SourceEvent } from "../../records/source";
import { chatMessage } from "../../test-data/messaging-fake";
import { seedMatters } from "../../test-data/test-matters";
import { register, setWait } from "../assignments/assignment-writes";
import { queue } from "../store/desk-writes";
import { ahead, on, setup } from "../test-support/test-desk";
import { wakeDue } from "./wake-due";

// What holds a quick suggestion back (host/suggestion-sync.ts): an agent's wait or a matter watching the chat, an agent
// woken for it. Here because it reads a real desk, which only the desk's own tests build.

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
const WATCHED_MATTER: Matter = {
  areas: [],
  at: "2026-12-09T10:00:00.000Z",
  deadline: null,
  delivery: "offer",
  evidence: "strong",
  feedback: null,
  goal: "Answer Mali",
  id: "matter_333333333333",
  impact: "high",
  materialChange: "none",
  matterKey: "reply:mali",
  nextLook: null,
  notifiedAt: null,
  notifiedDeadline: null,
  notifiedVersions: null,
  people: [],
  policyHash: "0000000000000000",
  projects: [],
  rev: 1,
  schemaVersion: 1,
  snoozedUntil: null,
  sources: [
    {
      at: "2026-12-09T09:50:00.000Z",
      channel: "whatsapp",
      quote: "Dinner tonight?",
      sourceRef: `msg:whatsapp|whatsapp:${CHAT}/3EB00`,
    },
  ],
  state: "open",
  steps: [{ kind: "to_do", ref: `msg:whatsapp|whatsapp:${CHAT}/3EB00` }],
  title: "Dinner",
  unknowns: [],
};

afterEach(() => {
  rmSync(MATTER_LOG, { force: true });
  rmSync(MATTER_INDEX, { force: true });
});

// Regression case suggestions-never-race-agent: the real `watched` and `wokenSince` pieces, over a desk and a matter log.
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

  const { desk, dir: folder } = setup();
  const id = register(desk, {
    brief: "Test brief: answer Ana",
    folder,
    runtime: "fake",
  });
  await wakeDue(desk);
  expect(isChatWatchedByAgent(desk.db, probe, people)).toBe(false);
  await setWait(desk, on(desk, id), {
    events: [{ person: "test-ana" }],
    reason: "Ana's answer",
    until: ahead(HOUR),
  });
  expect(isChatWatchedByAgent(desk.db, probe, people)).toBe(true);
  // Another writer in that group wakes no one: the suggestion goes on.
  expect(
    isChatWatchedByAgent(
      desk.db,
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
  const [m] = seedMatters([WATCHED_MATTER]);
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

test("suggestions-only-when-needed: an agent woken for the chat since its first arrival (arrival, standing wait, matter) makes none; an earlier wake or another chat does", async () => {
  const { desk, waiting } = setup();
  const id = await waiting();
  const since = clock();
  const LID = "900000000000001@lid";
  // A WhatsApp `@lid` folds to its phone JID, as the source names the chat now.
  const foldRef = (r: string) => r.replace(LID, CHAT);
  const woken = () =>
    agentWakesSince(desk.db, since.toISOString()).some((w) =>
      isWakeFor(REF, w, foldRef)
    );
  const answerer = (eventId: string, payload: unknown, at = clock()) =>
    desk.db.run("insert into answerer_event values (?, ?, ?, ?)", [
      eventId,
      ARRIVAL_CONFIRMED,
      JSON.stringify(payload),
      at.toISOString(),
    ]);
  answerer(
    "a0",
    { chat: CHAT, id: "x", people: [], source: "whatsapp" },
    new Date(since.getTime() - MIN)
  );
  answerer("a1", { chat: "other", id: "y", people: [], source: "whatsapp" });
  expect(woken()).toBe(false);

  answerer("a2", { chat: LID, id: "z", people: [], source: "whatsapp" });
  expect(woken()).toBe(true);
  desk.db.run("delete from answerer_event");

  queue(desk.db, MESSAGE_RECEIVED, [
    {
      assignment: on(desk, id).id,
      eventId: `whatsapp:${CHAT}/3EB01`,
      payload: {
        at: since.toISOString(),
        chat: CHAT,
        id: "m",
        person: null,
        source: "whatsapp",
      },
    },
  ]);
  expect(woken()).toBe(true);
  desk.db.run("delete from event");

  queue(desk.db, MATTER_WOKE, [
    {
      assignment: on(desk, id).id,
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
});
