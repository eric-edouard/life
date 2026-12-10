import { expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { appendJsonl } from "../../core/files";
import { setSettings, settings } from "../../core/settings";
import { buildIndex } from "../../memory/search/index-writer";
import {
  CORRECTIONS,
  EPISODES,
  INDEX,
  UNITS,
} from "../../memory/store/memory-paths";
import { Episode } from "../../records/episode";
import { Correction } from "../../records/observation";
import { Unit } from "../../records/unit";
import { madeBy, unit } from "../../test-data/record-fixtures";
import type { GoogleCalendar } from "./google-calendar";
import { syncPast } from "./past-calendar";

test("full Past sync after deleting the only fold anchor refreshes on verified bounds, else withdraws the stale event", async () => {
  const day = "2025-10-26"; // Lisbon repeats 01:00.
  const at = (hm: string) => `${day}T${hm}:00.000Z`;
  const now = new Date(at("08:00"));
  const anchor = unit({
    date: day,
    end: at("01:30"),
    start: at("01:20"),
    summary: "Deleted detail",
    title: "Fold anchor",
  });
  const other = unit({
    date: day,
    end: at("00:51"),
    id: "unit_000000000002",
    start: at("00:50"),
    title: "Surviving note",
  });
  const episode: Episode = {
    copies: [],
    day,
    end: `${day} 01:30`,
    id: "ep_000000000001",
    importance: 1,
    madeBy,
    people: [],
    place: null,
    schemaVersion: 1,
    start: `${day} 01:20`,
    title: "Workshop",
    units: [anchor.id, other.id],
    what: "At the workshop.",
    within: null,
  };
  type Fields = Parameters<GoogleCalendar["create"]>[0];
  let event: { fields: Fields; props: Record<string, string> } | undefined;
  const calendar = spyOn(
    await import("./google-calendar"),
    "googleCalendar"
  ).mockReturnValue({
    create: (fields, props) => {
      event = { fields, props };
      return Promise.resolve("past-event");
    },
    list: () =>
      Promise.resolve(
        event
          ? [
              {
                allDay: false,
                id: "past-event",
                props: event.props,
                published: {
                  from: event.fields.from,
                  timing: undefined,
                  to: event.fields.to,
                },
              },
            ]
          : []
      ),
    read: () => Promise.resolve(null),
    remove: () => {
      event = undefined;
      return Promise.resolve();
    },
    removeOwned: () => Promise.resolve(null),
    retag: () => Promise.resolve(),
    update: (_id, fields, props) => {
      event = { fields, props };
      return Promise.resolve();
    },
  });
  const visits = spyOn(
    await import("../../sources/voice-server/voice-server-places"),
    "visits"
  ).mockResolvedValue([]);
  const before = settings();
  const file = `${day}.jsonl`;
  try {
    setSettings({
      pastCalendar: { account: "test@example.com", calendar: "test" },
      sources: [],
    });
    mkdirSync(dirname(INDEX), { recursive: true });
    appendJsonl(join(EPISODES, file), Episode, [episode]);
    appendJsonl(join(UNITS, file), Unit, [anchor, other]);
    buildIndex([], INDEX, {
      corrections: [],
      live: new Set(),
      retired: new Map(),
      standing: new Map(),
    });
    expect(await syncPast(undefined, now)).toMatchObject({ written: 1 });
    expect(event?.fields.description).toContain("Fold anchor: Deleted detail");
    const stale = event;
    if (!stale) {
      throw new Error("missing published event");
    }
    appendJsonl(CORRECTIONS, Correction, [
      Correction.parse({
        at: now.toISOString(),
        kind: "deleted",
        refs: [anchor.id],
        said: "remove",
        schemaVersion: 1,
        withSources: false,
      }),
    ]);
    expect(await syncPast(undefined, now)).toMatchObject({
      removed: 0,
      written: 1,
    });
    expect(event?.fields).toMatchObject({ from: at("01:20"), to: at("01:30") });
    expect(event?.fields.description).toContain("Surviving note");
    expect(event?.fields.description).not.toContain("Fold anchor");
    expect(event?.fields.description).not.toContain("Deleted detail");
    expect(await syncPast(undefined, now)).toMatchObject({
      removed: 0,
      written: 0,
    });
    // The same stale event with bounds outside both occurrences cannot lend a time to the episode.
    event = {
      ...stale,
      fields: { ...stale.fields, from: at("02:20"), to: at("02:30") },
    };
    expect(await syncPast(undefined, now)).toMatchObject({
      removed: 1,
      written: 0,
    });
    expect(event).toBeUndefined();
    expect(await syncPast(undefined, now)).toMatchObject({
      events: 0,
      written: 0,
    });
  } finally {
    visits.mockRestore();
    calendar.mockRestore();
    setSettings({ ...before, pastCalendar: before.pastCalendar ?? null });
    for (const path of [
      join(EPISODES, file),
      join(UNITS, file),
      INDEX,
      CORRECTIONS,
    ]) {
      rmSync(path, { force: true });
    }
  }
});
