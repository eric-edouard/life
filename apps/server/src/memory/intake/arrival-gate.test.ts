import { expect, test as it } from "bun:test";

import { MIN } from "../../core/clock";
import type { SourceEvent } from "../../records/source";
import { eventKey } from "../../records/source";
import type { VoiceConversation } from "../../sources/voice-server/voice-turns";
import { unread } from "../episodes/episodes";
import { messageUnits } from "../units/build-units";
import { applyRules } from "../units/unit-rules";
import { voiceUnitsOf } from "../units/voice-units";
import type { ArrivalReads } from "./arrival-gate";
import { arrivalsDue } from "./arrival-gate";

const NOW = Date.parse("2026-11-10T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW - minutes * MIN).toISOString();
const SAM = "33600000001@s.whatsapp.net";
const GROUP = "120363000000000001@g.us";
const known = (handle: string) =>
  handle === SAM || handle === "sam@example.com" ? "person:sam" : null;

let n = 0;
const nextId = () => {
  n += 1;
  return n;
};
const msg = (over: Partial<SourceEvent> = {}): SourceEvent => ({
  at: ago(5),
  chat: SAM,
  fromMe: false,
  id: `whatsapp:${nextId()}`,
  sender: SAM,
  source: "whatsapp",
  text: "Can you send me the transcript tonight?",
  ...over,
});

const reads = (over: Partial<ArrivalReads> = {}): ArrivalReads => ({
  ownerNames: ["Ozren"],
  read: new Set(),
  ...over,
});

/** The gate's word on the units of `events`: "due" or the rule that holds them. */
const gate = (events: SourceEvent[], read = reads()) =>
  arrivalsDue(
    { built: applyRules(messageUnits(events, known)) },
    read,
    new Date(NOW)
  ).map((a) => ("wait" in a ? a.wait : "due"));

const talk = (
  turns: number,
  { closed = true, him = true } = {}
): VoiceConversation => ({
  closed,
  endedAt: ago(10),
  id: "conv-1",
  startedAt: ago(40),
  turns: Array.from({ length: turns }, (_, i) => ({
    at: ago(40 - i),
    basis: him && i % 2 === 0 ? "owner" : "recognized",
    end: null,
    jobId: "job-1",
    marks: [],
    name: "Sam",
    owner: him && i % 2 === 0,
    personId: null,
    seen: null,
    turnIndex: i,
  })),
});
const heard = (c: VoiceConversation) =>
  arrivalsDue(
    { built: voiceUnitsOf([c], new Set()) },
    reads(),
    new Date(NOW)
  ).map((a) => ("wait" in a ? a.wait : "due"));

it("a quiet 1:1 chat with someone he knows is due; once read, it waits until a new line comes", () => {
  const first = msg();
  expect(gate([first])).toEqual(["due"]);
  const read = reads({ read: new Set([eventKey(first)]) });
  expect(gate([first], read)).toEqual(["nothing-new"]);
  expect(
    gate([first, msg({ at: ago(3), text: "And the slides" })], read)
  ).toEqual(["due"]);
});

it("reaction-not-an-arrival: a reaction is never fresh, and his own reaction is not his answer", () => {
  const first = msg({ at: ago(20) });
  const read = reads({ read: new Set([eventKey(first)]) });
  const thumbs = (over: Partial<SourceEvent>) =>
    msg({
      isReaction: true,
      reaction: { key: "👍", onId: first.id },
      text: "",
      ...over,
    });
  expect(gate([first, thumbs({ at: ago(3) })], read)).toEqual(["nothing-new"]);
  expect(freshTexts([first, thumbs({ at: ago(3), fromMe: true })])).toEqual([
    first.text,
  ]);
});

it("a recording is the night's: voice waits for a measured cut of its own", () => {
  expect(heard(talk(8))).toEqual(["night-only"]);
});

it("a chat still being written waits, unless its first unread line has waited 10 minutes", () => {
  expect(gate([msg({ at: ago(1) })])).toEqual(["still-written"]);
  expect(gate([msg({ at: ago(11) }), msg({ at: ago(1) })])).toEqual(["due"]);
});

it("a group he wrote nothing in waits, unless a new line names him", () => {
  const group = (text: string) =>
    msg({ chat: GROUP, chatName: "Climbing", text });
  expect(gate([group("Who brings the rope on Sunday?")])).toEqual([
    "group-not-his",
  ]);
  expect(gate([group("Ozren, can you bring the rope?")])).toEqual(["due"]);
  expect(gate([group("Ozrenka, can you bring the rope?")])).toEqual([
    "group-not-his",
  ]);
});

it("mail is due at once whoever sent it, a stranger's chat too; an automated message never is", () => {
  const mail = (over: Partial<SourceEvent>) =>
    msg({
      chat: "thread-1",
      chatName: "Your order has shipped",
      id: `mail:${nextId()}`,
      sender: "orders@shop.example",
      source: "mail",
      ...over,
    });
  expect(gate([mail({ transaction: true })])).toEqual(["due"]);
  expect(
    gate([mail({ sender: "rae@mail.example", text: "Could we meet Friday?" })])
  ).toEqual(["due"]);
  expect(gate([mail({ bulk: true })])).toEqual(["dropped"]);
  expect(gate([mail({ sender: "no-reply@shop.example" })])).toEqual([
    "dropped",
  ]);
  expect(
    gate([msg({ chat: "33600000002@s.whatsapp.net", sender: "33600000002" })])
  ).toEqual(["due"]);
});

it("case reply-owed-2-nudge-too-short: a short nudge in a direct chat is due; in a group, or his own, it stays dropped", () => {
  const asked = msg({
    at: ago(3 * 24 * 60),
    text: "I have a question for you",
  });
  const read = reads({ read: new Set([eventKey(asked)]) });
  // Days apart: two units, the question already read, the nudge alone.
  expect(gate([asked, msg({ at: ago(5), text: "Ozren?" })], read)).toEqual([
    "nothing-new",
    "due",
  ]);
  expect(
    gate([msg({ chat: GROUP, chatName: "Climbing", text: "Ozren?" })])
  ).toEqual(["dropped"]);
  expect(gate([msg({ fromMe: true, text: "ok" })])).toEqual(["dropped"]);
});

it("nudge-closing-line: an emoji or a closing word alone is no nudge; a closing word then a real nudge is", () => {
  for (const text of ["ok", "Thanks!", "👍", "👍 🙏", "555", "hahaha", "ครับ"]) {
    expect(gate([msg({ text })])).toEqual(["dropped"]);
  }
  for (const text of ["Hey?", "??", "Ozren?"]) {
    expect(gate([msg({ text })])).toEqual(["due"]);
  }
  expect(
    gate([msg({ at: ago(6), text: "ok" }), msg({ at: ago(5), text: "Hey?" })])
  ).toEqual(["due"]);
});

/** The texts the gate lets a read show, for the one unit of `events`. */
const freshTexts = (events: SourceEvent[]) =>
  arrivalsDue(
    { built: applyRules(messageUnits(events, known)) },
    reads(),
    new Date(NOW)
  ).flatMap((a) => ("due" in a ? a.fresh.map((m) => m.text) : []));

it("unread lines from another person stay visible even when he already replied in the same window", () => {
  const ask = msg({ at: ago(30), text: "Lmk where you decide tonight" });
  const his = msg({
    at: ago(25),
    fromMe: true,
    sender: "me",
    text: "Let's try out the new place by the river",
  });
  expect(freshTexts([ask, his])).toEqual([ask.text, his.text]);
  const later = msg({ at: ago(5), text: "Great, and can you book a table?" });
  expect(freshTexts([ask, his, later])).toEqual([
    ask.text,
    his.text,
    later.text,
  ]);
});

it("a login code in a chat is never read, the person's other lines are", () => {
  const code = msg({ at: ago(6), text: "Your verification code is 482913" });
  expect(freshTexts([msg({ at: ago(7) }), code])).toEqual([
    "Can you send me the transcript tonight?",
  ]);
});

it("a retired chat source's thread (GitHub) is never an arrival: nothing new comes from it", () => {
  expect(
    gate([
      msg({
        chat: "acme/app#12",
        id: "github:1",
        sender: "octo",
        source: "github",
        text: "Ozren, can you review this pull request today?",
      }),
    ])
  ).toEqual(["night-only"]);
});

it("notes wait for the night whatever they say", () => {
  expect(
    gate([msg({ chat: "note-1", id: "notes:1", source: "notes" })])
  ).toEqual(["night-only"]);
});

it("his words to Life are always through; his agents' report is skipped per message, a person's line in its thread still read", () => {
  const stranger = {
    chat: "33600000002@s.whatsapp.net",
    sender: "33600000002",
  };
  expect(gate([msg({ ...stranger, marked: true })])).toEqual(["due"]);
  const report = {
    chat: "thread-2",
    chatName: "Done: the transcript",
    source: "mail" as const,
  };
  const fromAgent = msg({
    ...report,
    at: ago(8),
    id: "mail:report",
    sender: "alerts@agents.example.test",
  });
  expect(gate([fromAgent])).toEqual(["nothing-new"]);
  expect(
    freshTexts([
      fromAgent,
      msg({
        ...report,
        id: "mail:sam",
        sender: "sam@example.com",
        text: "Thanks, can you also send the slides?",
      }),
    ])
  ).toEqual(["Thanks, can you also send the slides?"]);
});

it("a unit held back is the night's: it has no verdict, so the night reads it", () => {
  const held = messageUnits([msg({ at: ago(1) })], known);
  expect(gate([msg({ at: ago(1) })])).toEqual(["still-written"]);
  expect(unread(held, new Map())).toBe(true);
});
