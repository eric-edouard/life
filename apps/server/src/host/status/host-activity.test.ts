import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import * as logs from "../../core/log";
import { setSettings } from "../../core/settings";
import * as corrections from "../../memory/corrections/corrections";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import { INDEX, LEDGER, UNITS } from "../../memory/store/memory-paths";
import * as gather from "../../memory/units/gather";
import * as registry from "../../memory/units/sources";
import { LedgerEntry } from "../../records/ledger-entry";
import { Unit } from "../../records/unit";
import { buildIndex } from "../../test-data/build-index";
import { ana } from "../../test-data/draft-sources";
import { action, unit } from "../../test-data/record-fixtures";
import {
  conversation,
  pageFixture,
  turnFixture,
} from "../../test-data/store-fixtures";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { apply } from "../../voice-server/voice-server-feed";
import { openStore, WATCH } from "../../voice-server/voice-store";
import { turnRef } from "../../voice-server/voice-turns";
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
  const readOf = (name: "whatsapp", hours: number[]) => ({
    events: hours.map((h) => ana({ at: at(h) })),
    s: { ...registry.sourceOf(name), read: () => [] },
  });
  const ready = spyOn(registry, "readySources").mockReturnValue(
    (["claude", "gmail", "line", "whatsapp"] as const).map((name) => ({
      ...registry.sourceOf(name),
      read: () => [],
    }))
  );
  const sources = spyOn(gather, "readSourceEvents").mockImplementation(
    (_ranges, _safely, asked) =>
      Promise.resolve(
        asked?.[0]?.name === "gmail"
          ? { failed: ["gmail"], read: [] }
          : { failed: [], read: [readOf("whatsapp", [9, 9, 11])] }
      )
  );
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
    // One source at a time, so that no read of a day holds the process for all of them.
    expect(
      sources.mock.calls.map((call) => call[2]?.map((s) => s.name))
    ).toEqual([["gmail"], ["whatsapp"]]);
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
    ready.mockRestore();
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

test("acts past the log's end, or with no log at all, still page to the last, `limit` at a time", async () => {
  mkdirSync(dirname(LEDGER), { recursive: true });
  const hours = ["11", "10", "09", "08", "07"];
  appendJsonl(
    LEDGER,
    LedgerEntry,
    hours
      .map((h, i) =>
        action({
          at: `2026-10-16T${h}:00:00.000Z`,
          id: `entry_${String(i).repeat(12)}`,
        })
      )
      .toReversed()
  );
  const hoursOf = async () =>
    (await readAll({ limit: "2" })).map((p) =>
      p.map((e) => `${e.kind} ${e.at.slice(11, 13)}`)
    );
  expect(await hoursOf()).toStrictEqual([
    ["act 11", "act 10"],
    ["act 09", "act 08"],
    ["act 07"],
  ]);
  log("2026-10-16", [
    line("2026-10-16T09:30:00.000Z", "mcp.call"),
    line("2026-10-16T10:30:00.000Z", "model.run"),
  ]);
  const pages = await hoursOf();
  expect(pages.flat()).toStrictEqual([
    "act 11",
    "model.run 10",
    "act 10",
    "mcp.call 09",
    "act 09",
    "act 08",
    "act 07",
  ]);
  expect(pages.every((p) => p.length <= 4)).toBe(true);
});

test("lines written slightly out of order never bring an act back on a later page", async () => {
  mkdirSync(dirname(LEDGER), { recursive: true });
  appendJsonl(LEDGER, LedgerEntry, [
    action({ at: "2026-10-16T09:00:00.000Z" }),
    action({ at: "2026-10-16T10:00:02.000Z", id: "entry_bbbbbbbbbbbb" }),
  ]);
  log(
    "2026-10-16",
    ["00.000", "02.500", "03.000", "01.000", "05.000"].map((s) =>
      line(`2026-10-16T10:00:${s}Z`, "mcp.call")
    )
  );
  const ids = (await readAll({ limit: "2" })).flat().map((e) => e.id);
  expect([ids.length, new Set(ids).size]).toStrictEqual([7, 7]);
});

