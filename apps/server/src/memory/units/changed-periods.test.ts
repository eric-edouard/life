import { describe, expect, it, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SourceEvent } from "../../records/source";
import type { PeriodDeps, PeriodSource } from "./changed-periods";
import {
  monthRangesOf,
  monthSlicesOf,
  readChangedPeriods,
  readChatDirectory,
  readChatMonths,
  readPeriodEventsForChats,
} from "./changed-periods";
import { prepareChangedPeriods } from "./period-writer";

const ev = (id: string, at: string, chat = "+10"): SourceEvent => ({
  at,
  chat,
  fromMe: false,
  id,
  sender: chat,
  source: "whatsapp",
  text: `made-up ${id}`,
});

/** One made-up chat source: rows in arrival order (`incoming`), reads counted by range. */
function world(rows: SourceEvent[]) {
  const reads: string[] = [];
  const source: PeriodSource = {
    incoming: (from?: number) => ({
      end: rows.length,
      rows:
        from === undefined
          ? []
          : rows
              .slice(from)
              .map((e, i) => ({ at: e.at, id: e.id, row: from + i })),
    }),
    messageAt: (id) => {
      const e = rows.find((r) => r.id === id);
      return e && { first: e.at, last: e.at };
    },
    name: "whatsapp",
  };
  const deps: PeriodDeps = {
    path: join(mkdtempSync(join(tmpdir(), "periods-")), "p.sqlite"),
    read: (_name, since, before) => {
      reads.push(
        `${since.toISOString().slice(0, 10)}..${before?.toISOString().slice(0, 10) ?? ""}`
      );
      return rows.filter(
        (e) =>
          Date.parse(e.at) >= since.getTime() &&
          (!before || Date.parse(e.at) < before.getTime())
      );
    },
    sources: () => [source],
  };
  return { deps, reads, rows };
}

test("changed-periods: cold once, then only the months that moved, committed only when asked", () => {
  const w = world([
    ev("a", "2024-03-10T10:00:00.000Z"),
    ev("b", "2026-11-02T10:00:00.000Z", "+11"),
  ]);
  const prepared = prepareChangedPeriods("test", {}, w.deps);
  const first = readChangedPeriods("test", prepared);
  expect(first.cold).toBe(true);
  expect([...first.months].sort()).toEqual(["2024-03", "2026-11"]);
  prepared.commit(first.top);

  // Unchanged: no source read, nothing moved.
  w.reads.length = 0;
  const same = readChangedPeriods(
    "test",
    prepareChangedPeriods("test", {}, w.deps)
  );
  expect(same.cold).toBe(false);
  expect(same.months.size).toBe(0);
  expect(w.reads).toEqual([]);

  // A late message in an old month: that month is read, that month and chat move.
  w.rows.push(ev("c", "2024-03-20T10:00:00.000Z"));
  const late = readChangedPeriods(
    "test",
    prepareChangedPeriods("test", {}, w.deps)
  );
  expect([...late.months]).toEqual(["2024-03"]);
  expect([...late.chats]).toEqual(["whatsapp|+10"]);
  expect(w.reads).toEqual(["2024-02-29..2024-04-02"]);

  // Not committed: the same move is seen again; another consumer is cold on its own.
  expect([
    ...readChangedPeriods("test", prepareChangedPeriods("test", {}, w.deps))
      .months,
  ]).toEqual(["2024-03"]);
  expect(
    readChangedPeriods("other", prepareChangedPeriods("other", {}, w.deps)).cold
  ).toBe(true);
});

describe("prepared directory purity", (): void => {
  it("memory-reads-never-refresh-writes: prepared directory reads work with SQLite writes refused", (): void => {
    const w = world([ev("a", "2024-03-10T10:00:00.000Z")]);
    const prepared = prepareChangedPeriods("purity", {}, w.deps);
    prepared.db.run("pragma query_only = on");
    w.reads.length = 0;
    w.rows.push(ev("b", "2025-03-10T10:00:00.000Z"));
    const periods = readChangedPeriods("purity", prepared);
    expect([...periods.months]).toStrictEqual(["2024-03"]);
    expect(readChatDirectory((): string => "", prepared).failed).toStrictEqual(
      []
    );
    expect(w.reads).toEqual([]);
  });
});

