import { describe, expect, it, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SourceEvent } from "../../records/source";
import type { PeriodDeps, PeriodSource } from "./changed-periods";
import { readChangedPeriods, readChatDirectory } from "./changed-periods";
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
    w.rows.push(ev("b", "2025-03-10T10:00:00.000Z"));
    const periods = readChangedPeriods("purity", prepared);
    expect([...periods.months]).toStrictEqual(["2024-03"]);
    expect(readChatDirectory((): string => "", prepared).failed).toStrictEqual(
      []
    );
    expect(w.reads).toHaveLength(1);
  });
});
