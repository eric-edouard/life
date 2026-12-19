import { expect, test } from "bun:test";

import { readPeople } from "../memory/people/read-people";
import type { SourceEvent } from "../records/source";
import type { Matchable } from "./event-match";
import { matcherOf } from "./event-match";
import { messageMatchableOf, messagePayloadOf } from "./events";

// The one matcher's window (`after`, `before`): made-up events.

test("a window keeps the events overlapping it: a span still going at `after`, begun before `before`; one with no instant none", () => {
  const span = {
    at: "2026-11-20T10:00:00.000Z",
    channel: "whatsapp",
    until: "2026-11-20T10:30:00.000Z",
  };
  const match = (f: Record<string, string>, x: Matchable = span) =>
    matcherOf({ from_me: false, ...f })?.(x);
  expect(match({ after: "2026-11-20T10:20:00.000Z" })).toBe(true);
  expect(match({ after: "2026-11-20T10:31:00.000Z" })).toBe(false);
  expect(match({ before: "2026-11-20T10:00:00.000Z" })).toBe(false);
  expect(
    match({
      after: "2026-11-20T09:00:00.000Z",
      before: "2026-11-20T10:01:00.000Z",
    })
  ).toBe(true);
  expect(
    match({ after: "2026-11-20T09:00:00.000Z" }, { channel: "whatsapp" })
  ).toBe(false);
});

test("omitted `from_me` matches both his own and others' messages; explicit true/false restrict to one side", () => {
  const theirs: Matchable = { channel: "whatsapp", fromMe: false };
  const his: Matchable = { channel: "whatsapp", fromMe: true };
  const call: Matchable = { channel: "whatsapp" };
  const both = matcherOf({});
  expect(both?.(theirs)).toBe(true);
  expect(both?.(his)).toBe(true);
  expect(both?.(call)).toBe(true);
  const onlyTheirs = matcherOf({ from_me: false });
  expect(onlyTheirs?.(theirs)).toBe(true);
  expect(onlyTheirs?.(his)).toBe(false);
  expect(onlyTheirs?.(call)).toBe(true);
  const onlyHis = matcherOf({ from_me: true });
  expect(onlyHis?.(theirs)).toBe(false);
  expect(onlyHis?.(his)).toBe(true);
  expect(onlyHis?.(call)).toBe(false);
});

test("his own sent mail matches a `person` wait via `recipients` (To/Cc, excluding owner), and his own group message matches `chat`", async () => {
  const people = await readPeople();
  const sentMail: SourceEvent = {
    at: "2026-11-20T10:00:00.000Z",
    chat: "mail:thread-2",
    chatName: "Contract",
    fromMe: true,
    id: "mail:sent-1",
    recipients: ["owner@example.com", "Test Ana"],
    sender: "owner@example.com",
    source: "mail",
    text: "Attached",
  };
  const selfMail: SourceEvent = {
    ...sentMail,
    chat: "mail:thread-3",
    id: "mail:self-1",
    recipients: ["owner@example.com"],
  };
  const groupSend: SourceEvent = {
    at: "2026-11-20T10:01:00.000Z",
    chat: "120363000000000001@g.us",
    chatName: "House",
    fromMe: true,
    id: "whatsapp:grp-1",
    sender: "me",
    source: "whatsapp",
    text: "All set",
  };
  const byPerson = matcherOf({ person: "Test Ana" }, people);
  const byGroupChat = matcherOf({ chat: "120363000000000001@g.us" }, people);
  expect(
    byPerson?.(
      messageMatchableOf(messagePayloadOf(sentMail, people), sentMail, people)
    )
  ).toBe(true);
  expect(
    byPerson?.(
      messageMatchableOf(messagePayloadOf(selfMail, people), selfMail, people)
    )
  ).toBe(false);
  expect(
    byPerson?.(
      messageMatchableOf(messagePayloadOf(groupSend, people), groupSend, people)
    )
  ).toBe(false);
  expect(
    byGroupChat?.(
      messageMatchableOf(messagePayloadOf(groupSend, people), groupSend, people)
    )
  ).toBe(true);
});

// Regression case watch-person-ref-matches: a matter's watch stores its people as refs (`person:<id>`); such a
// trigger matched no one, so 41 of 72 open watches never woke on a message.
test("a `person` filter written as a ref (`person:<id>`) matches like the bare id", async () => {
  const people = await readPeople();
  const fromAna: SourceEvent = {
    at: "2026-11-20T10:00:00.000Z",
    chat: "whatsapp:ana",
    chatName: "Test Ana",
    fromMe: false,
    id: "whatsapp:ana-1",
    sender: "Test Ana",
    source: "whatsapp",
    text: "The slip is attached",
  };
  const event = messageMatchableOf(
    messagePayloadOf(fromAna, people),
    fromAna,
    people
  );
  expect(matcherOf({ person: "test-ana" }, people)?.(event)).toBe(true);
  expect(matcherOf({ person: "person:test-ana" }, people)?.(event)).toBe(true);
  expect(matcherOf({ person: "person:nobody-known" }, people)).toBeNull();
});