test("days whose files hold no whole line never end the log early", async () => {
  for (const day of ["2026-10-14", "2026-10-15", "2026-10-16"]) {
    writeFileSync(join(dir, `${day}.jsonl`), '{"kind":"torn');
  }
  log("2026-10-13", [line("2026-10-13T09:00:00.000Z", "mcp.call")]);
  expect((await readAll({})).flat().map((e) => e.kind)).toStrictEqual([
    "mcp.call",
  ]);
});

test("spoken turns count by their own instant, without one he deleted or a conversation he deleted", async () => {
  const at = (h: number) => new Date(2026, 9, 16, h, 5).toISOString();
  const spoken = (id: string, h: number) =>
    conversation(id, { endAt: at(h), startAt: at(h) });
  const store = openStore();
  apply(
    store,
    pageFixture({
      conversations: [spoken("kept", 9), spoken("gone", 9), spoken("next", 34)],
      turns: [
        turnFixture(0, at(9), null, null, "kept"),
        turnFixture(1, at(9), null, null, "kept"),
        turnFixture(2, at(9), null, null, "gone"),
        turnFixture(3, at(34), null, null, "next"),
      ],
    })
  );
  voiceDbOf(store).run("update feed_state set refolding = 0 where id = 1");
  store.close();
  const on = spyOn(registry, "listening").mockReturnValue(true);
  const deleted = spyOn(corrections, "deletionsNow").mockReturnValue({
    ...NO_DELETIONS,
    refs: new Set(["gone", turnRef("job-1", 1, at(9))]),
  });
  try {
    const { hours, unreadable } = await readActivitySummary("2026-10-16", dir);
    expect(unreadable).toStrictEqual([]);
    expect(hours.map((h) => [h.source, h.items])).toStrictEqual([["voice", 1]]);
  } finally {
    deleted.mockRestore();
    on.mockRestore();
    rmSync(WATCH, { force: true, recursive: true });
  }
});

test("a unit opens in words until he hides its source or deletes it; any other id opens nothing", async () => {
  const day = "2031-04-02";
  const stored = unit({ date: day, id: UNIT, title: "Pier plans with Sam" });
  const path = join(UNITS, `${day}.jsonl`);
  mkdirSync(UNITS, { recursive: true });
  appendJsonl(path, Unit, [stored]);
  const none = {
    corrections: [],
    live: new Set<string>(),
    retired: new Map(),
    standing: new Map(),
  };
  buildIndex([], INDEX, none, [{ unit: stored }]);
  const textOf = async () => {
    const found = await readActivityContent(UNIT);
    return found && "text" in found ? found.text : undefined;
  };
  try {
    expect(await textOf()).toContain("Pier plans");
    setSettings({ memory: { hiddenSources: [stored.source] } });
    expect(await textOf()).not.toContain("Pier plans");
    setSettings({ memory: null });
    const deleted = spyOn(corrections, "deletionsNow").mockReturnValue({
      ...NO_DELETIONS,
      refs: new Set([UNIT]),
    });
    expect(await textOf()).not.toContain("Pier plans");
    deleted.mockRestore();
    for (const id of [
      "matter_a",
      "whatsapp:x",
      "act:0123456789abcdef:never",
      "act:0123456789abcdef:2026-10-16T10:00:00.000Z",
      "",
    ]) {
      expect(await readActivityContent(id)).toBeUndefined();
    }
  } finally {
    rmSync(path, { force: true });
  }
});

test("a source that fails is answered, never logged: a refresh would fill the log it shows", async () => {
  const logged = spyOn(logs, "log");
  const ready = spyOn(registry, "readySources").mockReturnValue([
    {
      ...registry.sourceOf("line"),
      kind: "chat",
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
