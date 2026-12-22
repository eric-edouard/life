import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import * as logs from "../../core/log";
import { setSettings } from "../../core/settings";
import * as words from "../../memory/reads/words";
import { LEDGER } from "../../memory/store/memory-paths";
import * as gather from "../../memory/units/gather";
import * as registry from "../../memory/units/sources";
import { LedgerEntry } from "../../records/ledger-entry";
import { ana } from "../../test-data/draft-sources";
import { action } from "../../test-data/record-fixtures";
import {
  ActivityQuery,
  layerOf,
  readActivityContent,
  readActivityEvents,
  readActivitySummary,
} from "./host-activity";

// Everything the host does, at three levels, from a made-up log and made-up acts.

const UNIT = "unit_aaaaaaaaaaaa";
let dir = "";
const line = (at: string, kind: string, own: object = {}) =>
  JSON.stringify({ category: ["life"], kind, msg: kind, time: at, ...own });
const log = (day: string, lines: string[]) =>
  writeFileSync(join(dir, `${day}.jsonl`), `${lines.join("\n")}\n`);
const eventsOf = (q: Record<string, string> = {}) =>
  readActivityEvents(ActivityQuery.parse(q), dir);
/** Every page of a query, to its end. */
async function readAll(q: Record<string, string>) {
  const pages: Awaited<ReturnType<typeof eventsOf>>[] = [];
  let cursor: string | null | undefined;
  do {
    const page = await eventsOf({
      ...q,
      ...(typeof cursor === "string" && { cursor }),
    });
    pages.push(page);
    ({ cursor } = page);
  } while (typeof cursor === "string");
  return pages.map((p) => p.events);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "activity-"));
  rmSync(LEDGER, { force: true });
});
afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
  rmSync(LEDGER, { force: true });
  setSettings({ memory: null });
});

test("a run's layer is its step's, any other line's is its kind's, and a retired kind is the host's", () => {
  expect(
    [
      { kind: "run.end", step: "archive.gmail" },
      { kind: "run.end", step: "memory.extract" },
      { kind: "run.end", step: "backup" },
      { kind: "agent-service.turn" },
      { kind: "memory.units", step: "archive.gmail" },
      { kind: "watch.index" },
    ].map(layerOf)
  ).toStrictEqual(["capture", "memory", "host", "agents", "memory", "host"]);
});

test("a day by the hour: items by their own date and source, units written and failures; a hidden source and one that failed are never a quiet day", async () => {
  setSettings({ memory: { hiddenSources: ["line"] } });
  const at = (h: number) => new Date(2026, 9, 16, h, 5).toISOString();
  const readOf = (name: "line" | "whatsapp", hours: number[]) => ({
    events: hours.map((h) => ana({ at: at(h) })),
    s: { ...registry.sourceOf(name), read: () => [] },
  });
  const sources = spyOn(gather, "readSourceEvents").mockResolvedValue({
    failed: ["gmail"],
    read: [readOf("whatsapp", [9, 9, 11]), readOf("line", [9])],
  });
  log(at(9).slice(0, 10), [
    line(at(9), "memory.units", {
      source: "whatsapp",
      units: [UNIT, "unit_b"],
    }),
    line(at(9), "run.error", { level: "error", step: "backup" }),
    "not a line",
  ]);
  try {
    const { hours, unreadable } = await readActivitySummary("2026-10-16", dir);
    expect(unreadable).toStrictEqual(["gmail"]);
    // An export's messages came in the day he imported it: its whole file is never parsed for one day's count.
    expect(sources.mock.calls[0]?.[2]?.some((s) => s.imported === true)).toBe(
      false
    );
    expect(
      hours.map((h) => [
        h.layer,
        h.source,
        h.items,
        h.units,
        h.lines,
        h.failures,
      ])
    ).toStrictEqual([
      ["capture", "whatsapp", 2, 0, 0, 0],
      ["host", undefined, 0, 0, 1, 1],
      ["memory", "whatsapp", 0, 2, 1, 0],
      ["capture", "whatsapp", 1, 0, 0, 0],
    ]);
  } finally {
    sources.mockRestore();
  }
});

