import { expect, test } from "bun:test";

import { callMatchableOf } from "../../events/ended-calls";
import { EVENT_CHANNELS } from "../../events/event-channels";
import type { Matchable } from "../../events/event-match";
import { matcherOf, unknownInFilterOf } from "../../events/event-match";
import { messageMatchableOf, messagePayloadOf } from "../../events/events";
import type { People } from "../../memory/people/read-people";
import { meant, readPeople } from "../../memory/people/read-people";
import type { EventFilter } from "../../records/registered-agent";
import type { SourceEvent } from "../../records/source";
import type { WakesOnContext } from "./registered-agents";
import { wakesOnOf } from "./registered-agents";

// What will wake an agent (`wakesOn`): each line is checked against the real `matcherOf`, over made-up people, chats
// and payments.

const GROUP = "120363000000000001@g.us";
const DM = "33600000001@s.whatsapp.net";
const base = await readPeople();
const people: People = {
  ...base,
  truth: { ...base.truth, chats: [{ id: GROUP, name: "Test Crew" }] },
};
const ana = people.partyOf(`person:${meant("Test Ana", people).known}`);

const ctx = (over: Partial<WakesOnContext> = {}): WakesOnContext => ({
  channels: EVENT_CHANNELS,
  hasNet: false,
  people,
  requestsForOwner: [],
  seen: {},
  ...over,
});
const fires = (f: EventFilter, x: Matchable) =>
  matcherOf(f, people)?.(x) ?? false;

let n = 0;
const sourceEvent = (over: Partial<SourceEvent> = {}): SourceEvent => {
  n += 1;
  return {
    at: new Date(Date.UTC(2026, 10, 20, 9, n)).toISOString(),
    chat: "Test Ana",
    fromMe: false,
    id: `whatsapp:w${n}`,
    sender: "Test Ana",
    source: "whatsapp",
    text: "hello",
    ...over,
  };
};
const message = (over: Partial<SourceEvent> = {}) => {
  const e = sourceEvent(over);
  return messageMatchableOf(messagePayloadOf(e, people), e, people);
};
const call = (over: Partial<SourceEvent> = {}) => {
  const e = sourceEvent(over);
  const m = messagePayloadOf(e, people);
  return callMatchableOf({
    ...m,
    people: m.person !== null && m.person !== "" ? [m.person] : [],
    until: e.at,
    video: false,
  });
};
const payment = (over: Partial<Matchable> = {}): Matchable => ({
  channel: "payments",
  isNamedOnly: true,
  quantities: { eur_out: 80 },
  text: "Test Bakery",
  ...over,
});

test("a person's line: the party they are now beside the words as written, and it covers their calls", () => {
  const f = { person: "Test Ana" };
  expect(wakesOnOf([f], ctx())).toEqual([
    {
      calls: true,
      kind: "message",
      party: ana,
      personAsWritten: "Test Ana",
    },
  ]);
  expect(fires(f, message())).toBe(true);
  expect(fires(f, call())).toBe(true);
  expect(fires(f, message({ chat: "Test Bo", sender: "Test Bo" }))).toBe(false);
});

test("a person no one goes by now is a line that says it can never fire", () => {
  const f = { person: "Nobody Madeup" };
  expect(matcherOf(f, people)).toBeNull();
  expect(wakesOnOf([f], ctx())).toEqual([
    {
      broken: "unknown_person",
      calls: true,
      kind: "message",
      personAsWritten: "Nobody Madeup",
    },
  ]);
});

test("a chat: its name from his directory with its app and whether it is a group; else from the agent's own newest event there; else none", () => {
  const f = { channels: ["whatsapp"], chat: GROUP };
  expect(wakesOnOf([f], ctx())).toEqual([
    {
      apps: ["whatsapp"],
      calls: true,
      chat: { app: "whatsapp", group: true, name: "Test Crew" },
      kind: "message",
    },
  ]);
  expect(fires(f, message({ chat: GROUP }))).toBe(true);
  expect(fires(f, call({ chat: GROUP }))).toBe(true);
  expect(fires(f, message({ chat: GROUP, source: "telegram" }))).toBe(false);

  const dm = { chat: DM };
  const seen = { [DM]: { name: "Test Ben", source: "whatsapp" } };
  expect(wakesOnOf([dm], ctx({ seen }))).toEqual([
    {
      calls: true,
      chat: { app: "whatsapp", group: false, name: "Test Ben" },
      kind: "message",
    },
  ]);
  // No event of this agent from that chat yet: nothing names it.
  expect(wakesOnOf([dm], ctx())).toEqual([
    {
      calls: true,
      chat: { app: null, group: null, name: null },
      kind: "message",
    },
  ]);
  expect(fires(dm, message({ chat: DM }))).toBe(true);
  expect(fires(dm, message({ chat: GROUP }))).toBe(false);
});

