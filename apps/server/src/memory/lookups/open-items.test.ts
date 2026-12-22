import { expect, test } from "bun:test";

import type { SourceEvent } from "../../records/source";
import type { Candidate } from "./open-items";
import { openItems, owed, rankedItems } from "./open-items";

const DATE = "2026-10-19";
const item = (over: Partial<Candidate>): Candidate => ({
  at: "2026-10-18T10:00:00.000Z",
  id: "obs_000000000001",
  kind: "to_do",
  line: "-",
  when: DATE,
  ...over,
});
const ids = (
  cs: Candidate[],
  o: Partial<Parameters<typeof openItems>[1]> = {}
) => openItems(cs, { date: DATE, ...o }).map((i) => i.id);

const msg = (over: Partial<SourceEvent>): SourceEvent => ({
  at: "2026-10-17T18:41:00.000Z",
  chat: "+33600000001",
  fromMe: false,
  id: "imessage:A",
  sender: "+33600000001",
  source: "imessage",
  text: "Two prices: 108 or 132, which one?",
  ...over,
});

// audit-5-reply-owed: the glazier sent two prices and waited for his choice; nothing reminded him for 43 h. The last
// word in a 1:1 chat he writes in is theirs: a reply he owes, the day after and once more 3 days after.
test("audit-5-reply-owed: a 1:1 chat whose last word is theirs is a reply he owes, shown twice", () => {
  const thread = [
    msg({
      at: "2026-10-14T09:45:00.000Z",
      fromMe: true,
      id: "imessage:0",
      text: "Price and lead time for 5 mm?",
    }),
    msg({}),
    // A bare system line after it is no word of theirs or his.
    msg({ at: "2026-10-17T19:00:00.000Z", id: "imessage:B", text: " " }),
  ];
  const oneToOne = (e: SourceEvent) => !e.chat.startsWith("group");
  expect(owed(thread, oneToOne).map((e) => e.id)).toEqual(["imessage:A"]);
  // Not owed: his own last word, a chat he never wrote in, a group.
  expect(
    owed([...thread, msg({ fromMe: true, id: "imessage:C" })], oneToOne)
  ).toEqual([]);
  expect(owed([msg({})], oneToOne)).toEqual([]);
  // His photo after their words is his answer; their photo alone is a word of theirs.
  const photo = {
    files: [{ mime: "image/jpeg", ref: "f1" }],
    text: "",
  } as Partial<SourceEvent>;
  expect(
    owed(
      [...thread, msg({ ...photo, fromMe: true, id: "imessage:P" })],
      oneToOne
    )
  ).toEqual([]);
  expect(
    owed([...thread, msg({ ...photo, id: "imessage:Q" })], oneToOne).map(
      (e) => e.id
    )
  ).toEqual(["imessage:Q"]);
  const group = thread.map((e) => ({ ...e, chat: "group-1" }));
  expect(owed(group, oneToOne)).toEqual([]);
  const reply = item({
    id: "imessage:A",
    kind: "reply",
    said: "2026-10-17",
    when: undefined,
  });
  const on = (date: string) => openItems([reply], { date }).length;
  // Tomorrow's `read_day`, read today, lists no reply: it shows only as its days come.
  expect(
    openItems([reply], { date: "2026-10-18", today: "2026-10-17" })
  ).toEqual([]);
  expect(
    ["2026-10-17", "2026-10-18", "2026-10-19", "2026-10-20", "2026-10-21"].map(
      on
    )
  ).toEqual([0, 1, 0, 1, 0]);
});

test("a dated item shows on its day, then late only while a daily review has not shown it twice", () => {
  const late = item({ when: "2026-10-16" });
  expect(ids([late])).toEqual(["obs_000000000001"]);
  expect(openItems([late], { date: DATE })[0]?.overdue).toBe(true);
  const shown = (...days: string[]) => new Map([["obs_000000000001", days]]);
  expect(ids([late], { shown: shown("2026-10-16", "2026-10-17") })).toEqual([]);
  // Only days it could be in Due count (from the one before its day): its id in older answers is not a showing.
  expect(ids([late], { shown: shown("2026-10-10", "2026-10-16") })).toEqual([
    "obs_000000000001",
  ]);
  // Late, it shows only on days that have come: tomorrow's read lists it not (no double showing).
  expect(ids([late], { date: "2026-10-20", today: DATE })).toEqual([]);
  // On its day it shows whatever was shown before (the day before, from tomorrow's read).
  expect(ids([item({})], { shown: shown("2026-10-18") })).toEqual([
    "obs_000000000001",
  ]);
  // Waiting: its day only. With neither its day nor the day it was said: never.
  expect(
    ids([
      item({ kind: "waiting_on_someone", when: "2026-10-18" }),
      item({ id: "obs_000000000002", when: undefined }),
    ])
  ).toEqual([]);
});

test("rank: his urgent flag and priority, then who owes whom, his goals in order, closeness, age", () => {
  const cs = [
    item({
      at: "2026-10-01T00:00:00.000Z",
      id: "waiting",
      kind: "waiting_on_someone",
    }),
    item({ at: "2026-10-02T00:00:00.000Z", id: "todo-old" }),
    item({ id: "todo-goal2", projects: ["shop"] }),
    item({ id: "todo-goal1", projects: ["life"] }),
    item({ id: "todo-inner", person: "person:ann" }),
    item({ id: "promise", kind: "promise" }),
    item({ id: "high", priority: "high" }),
    item({ id: "urgent", urgent: true }),
  ];
  expect(
    ids(cs, {
      goals: [["life"], ["shop"]],
      levels: new Map([["person:ann", 0]]),
    })
  ).toEqual([
    "urgent",
    "high",
    "promise",
    "todo-goal1",
    "todo-goal2",
    "todo-inner",
    "todo-old",
    "waiting",
  ]);
});

