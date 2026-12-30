import { expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";

import type { SourceEvent } from "../../records/source";
import { periodWorld } from "../../test-data/period-world";
import { EXCHANGE_COUNTS } from "../store/memory-paths";
import { directChats } from "./closeness";
import {
  exchangeCountsOf,
  exchangeYearsOf,
  pairCountsOf,
  readExchangeCounts,
  readLastExchanges,
} from "./exchange-counts";
import { writeExchangeCounts } from "./exchange-counts-writer";

const msg = (
  day: string,
  minute: number,
  fromMe: boolean,
  extra: Partial<SourceEvent> = {}
): SourceEvent => ({
  at: new Date(
    Date.parse(`${day}T12:00:00.000Z`) + minute * 60_000
  ).toISOString(),
  chat: "+1",
  fromMe,
  id: `${day}:${minute}`,
  sender: fromMe ? "me" : "+1",
  source: "whatsapp",
  text: "x",
  ...extra,
});
const resolve = (s: string) => (s === "+1" ? "person:ann" : null);

test("a page's facts are the first message and each year's days, a day of two exchanges counted once", () => {
  expect(exchangeYearsOf([])).toBeUndefined();
  const rows = exchangeCountsOf([
    msg("2024-05-02", 0, false),
    msg("2026-10-01", 0, false),
    msg("2026-10-01", 600, true),
    msg("2026-10-02", 0, true),
  ]);
  expect(exchangeYearsOf(rows.toReversed())).toEqual({
    daysByYear: [
      { days: 1, year: 2024 },
      { days: 2, year: 2026 },
    ],
    firstAt: "2024-05-02T12:00:00.000Z",
  });
});

const october = [
  msg("2026-10-01", 0, false),
  msg("2026-10-01", 10, true),
  msg("2026-10-01", 12, false, { deleted: true }),
  msg("2026-10-01", 600, true),
  msg("2026-10-02", 0, true),
];

test("counts: messages and deletions each way, who opens after 6 hours of quiet, median answer minutes", () => {
  const c = pairCountsOf(exchangeCountsOf(october));
  expect(c).toEqual({
    days: 2,
    got: 2,
    gotDeleted: 1,
    meAnswersIn: 10,
    meOpened: 2,
    sent: 3,
    sentDeleted: 0,
    theyAnswerIn: 2,
    theyOpened: 1,
  });
  // The persona's input hashes this text (`inputsOf`): a moved key would rebuild every persona.
  expect(Object.keys(c)).toEqual([
    "got",
    "gotDeleted",
    "meOpened",
    "sent",
    "sentDeleted",
    "theyOpened",
    "days",
    "meAnswersIn",
    "theyAnswerIn",
  ]);
});

test("rows fold to the same counts over any span: a year alone, and every year together", () => {
  const older = [msg("2025-03-01", 0, true), msg("2025-03-01", 30, false)];
  const rows = exchangeCountsOf([...older, ...october]);
  expect(rows.map((r) => r.start.slice(0, 4))).toEqual([
    "2025",
    "2026",
    "2026",
    "2026",
  ]);
  expect(pairCountsOf(rows.slice(1))).toEqual(
    pairCountsOf(exchangeCountsOf(october))
  );
  expect(pairCountsOf(rows)).toMatchObject({
    days: 3,
    got: 3,
    meOpened: 3,
    sent: 4,
    theyAnswerIn: 30,
  });
});

test("the file is rewritten whole; a failed source or an unreadable message leaves the last one; another shape reads as none", () => {
  try {
    expect(readExchangeCounts()).toBeNull();
    const world = periodWorld();
    world.set(october);
    expect(writeExchangeCounts(resolve, world.deps)).toEqual({
      exchanges: 3,
      failed: 0,
    });
    const first = readExchangeCounts();
    expect(first?.people["person:ann"]).toHaveLength(3);
    expect(first?.sources).toContain("told-life"); // the test data's one source with people
    // A source that could not be read: nothing is written, the counts never miss a source.
    const failing = periodWorld(true);
    failing.set(october);
    expect(writeExchangeCounts(resolve, failing.deps)).toEqual({
      exchanges: 0,
      failed: 1,
    });
    expect(readExchangeCounts()).toEqual(first);
    // A message whose time no one can read: logged, never thrown (the night goes on), and the last file stands.
    world.set([...october, { ...msg("2026-10-03", 0, true), at: "soon" }]);
    expect(writeExchangeCounts(resolve, world.deps)).toEqual({
      exchanges: 0,
      failed: 1,
    });
    expect(readExchangeCounts()).toEqual(first);
    writeFileSync(EXCHANGE_COUNTS, JSON.stringify({ people: {} }));
    expect(readExchangeCounts()).toBeNull();
  } finally {
    rmSync(EXCHANGE_COUNTS, { force: true });
  }
});

test("exchange-counts-same-as-full-recount: over three nights (a late message in an old month, a new one today) the counts are a full recount's, and an unchanged night reads nothing", () => {
  const bo = (day: string, minute: number, fromMe: boolean) =>
    msg(day, minute, fromMe, {
      chat: "+2",
      id: `bo:${day}:${minute}`,
      sender: fromMe ? "me" : "+2",
    });
  const who = (s: string) =>
    ({ "+1": "person:ann", "+2": "person:bo" })[s] ?? null;
  const full = (events: SourceEvent[]) =>
    Object.fromEntries(
      [...directChats(events, who)].map(([ref, list]) => [
        ref,
        exchangeCountsOf(list),
      ])
    );
  try {
    const world = periodWorld(false, true);
    const nights = [
      [...october, bo("2025-03-31", 1380, false), bo("2025-04-01", 30, true)],
      // A late message in March 2025 that joins the exchange running into April.
      [bo("2025-03-31", 1300, true)],
      [msg("2026-11-02", 0, false)],
    ];
    const all: SourceEvent[] = [];
    for (const night of nights) {
      all.push(...night);
      world.set(all);
      expect(writeExchangeCounts(who, world.deps).failed).toBe(0);
      expect(readExchangeCounts()?.people).toEqual(full(all));
    }
    world.reads.length = 0;
    writeExchangeCounts(who, world.deps);
    expect(world.reads).toEqual([]);
    expect(readExchangeCounts()?.people).toEqual(full(all));
  } finally {
    rmSync(EXCHANGE_COUNTS, { force: true });
  }
});

test("exchange-counts-built-on-quiet-night: a night where nothing moved reads no source but restamps `built`, so a report sees tonight's counts", () => {
  try {
    const world = periodWorld();
    world.set(october);
    writeExchangeCounts(resolve, world.deps);
    const counted = readExchangeCounts();
    const old = "2020-01-01T00:00:00.000Z";
    writeFileSync(EXCHANGE_COUNTS, JSON.stringify({ ...counted, built: old }));
    world.reads.length = 0;
    expect(writeExchangeCounts(resolve, world.deps).failed).toBe(0);
    expect(world.reads).toEqual([]);
    expect(readExchangeCounts()?.built).not.toBe(old);
    expect(readExchangeCounts()?.people).toEqual(counted?.people);
  } finally {
    rmSync(EXCHANGE_COUNTS, { force: true });
  }
});

test("last exchanges refresh on replacement, invalid data and removal", () => {
  const ref = "person:ann";
  const last = () => readLastExchanges()(ref);
  const rows = exchangeCountsOf(october);
  const file = {
    built: "2026-10-30T00:00:00.000Z",
    people: { [ref]: rows.toReversed() },
    sources: [],
  };
  try {
    expect(last()).toBeUndefined();
    writeFileSync(EXCHANGE_COUNTS, JSON.stringify(file));
    expect(last()).toBe(rows.at(-1)?.start);
    expect(readLastExchanges()("person:unknown")).toBeUndefined();
    writeFileSync(
      EXCHANGE_COUNTS,
      JSON.stringify({ ...file, people: { [ref]: rows.slice(0, 1) } })
    );
    expect(last()).toBe(rows[0]?.start);
    writeFileSync(EXCHANGE_COUNTS, JSON.stringify({ people: file.people }));
    expect(last()).toBeUndefined();
    writeFileSync(EXCHANGE_COUNTS, JSON.stringify(file));
    expect(last()).toBe(rows.at(-1)?.start);
  } finally {
    rmSync(EXCHANGE_COUNTS, { force: true });
  }
  expect(last()).toBeUndefined();
});