test("words alone, or his own messages, are not calls", () => {
  const words = { text_matches: "invoice" };
  expect(wakesOnOf([words], ctx())).toEqual([
    { calls: false, kind: "message", words: "invoice" },
  ]);
  expect(fires(words, message({ text: "the Invoice" }))).toBe(true);
  expect(fires(words, message())).toBe(false);
  expect(fires(words, call())).toBe(false);

  const his: EventFilter = { from_me: true };
  expect(wakesOnOf([his], ctx())).toEqual([
    { calls: false, fromHim: true, kind: "message" },
  ]);
  expect(fires(his, message({ fromMe: true }))).toBe(true);
  expect(fires(his, message())).toBe(false);
  expect(fires(his, call())).toBe(false);
});

test("a person's message line says whose side it waits on: both when from_me is omitted, only others' when false (#2259)", () => {
  const both: EventFilter = { person: "Test Ana", text_matches: "quote" };
  const others: EventFilter = { ...both, from_me: false };
  const line = {
    calls: true,
    kind: "message",
    party: ana,
    personAsWritten: "Test Ana",
    words: "quote",
  };
  expect(wakesOnOf([both, others], ctx())).toEqual([
    line,
    { ...line, fromHim: false },
  ]);
  const his = message({ fromMe: true, text: "the quote" });
  expect(fires(both, his)).toBe(true);
  expect(fires(others, his)).toBe(false);
});

test("an event channel's line carries its own name, quantity, bounds and words", () => {
  const f = {
    above: 50,
    below: 200,
    channels: ["payments"],
    quantity: "eur_out",
    text_matches: "bakery",
  };
  expect(wakesOnOf([f], ctx())).toEqual([
    {
      above: 50,
      below: 200,
      kind: "payments",
      quantity: "eur_out",
      words: "bakery",
    },
  ]);
  expect(fires(f, payment())).toBe(true);
  expect(fires(f, payment({ quantities: { eur_out: 20 } }))).toBe(false);
  expect(fires(f, payment({ quantities: { eur_in: 80 } }))).toBe(false);
  expect(fires(f, message())).toBe(false);
  // A quantity its channel does not hold never fires: no line.
  expect(
    wakesOnOf([{ channels: ["payments"], quantity: "km" }], ctx())
  ).toEqual([]);
});

test("a filter naming a message app and payments gives a line for each side that can fire", () => {
  const both = { channels: ["whatsapp", "payments"] };
  expect(wakesOnOf([both], ctx())).toEqual([
    { apps: ["whatsapp"], calls: true, kind: "message" },
    { kind: "payments" },
  ]);
  expect(fires(both, message())).toBe(true);
  expect(fires(both, payment())).toBe(true);

  // A quantity stops every message: only payments.
  const quantity = {
    channels: ["whatsapp", "payments"],
    quantity: "eur_in",
  };
  expect(wakesOnOf([quantity], ctx())).toEqual([
    { kind: "payments", quantity: "eur_in" },
  ]);
  expect(fires(quantity, message())).toBe(false);
  expect(fires(quantity, payment({ quantities: { eur_in: 5 } }))).toBe(true);

  // A person stops every payment: only the message.
  const person = {
    channels: ["whatsapp", "payments"],
    person: "Test Ana",
  };
  expect(wakesOnOf([person], ctx())).toEqual([
    {
      apps: ["whatsapp"],
      calls: true,
      kind: "message",
      party: ana,
      personAsWritten: "Test Ana",
    },
  ]);
  expect(fires(person, payment())).toBe(false);
  expect(fires(person, message())).toBe(true);
});

test("a place gives only the places line, with where; it fires within its radius, never on an event with no point", () => {
  const site = { latitude: 10.5, longitude: 20.5 };
  const arrival = (north: number): Matchable => ({
    channel: "places",
    isNamedOnly: true,
    point: { latitude: site.latitude + north / 111_320, longitude: 20.5 },
    text: "arrived Test Site",
  });
  const f = { channels: ["whatsapp", "payments", "places"], ...site };
  expect(wakesOnOf([f], ctx())).toEqual([
    { kind: "places", near: { ...site, radius_m: 100 } },
  ]);
  expect(fires(f, arrival(90))).toBe(true);
  expect(fires(f, arrival(400))).toBe(false);
  expect(fires({ ...f, radius_m: 500 }, arrival(400))).toBe(true);
  expect(fires(f, payment())).toBe(false);
  expect(fires(f, message())).toBe(false);
});