test("a whole read holds one month at a time and tells each chat from all of them", () => {
  const rows = [
    // Old, at two months' edge, and dated after now: each is in the directory once.
    { ...ev("old", "1999-06-10T10:00:00.000Z"), chatName: "First name" },
    ev("edge", "2024-03-31T23:59:59.000Z"),
    { ...ev("next", "2024-04-01T00:00:00.000Z"), chatName: "Later name" },
    { ...ev("mine", "2024-05-02T10:00:00.000Z"), fromMe: true },
    ev("ahead", "2099-01-05T10:00:00.000Z"),
  ];
  const w = world(rows);
  let most = 0;
  const deps: PeriodDeps = {
    ...w.deps,
    read: (...args) => {
      const got = w.deps.read(...args);
      most = Math.max(most, got.length);
      return got;
    },
  };
  const { db, failed } = prepareChangedPeriods("test", {}, deps);
  expect(failed).toEqual([]);
  // A month with its day of slack, never the whole history.
  expect(most).toBe(2);
  const months = readChatMonths(db).get("whatsapp|+10") ?? [];
  expect(months).toHaveLength(new Set(months).size);
  expect(months).toContain("1999-06");
  expect(months).toContain("2099-01");
  expect(
    db.query("select chat_name, first_at, he_wrote, senders from chats").all()
  ).toEqual([
    {
      chat_name: "First name",
      first_at: "1999-06-10T10:00:00.000Z",
      he_wrote: 1,
      senders: '["+10"]',
    },
  ]);
});

test("month slices cover ranges without gaps or overlap", () => {
  const months = ["2024-03", "2024-04", "2024-05", "2024-08"];
  const ranges = monthRangesOf(months);
  const slices = monthSlicesOf(months);
  expect(slices).toHaveLength(4);
  expect(slices[0]?.since).toEqual(ranges[0]?.since);
  expect(slices[0]?.before).toEqual(slices[1]?.since);
  expect(slices[1]?.before).toEqual(slices[2]?.since);
  expect(slices[2]?.before).toEqual(ranges[0]?.before);
  expect(slices[3]).toEqual(ranges[1]);
});

test("chat period reads skip unused sources and filter each slice", () => {
  const rows: SourceEvent[] = [
    ev("m1", "2024-03-10T10:00:00.000Z", "+10"),
    ev("dup", "2024-03-31T23:59:00.000Z", "+10"),
    ev("dup", "2024-04-01T00:01:00.000Z", "+10"),
    ev("m2", "2024-04-01T00:00:00.000Z", "+10"),
    ev("noise", "2024-04-05T10:00:00.000Z", "+99"),
    ev("bad-time", "not-a-date", "+10"),
  ];
  const calls: string[] = [];
  const deps: PeriodDeps = {
    path: join(mkdtempSync(join(tmpdir(), "life-slices-")), "p.sqlite"),
    read: (name, since, before) => {
      calls.push(`${name}:${since.toISOString()}..${before?.toISOString()}`);
      if (name === "mail") {
        throw new Error("should not read unused source");
      }
      return rows.filter((r) => {
        const t = Date.parse(r.at);
        return (
          Number.isNaN(t) ||
          (t >= since.getTime() && (!before || t < before.getTime()))
        );
      });
    },
    sources: () => [{ name: "mail" }, { name: "whatsapp" }],
  };
  const res = readPeriodEventsForChats(
    new Map([["whatsapp|+10", ["2024-03", "2024-04"]]]),
    deps
  );
  expect(res.failed).toEqual([]);
  expect(calls).toHaveLength(2);
  expect(res.events.map((e) => e.id)).toEqual(["m1", "dup", "bad-time", "m2"]);
});
