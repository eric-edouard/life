import { expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import type { SourceEvent } from "../records/source";
import { lastYearsOf } from "./closeness";
import {
  exchangeCountsOf,
  hisChatsOf,
  pairCountsOf,
  readExchangeCounts,
  writeExchangeCounts,
} from "./exchange-counts";
import { EXCHANGE_COUNTS } from "./memory-files";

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
    heAnswersIn: 10,
    heOpened: 2,
    sent: 3,
    sentDeleted: 0,
    theyAnswerIn: 2,
    theyOpened: 1,
  });
  // The persona's input hashes this text (`inputsOf`): a moved key would rebuild every persona.
  expect(Object.keys(c)).toEqual([
    "got",
    "gotDeleted",
    "heOpened",
    "sent",
    "sentDeleted",
    "theyOpened",
    "days",
    "heAnswersIn",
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
    heOpened: 3,
    sent: 4,
    theyAnswerIn: 30,
  });
});

test("the last years of a longer read are what a read from there gives", () => {
  const old = msg("2019-01-01", 0, true);
  const all = { events: [old, ...october], failed: [], since: new Date(0) };
  expect(lastYearsOf(all).events).toEqual(october);
  expect(lastYearsOf(all).since.getTime()).toBeGreaterThan(Date.parse(old.at));
});

test("the file is rewritten whole; a failed source or an unreadable message leaves the last one; another shape reads as none", () => {
  try {
    expect(readExchangeCounts()).toBeNull();
    expect(
      writeExchangeCounts({ events: october, failed: [] }, resolve)
    ).toEqual({ exchanges: 3, failed: 0 });
    const first = readExchangeCounts();
    expect(first?.people["person:ann"]).toHaveLength(3);
    expect(first?.sources).toContain("told-life"); // the test data's one source with people
    // A source that could not be read: nothing is written, the counts never miss a source.
    expect(
      writeExchangeCounts({ events: [], failed: ["mail"] }, resolve)
    ).toEqual({ exchanges: 0, failed: 1 });
    expect(readExchangeCounts()).toEqual(first);
    // A message whose time no one can read: logged, never thrown (the night goes on), and the last file stands.
    expect(
      writeExchangeCounts(
        { events: [{ ...msg("2026-10-03", 0, true), at: "soon" }], failed: [] },
        resolve
      )
    ).toEqual({ exchanges: 0, failed: 1 });
    expect(readExchangeCounts()).toEqual(first);
    writeFileSync(EXCHANGE_COUNTS, JSON.stringify({ people: {} }));
    expect(readExchangeCounts()).toBeNull();
  } finally {
    rmSync(EXCHANGE_COUNTS, { force: true });
  }
});

test("his chats: a one-to-one chat he wrote in, resolved or not; never a group, a chat he only received, or bulk", () => {
  const stranger = { chat: "+2", sender: "+2" };
  expect(
    hisChatsOf([
      ...october,
      msg("2026-10-03", 0, false, stranger),
      msg("2026-10-03", 5, true, stranger),
      msg("2026-10-04", 0, false, { chat: "+3", sender: "+3" }),
      msg("2026-10-04", 0, true, { chat: "120363@g.us" }),
      msg("2026-10-04", 1, false, { chat: "120363@g.us", sender: "+4" }),
      msg("2026-10-05", 0, true, { bulk: true, chat: "+5" }),
    ])
  ).toEqual(["+1", "+2"]);
});