test("the lines keep the filters' order, then the open card (with its deadline), then the wide net", () => {
  const card = {
    deadline: "2026-11-21T09:00:00.000Z",
    question: "Send Ana the quote?",
    requestForOwner: "dec_000000000001",
  };
  const lines = wakesOnOf(
    [{ text_matches: "a" }, { person: "Test Ana" }],
    ctx({ hasNet: true, requestsForOwner: [card] })
  );
  expect(lines.map((l) => l.kind)).toEqual([
    "message",
    "message",
    "answer",
    "wide_net",
  ]);
  expect(lines[0]).toMatchObject({ words: "a" });
  expect(lines[1]).toMatchObject({ party: ana });
  expect(wakesOnOf([], ctx({ requestsForOwner: [card] }))).toEqual([
    {
      deadline: card.deadline,
      kind: "answer",
      question: card.question,
      requestForOwner: card.requestForOwner,
    },
  ]);
});

test("an account filter takes any address of his account, aliases included, and a group filter what the app can tell", () => {
  const accounts = () => [
    { address: "me@work.test", addresses: ["alias@work.test", "me@work.test"] },
    { address: "me@home.test", addresses: ["me@home.test"] },
  ];
  const mail = (account?: string) =>
    message({
      ...(account !== undefined && account !== "" ? { account } : {}),
      chat: "mail:1",
      id: "mail:m1",
      source: "mail",
    });
  const onWork = matcherOf({ account: "Alias@Work.test" }, people, accounts);
  expect(onWork?.(mail("me@work.test"))).toBe(true);
  expect(onWork?.(mail("me@home.test"))).toBe(false);
  // A chat, and a mail whose account Mail can't name, reached no account.
  expect(onWork?.(mail())).toBe(false);
  expect(onWork?.(message())).toBe(false);
  // No account of his: refused with his accounts, never a filter that waits forever.
  const stranger = { account: "ana@example.com" };
  expect(matcherOf(stranger, people, accounts)).toBeNull();
  expect(unknownInFilterOf(stranger, people, accounts)).toBe(
    "ana@example.com is no account of his; his accounts: alias@work.test or me@work.test, me@home.test"
  );
  expect(unknownInFilterOf({}, people, accounts)).toBeNull();

  expect(fires({ is_group: true }, message({ chat: GROUP }))).toBe(true);
  expect(fires({ is_group: false }, message({ chat: GROUP }))).toBe(false);
  expect(fires({ is_group: false }, message({ chat: DM }))).toBe(true);
  expect(fires({ is_group: true }, call({ chat: GROUP }))).toBe(true);
  // An app that can't tell by its id matches neither.
  const line = message({ chat: "!room:line", source: "line" });
  expect(fires({ is_group: true }, line)).toBe(false);
  expect(fires({ is_group: false }, line)).toBe(false);
});

test("a narrowed line says so: the mail account it waits on, and group chats or one-to-one only (life#2107)", () => {
  expect(
    wakesOnOf(
      [
        { account: "work@example.com", text_matches: "invoice" },
        { is_group: false, person: "Test Ana" },
      ],
      ctx()
    )
  ).toEqual([
    {
      account: "work@example.com",
      calls: false,
      kind: "message",
      words: "invoice",
    },
    {
      calls: true,
      isGroup: false,
      kind: "message",
      party: ana,
      personAsWritten: "Test Ana",
    },
  ]);
});

test("a voice filter with a person and a window is one voice line with the party, the window and the words; no one gives a broken line", () => {
  const f = {
    after: "2026-11-20T09:00:00.000Z",
    before: "2026-11-20T18:00:00.000Z",
    channels: ["voice"],
    person: "Test Ana",
    text_matches: "boat",
  };
  expect(wakesOnOf([f], ctx())).toEqual([
    {
      after: "2026-11-20T09:00:00.000Z",
      before: "2026-11-20T18:00:00.000Z",
      kind: "voice",
      party: ana,
      personAsWritten: "Test Ana",
      words: "boat",
    },
  ]);
  const conversation: Matchable = {
    at: "2026-11-20T10:00:00.000Z",
    channel: "voice",
    isNamedOnly: true,
    people: [`person:${meant("Test Ana", people).known}`],
    text: "the boat leaves at noon",
    until: "2026-11-20T10:30:00.000Z",
  };
  expect(fires(f, conversation)).toBe(true);
  expect(
    wakesOnOf([{ channels: ["voice"], person: "Nobody Madeup" }], ctx())
  ).toEqual([
    {
      broken: "unknown_person",
      kind: "voice",
      personAsWritten: "Nobody Madeup",
    },
  ]);
});

// One rule (#2260): `from_me: false` is no message key: an event is never his, so it matches and keeps its line;
// `from_me: true` is one, refused on event channels alone (`hasMessageKeys`).
test("an event-channel filter with `from_me: false` keeps its wakesOn line", () => {
  expect(
    wakesOnOf(
      [
        {
          above: 500,
          channels: ["payments"],
          from_me: false,
          quantity: "eur_out",
        },
      ],
      ctx()
    )
  ).toEqual([{ above: 500, kind: "payments", quantity: "eur_out" }]);
});
