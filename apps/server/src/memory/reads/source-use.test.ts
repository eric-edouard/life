import { expect, test } from "bun:test";

import type { LogEvent } from "../../core/log";
import type { Descriptor } from "../../sources/shared/contract";
import { sourceUseLine, sourceUseOf, sourceUseText } from "./source-use";

const read = () => [];
const chat: Descriptor = {
  incoming: () => ({ end: 0, rows: [] }),
  kind: "chat",
  label: "WhatsApp",
  name: "whatsapp",
  onMap: false,
  read,
  silentAfter: 1,
};
const notes: Descriptor = {
  kind: "own_writing",
  label: "Notes",
  name: "notes",
  onMap: false,
  read,
  silentAfter: 1,
};
const voice: Descriptor = {
  kind: "voice",
  label: "Pendant",
  name: "voice",
  onMap: false,
  silentAfter: 1,
};

// A run's id is its start instant.
const N = "2026-11-17T00-31-00.000Z";
const X = "2026-11-17T00-40-00.000Z";
const C = "2026-11-18T09-00-00.000Z";
const run = (kind: string, step: string, at: string, id: string) => ({
  at,
  kind,
  run: id,
  step,
});
const call = (at: string, id: string, more: Record<string, unknown>) => ({
  at,
  engine: "openrouter",
  kind: "model.run",
  run: id,
  step: "",
  tokens: { cached: 0, input: 900, output: 100 },
  ...more,
});

test("source use: items and units a day as median and max, reads per unit, a call split over its sources by unit share, the memory row, calls not reported, a step grouped under its night", () => {
  const events = [
    run("run.start", "memory.nightly", "2026-11-17T00:31:00.000Z", N),
    run("run.start", "memory.extract", "2026-11-17T00:40:00.000Z", X),
    // Three whatsapp chat-days and one recorded conversation-day: a quarter of it is the pendant's.
    call("2026-11-17T00:41:00.000Z", X, {
      costUsd: 0.4,
      reads: { voice: 1, whatsapp: 3 },
    }),
    run("run.end", "memory.extract", "2026-11-17T00:45:00.000Z", X),
    run("run.end", "memory.nightly", "2026-11-17T00:50:00.000Z", N),
    // By hand, its router's reply without its cost: not reported.
    run("run.start", "memory.closeness", "2026-11-18T09:00:00.000Z", C),
    call("2026-11-18T09:01:00.000Z", C, { reads: { memory: 5 } }),
  ] as LogEvent[];
  const unitDays = [
    { date: "2026-11-16", items: 40, source: "whatsapp", units: 4 },
    { date: "2026-11-17", items: 10, source: "whatsapp", units: 2 },
    { date: "2026-11-17", items: 300, source: "voice", units: 1 },
  ];
  const days = ["2026-11-16", "2026-11-17", "2026-11-18"];
  const use = sourceUseOf(events, unitDays, [chat, notes, voice], days);
  const of = (s: string) => use.find((u) => u.source === s);
  expect(use.map((u) => u.source)).toEqual([
    "whatsapp",
    "notes",
    "voice",
    "memory",
  ]);
  expect(of("whatsapp")).toMatchObject({
    // 40, 10 and a day with none.
    items: { max: 40, median: 10 },
    model: [{ calls: 1, step: "extract (nightly)" }],
    modelFree: ["gather", "CHATS", "SEARCHED", "WITH_PEOPLE", "events"],
    notReported: 0,
    readsPerUnit: 0.5,
    units: { max: 4, median: 2 },
    unitsRead: 3,
  });
  expect(of("whatsapp")?.usdADay).toBeCloseTo(0.1);
  expect(of("whatsapp")?.usdWorstDay).toBeCloseTo(0.3);
  expect(of("whatsapp")?.tokensADay).toBeCloseTo(250);
  expect(of("voice")?.usdWorstDay).toBeCloseTo(0.1);
  expect(of("voice")?.readsPerUnit).toBe(1);
  // A source with units read by no model call shows its model-free readers alone.
  expect(of("notes")).toMatchObject({
    model: [],
    modelFree: ["gather", "OWN_WRITING", "SEARCHED"],
    readsPerUnit: null,
    unitsRead: 0,
  });
  expect(of("memory")).toMatchObject({
    model: [{ calls: 1, step: "closeness (alone)" }],
    modelFree: [],
    notReported: 1,
    unitsRead: 5,
    usdADay: 0,
  });
  const text = sourceUseText(use, 3);
  expect(text).toContain("model: extract (nightly) ×1");
  expect(text).toContain("Agent turns: not counted here");
  expect(sourceUseLine(use)).toEqual([
    "By source, last 24 h: whatsapp $0.10 (3 units read), voice $0.03 (1 units read), memory $0.00 (5 units read, 1 not reported)",
  ]);
});

test("source use: one step's single-source calls of a day are each charged to their own source", () => {
  const events = [
    run("run.start", "memory.exchange-reads", "2026-11-17T00:40:00.000Z", X),
    call("2026-11-17T00:41:00.000Z", X, {
      costUsd: 0.01,
      reads: { whatsapp: 10 },
    }),
    call("2026-11-17T00:42:00.000Z", X, {
      costUsd: 0.5,
      reads: { imessage: 1 },
    }),
    run("run.end", "memory.exchange-reads", "2026-11-17T00:45:00.000Z", X),
  ] as LogEvent[];
  const imessage = {
    ...chat,
    label: "iMessage",
    name: "imessage",
  };
  const use = sourceUseOf(events, [], [chat, imessage], ["2026-11-17"]);
  expect(use.find((u) => u.source === "whatsapp")?.usdADay).toBeCloseTo(0.01);
  expect(use.find((u) => u.source === "imessage")?.usdADay).toBeCloseTo(0.5);
});

test("source use: each call split by its own units' share, never pooled with another call of the same sources", () => {
  const events = [
    run("run.start", "memory.extract", "2026-11-17T00:40:00.000Z", X),
    call("2026-11-17T00:41:00.000Z", X, {
      costUsd: 1,
      reads: { voice: 1, whatsapp: 9 },
    }),
    call("2026-11-17T00:42:00.000Z", X, {
      costUsd: 9,
      reads: { voice: 9, whatsapp: 1 },
    }),
    run("run.end", "memory.extract", "2026-11-17T00:45:00.000Z", X),
  ] as LogEvent[];
  const use = sourceUseOf(events, [], [chat, voice], ["2026-11-17"]);
  const usd = (s: string) => use.find((u) => u.source === s)?.usdADay;
  // 0.9 + 0.9 and 0.1 + 8.1.
  expect(usd("whatsapp")).toBeCloseTo(1.8);
  expect(usd("voice")).toBeCloseTo(8.2);
});