test("an undated to-do or promise: the day after it was said and 3 days after, as those days come; then stale, never due", () => {
  const undated = item({
    kind: "promise",
    said: "2026-10-18",
    when: undefined,
  });
  const days = [
    "2026-10-18",
    "2026-10-19",
    "2026-10-20",
    "2026-10-21",
    "2026-10-22",
    "2026-10-28",
  ];
  expect(days.map((date) => openItems([undated], { date }).length)).toEqual([
    0, 1, 0, 1, 0, 0,
  ]);
  // Read a day ahead (the review reads tomorrow), it is not shown early, and never overdue.
  expect(
    openItems([undated], { date: "2026-10-19", today: "2026-10-18" })
  ).toEqual([]);
  expect(openItems([undated], { date: "2026-10-19" })[0]?.overdue).toBe(false);
});

test("ranked alone, every open item stays, however old, overdue against the day", () => {
  const old = item({ id: "obs_old", when: "2026-08-01" });
  const undated = item({ id: "obs_said", said: "2026-08-01", when: undefined });
  expect(ids([old, undated])).toEqual([]);
  expect(
    rankedItems([old, undated], { date: DATE }).map((i) => [i.id, i.overdue])
  ).toEqual([
    ["obs_old", true],
    ["obs_said", false],
  ]);
});

// audit-late-promise-buried: a promise to his sister, 11 days late, ranked 145th of 156 because its matter's newest
// open step was a shop owing him a price. A matter ranks as its most pressing open step, and an overdue one first.
test("a matter's open steps are one item, ranked as the most pressing; due by the day before what is not", () => {
  const late = { id: "matter_beads", when: "2026-10-12" };
  const ranked = rankedItems(
    [
      item({ id: "promise-today", kind: "promise" }),
      item({
        ...late,
        at: "2026-10-16T10:00:00.000Z",
        kind: "waiting_on_someone",
        person: "unknown:shop",
      }),
      item({
        ...late,
        at: "2026-10-08T10:00:00.000Z",
        kind: "promise",
        person: "person:sister",
      }),
      item({ id: "todo-late", when: "2026-10-15" }),
    ],
    { date: DATE, levels: new Map([["person:sister", 0]]) }
  );
  // Due today ranks with a day missed this week (#2141); then his promise before his to-do.
  expect(ranked.map((i) => [i.id, i.kind])).toEqual([
    ["matter_beads", "promise"],
    ["promise-today", "promise"],
    ["todo-late", "to_do"],
  ]);
  expect(ranked[0]?.person).toBe("person:sister");
  // In the day's Due it shows as his late promise (up to a week late), where a wait alone shows on its day only.
  const steps = [
    item({
      id: "matter_late",
      kind: "waiting_on_someone",
      line: "wait",
      when: "2026-10-16",
    }),
    item({
      at: "2026-10-10T10:00:00.000Z",
      id: "matter_late",
      kind: "promise",
      line: "promise",
      when: "2026-10-16",
    }),
  ];
  expect(ids(steps)).toEqual(["matter_late"]);
  // Its line is the step it ranks as.
  expect(openItems(steps, { date: DATE })[0]?.line).toBe("promise");
  expect(ids(steps.slice(0, 1))).toEqual([]);
});

// #2141 (4 Dec 2026): a step said weeks ago with a day long missed led "what's open" over his father's ask of that
// day. A day missed more than a week ago stays overdue but no longer leads (his pick); a step said this week leads an
// older one; of the same rank, the newer first.
test("stack-4-old-dates-over-fresh: due now, then said this week, then the rest; a day missed weeks ago stays overdue but leads nothing", () => {
  const ranked = rankedItems(
    [
      item({
        at: "2026-08-01T10:00:00.000Z",
        id: "old-late",
        kind: "promise",
        when: "2026-08-02",
      }),
      item({
        at: "2026-10-17T10:00:00.000Z",
        id: "fresh-undated",
        when: undefined,
      }),
      item({
        at: "2026-10-18T10:00:00.000Z",
        id: "fresher-undated",
        when: undefined,
      }),
      item({
        at: "2026-09-01T10:00:00.000Z",
        id: "late-this-week",
        when: "2026-10-15",
      }),
    ],
    { date: DATE }
  );
  expect(ranked.map((i) => [i.id, i.overdue])).toEqual([
    ["late-this-week", true],
    ["fresher-undated", false],
    ["fresh-undated", false],
    ["old-late", true],
  ]);
});

// His important mark (20 Nov 2026): it ranks with his urgent flag.
test("an item of a matter he marked ranks with the urgent ones, before a high priority overdue one", () => {
  const ranked = rankedItems(
    [
      item({ id: "high-late", priority: "high", when: "2026-10-12" }),
      item({ id: "marked", important: true }),
      item({ id: "urgent-low", priority: "low", urgent: true }),
    ],
    { date: DATE }
  );
  // In that tier his priority still orders: a low one before none.
  expect(ranked.map((i) => i.id)).toEqual([
    "urgent-low",
    "marked",
    "high-late",
  ]);
});