test("every line once, newest first, across pages and days, with what Life did on his word between them", async () => {
  mkdirSync(dirname(LEDGER), { recursive: true });
  // Two acts at one instant, on the line a page of two ends at.
  appendJsonl(LEDGER, LedgerEntry, [
    action({ at: "2026-10-16T10:00:00.000Z" }),
    action({ at: "2026-10-16T10:00:00.000Z", id: "entry_bbbbbbbbbbbb" }),
  ]);
  log("2026-10-15", [line("2026-10-15T08:00:00.000Z", "sync.pull")]);
  log("2026-10-16", [
    line("2026-10-16T09:00:00.000Z", "mcp.call"),
    line("2026-10-16T10:00:00.000Z", "model.run"),
    line("2026-10-16T11:00:00.000Z", "email.sent", { id: "own" }),
  ]);
  const pages = await readAll({ limit: "2" });
  expect(
    pages.map((p) => p.map((e) => `${e.kind} ${e.at.slice(8, 13)}`))
  ).toStrictEqual([
    ["email.sent 16T11", "model.run 16T10", "act 16T10", "act 16T10"],
    ["mcp.call 16T09", "sync.pull 15T08"],
  ]);
  const all = pages.flat();
  expect(new Set(all.map((e) => e.id)).size).toBe(all.length);
  // The line keeps its own id beside the event's.
  expect(all[0]).toMatchObject({ line: { id: "own" } });
});

test("events narrow to a layer, a source or an id, and only an agents' or a whole read holds acts", async () => {
  mkdirSync(dirname(LEDGER), { recursive: true });
  appendJsonl(LEDGER, LedgerEntry, [
    action({ at: "2026-10-16T10:30:00.000Z" }),
  ]);
  log("2026-10-16", [
    line("2026-10-16T09:00:00.000Z", "memory.units", {
      source: "whatsapp",
      units: [UNIT],
    }),
    line("2026-10-16T10:00:00.000Z", "matter.written", {
      matter: "matter_a",
      units: [UNIT],
    }),
    line("2026-10-16T11:00:00.000Z", "agent-service.turn", {
      matter: "matter_a",
    }),
  ]);
  const kinds = async (q: Record<string, string>) =>
    (await readAll(q)).flat().map((e) => e.kind);
  expect(await kinds({ id: UNIT })).toStrictEqual([
    "matter.written",
    "memory.units",
  ]);
  expect(await kinds({ id: "matter_a" })).toStrictEqual([
    "agent-service.turn",
    "matter.written",
  ]);
  expect(await kinds({ source: "whatsapp" })).toStrictEqual(["memory.units"]);
  expect(await kinds({ layer: "memory" })).toStrictEqual([
    "matter.written",
    "memory.units",
  ]);
  expect(await kinds({ layer: "agents" })).toStrictEqual([
    "agent-service.turn",
    "act",
  ]);
  expect(ActivityQuery.safeParse({ cursor: "nonsense" }).success).toBe(false);
});

test("an act's words are its content alone, never its event's", async () => {
  mkdirSync(dirname(LEDGER), { recursive: true });
  const [first, second] = [
    action({ at: "2026-10-16T10:00:00.000Z" }),
    action({ at: "2026-10-16T10:00:00.000Z", id: "entry_bbbbbbbbbbbb" }),
  ];
  appendJsonl(LEDGER, LedgerEntry, [first, second]);
  log("2026-10-16", [line("2026-10-16T09:00:00.000Z", "mcp.call")]);
  const acts = (await eventsOf()).events.filter((e) => e.kind === "act");
  for (const act of acts) {
    expect(Object.keys(act).toSorted()).toStrictEqual([
      "act",
      "at",
      "id",
      "kind",
      "layer",
    ]);
  }
  const opened = await Promise.all(acts.map((a) => readActivityContent(a.id)));
  expect(
    opened.map((o) => o && "what" in o && o.what.length > 0)
  ).toStrictEqual([true, true]);
  expect(new Set(opened.map((o) => o && "ref" in o && o.ref)).size).toBe(2);
});

test("a unit's words come through fetch's own reader, a page at a time; any other id opens nothing", async () => {
  const fetched = spyOn(words, "readFetch").mockResolvedValue("(deleted)");
  try {
    expect(await readActivityContent(UNIT, 40)).toStrictEqual({
      id: UNIT,
      text: "(deleted)",
    });
    expect(fetched.mock.calls).toStrictEqual([[UNIT, 40]]);
    for (const id of [
      "matter_a",
      "whatsapp:x",
      "act:0:never",
      "act:0:2026-10-16T10:00:00.000Z",
      "",
    ]) {
      expect(await readActivityContent(id)).toBeUndefined();
    }
    expect(fetched).toHaveBeenCalledTimes(1);
  } finally {
    fetched.mockRestore();
  }
});

test("a source that fails is answered, never logged: a refresh would fill the log it shows", async () => {
  const logged = spyOn(logs, "log");
  const ready = spyOn(registry, "readySources").mockReturnValue([
    {
      ...registry.sourceOf("line"),
      read: () => {
        throw new Error("locked");
      },
    },
  ]);
  try {
    const { hours, unreadable } = await readActivitySummary("2026-10-16", dir);
    expect([hours, unreadable]).toStrictEqual([[], ["line"]]);
    expect(logged).not.toHaveBeenCalled();
  } finally {
    ready.mockRestore();
    logged.mockRestore();
  }
});
