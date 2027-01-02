import { expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { Episode } from "../../records/episode";
import type { Observation } from "../../records/observation";
import { buildIndex } from "../../test-data/build-index";
import { PAYMENTS_FIXTURE } from "../../test-data/payments-fixture";
import { madeBy, unit } from "../../test-data/record-fixtures";
import type { Draft } from "../appointments/calendar-events";
import { reconcile } from "../appointments/calendar-events";
import { readBy } from "../episodes/read-episodes";
import { EPISODES, INDEX, UNITS } from "../store/memory-paths";
import { dayLines } from "./day-format";
import { described, drafts, readPastEvents, writtenOf } from "./past-events";
import { readDayParts } from "./read-day";

const episode = (over: Partial<Episode> = {}): Episode => ({
  copies: [],
  day: "2026-10-20",
  end: "2026-10-20 21:30",
  id: "ep_000000000001",
  importance: 1,
  madeBy,
  people: [
    { ref: "person:bastien", role: "with" },
    { ref: "unknown:Kofi", role: "organizer" },
  ],
  place: null,
  schemaVersion: 1,
  start: "2026-10-20 20:00",
  title: "Dinner with Bastien",
  units: ["unit_000000000001"],
  what: "They eat out.",
  within: null,
  ...over,
});

const known = {
  nameOf: (r: string) => (r === "person:bastien" ? "Bastien" : r.slice(8)),
  noted: new Map([["unit_000000000001", ["Bastien moves in March."]]]),
  units: new Map([["unit_000000000001", unit({ title: "Dinner talk" })]]),
};
const now = new Date("2026-10-21T12:00:00Z");
const draftsOf = (eps: Episode[]) =>
  drafts(eps, { ...known, byEpisode: readBy(eps) }, now).events;

const wanted = async (at: Date, since = new Date("2000-01-01T00:00:00Z")) =>
  (await readPastEvents(at, since))?.();

test("episodes that ended 2 h ago go on the calendar, timed in his zone then, what happened first; a fact sits under its unit's episode only", () => {
  const [d, trip, ...rest] = draftsOf([
    episode(),
    // The trip holding the dinner: the dinner's fact is the dinner's (`readBy`).
    episode({
      end: "2026-10-20 23:00",
      id: "ep_000000000002",
      place: "Lille",
      start: "2026-10-20 08:00",
      title: "Trip to Lille",
      units: ["unit_000000000001", "unit_000000000002"],
    }),
    episode({
      id: "ep_000000000003",
      start: "2026-10-22 09:00",
      units: ["unit_000000000003"],
    }),
    episode({
      end: "2026-10-21 12:30",
      id: "ep_000000000004",
      start: "2026-10-21 12:00",
      units: ["unit_000000000004"],
    }),
  ]);
  expect(rest).toEqual([]);
  expect(trip?.text).not.toContain("Bastien moves in March.");
  expect(trip?.summary).toBe("Trip to Lille");
  // Africa/Lagos (UTC+1) from 19 Oct in the test zones.
  expect(d).toMatchObject({
    allDay: false,
    from: "2026-10-20T19:00:00.000Z",
    of: "ep_000000000001",
    to: "2026-10-20T20:30:00.000Z",
  });
  expect(d?.text).toStartWith("They eat out.");
  expect(d?.text).toContain("with Bastien; organizer Kofi.");
  expect(d?.text).toContain("- Bastien moves in March.");
  expect(d?.text).toContain("Dinner talk");
});

test("no time is a whole day, no end an hour, and the hash follows what is shown", () => {
  const [day] = draftsOf([episode({ end: null, start: "2026-10-19" })]);
  expect(day).toMatchObject({
    allDay: true,
    from: "2026-10-19",
    to: "2026-10-20",
  });
  const [open] = draftsOf([episode({ end: null })]);
  expect(open?.to).toBe("2026-10-20T20:00:00.000Z");
  const [a] = draftsOf([episode()]);
  const [b] = draftsOf([episode({ title: "Dinner with Bastien and Kofi" })]);
  const aAgain = draftsOf([episode()])[0]?.hash;
  expect(aAgain).toBeDefined();
  expect(a?.hash).toBe(aAgain);
  expect(a?.hash).not.toBe(b?.hash);
});

test("a big episode keeps its event beside the smaller ones inside it (the night out dropped for a chat, 1 Nov)", () => {
  const night = episode({
    end: "2026-10-20 23:30",
    start: "2026-10-20 20:00",
    title: "Night out",
  });
  const chat = episode({
    end: "2026-10-20 21:07",
    id: "ep_000000000002",
    start: "2026-10-20 21:00",
    title: "Chat",
  });
  expect(draftsOf([night, chat]).map((d) => d.summary)).toEqual([
    "Night out",
    "Chat",
  ]);
});

test("a sync of recent days drafts what the whole sync drafts of the episodes ending after its start", async () => {
  const line = (over: Partial<Episode>) => `${JSON.stringify(episode(over))}\n`;
  // ep 2 was read on two days: its old line's units come along.
  const days = {
    "2026-10-18": [
      line({
        day: "2026-10-18",
        end: "2026-10-18 21:00",
        start: "2026-10-18 20:00",
      }),
      line({
        day: "2026-10-18",
        id: "ep_000000000002",
        units: ["unit_000000000002"],
      }),
    ],
    "2026-10-20": [
      line({ id: "ep_000000000002", units: ["unit_000000000003"] }),
    ],
  };
  const units = {
    "2026-10-18": ["unit_000000000001", "unit_000000000002"],
    "2026-10-20": ["unit_000000000003"],
  };
  mkdirSync(EPISODES, { recursive: true });
  mkdirSync(UNITS, { recursive: true });
  mkdirSync(dirname(INDEX), { recursive: true });
  try {
    for (const [day, lines] of Object.entries(days)) {
      writeFileSync(join(EPISODES, `${day}.jsonl`), lines.join(""));
    }
    for (const [date, ids] of Object.entries(units)) {
      writeFileSync(
        join(UNITS, `${date}.jsonl`),
        ids.map((id) => `${JSON.stringify(unit({ date, id }))}\n`).join("")
      );
    }
    const noted = (n: number): Observation => ({
      area: null,
      at: "2026-10-18T10:00:00.000Z",
      confidence: 0.9,
      date: "2026-10-18",
      id: `obs_${n}`,
      importance: 2,
      madeBy: {
        engine: "claude",
        model: "m",
        prompt: "p",
        run: "r",
        unitHash: "h",
      },
      quote: "q",
      schemaVersion: 1,
      source: { channel: "voice", ref: "x" },
      speaker: "person:me",
      subjects: [],
      text: `Fact ${n}.`,
      type: "news",
      tz: "UTC",
      unit: `unit_00000000000${n}`,
      validFrom: null,
      validTo: null,
      when: null,
    });
    buildIndex([noted(1), noted(2), noted(3)], INDEX, {
      corrections: [],
      live: new Set(),
      retired: new Map(),
      standing: new Map(),
    });
    const since = new Date("2026-10-19T00:00:00Z");
    const recent = await wanted(now, since);
    const whole = await wanted(now);
    expect(recent?.drafts.map((d) => d.of)).toEqual(["ep_000000000002"]);
    expect(recent?.drafts[0]?.text).toContain("Fact 2.");
    expect(recent?.drafts).toEqual(
      whole?.drafts.filter((d) => Date.parse(d.to) > since.getTime())
    );
    expect(whole?.kept).toBeDefined();
    expect(recent?.kept).toEqual(whole?.kept);
  } finally {
    rmSync(EPISODES, { force: true, recursive: true });
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

test("a Past event at a place carries its map links, from the stay's coordinates, and its name as location; one with no place has none", () => {
  const [d] = draftsOf([episode()]);
  if (!d) {
    throw new Error("missing draft");
  }
  const at = writtenOf(
    d,
    { latitude: 10.5, longitude: 20.25, name: "Seaside Bistro" },
    []
  );
  expect(at.location).toBe("Seaside Bistro");
  expect(at.description).toContain(
    "Google Maps: https://www.google.com/maps/search/?api=1&query=10.500000,20.250000"
  );
  expect(at.description).toContain(
    "Apple Maps: https://maps.apple.com/?q=Seaside%20Bistro&ll=10.500000,20.250000"
  );
  // A busy episode's text is clipped, never its links.
  const long = writtenOf(
    { ...d, text: "word ".repeat(3000) },
    { latitude: 10.5, longitude: 20.25, name: "Seaside Bistro" },
    []
  );
  expect(long.description.length).toBeLessThan(8192);
  expect(long.description).toContain("&ll=10.500000,20.250000\n");
  // A long name: links carry its first 80 characters, and the description still fits.
  const huge = writtenOf(
    { ...d, text: "word ".repeat(3000) },
    { name: "ที่".repeat(500) },
    []
  );
  expect(huge.description.length).toBeLessThan(8192);
  expect(huge.description).toContain("Apple Maps: ");
  const nowhere = writtenOf(d, { name: null }, []);
  expect(nowhere.location).toBeNull();
  expect(nowhere.description).not.toContain("maps");
});

test("read_day and the incremental Past calendar use the recorded fold; an unresolved episode stays visible and unverifiable held bounds are withdrawn", async () => {
  const day = "2025-10-26";
  const at = (hm: string) => `${day}T${hm}:00.000Z`;
  const meeting = (n: number, start: string, end: string) =>
    episode({
      day,
      end: `${day} ${end}`,
      id: `ep_00000000000${n}`,
      start: `${day} ${start}`,
      units: [`unit_00000000000${n}`],
    });
  const early = meeting(1, "01:45", "01:55");
  const late = meeting(2, "01:10", "01:20");
  const unknown = meeting(3, "01:12", "01:14");
  const episodeFile = join(EPISODES, `${day}.jsonl`);
  const unitFile = join(UNITS, `${day}.jsonl`);
  const stops = spyOn(
    await import("../people/places"),
    "readStays"
  ).mockResolvedValue([
    {
      arrivedAt: at("00:40"),
      latitude: 10,
      leftAt: at("01:00"),
      longitude: 20,
      place: "Station",
    },
    {
      arrivedAt: at("01:05"),
      latitude: 11,
      leftAt: at("01:30"),
      longitude: 21,
      place: "Market",
    },
  ]);
  const configured = spyOn(
    await import("../../voice-server/voice-server-call"),
    "voiceServerMissing"
  ).mockReturnValue(undefined);
  const money = spyOn(
    await import("../../payments/backend"),
    "payments"
  ).mockReturnValue({
    ...PAYMENTS_FIXTURE,
    between: () =>
      Promise.resolve([
        {
          amount: -5,
          category: null,
          currency: "EUR",
          date: day,
          eur: -5,
          id: "test",
          merchant: "Stall",
          note: null,
          paidAt: at("01:13"),
          spending: true,
        },
      ]),
  });
  try {
    mkdirSync(EPISODES, { recursive: true });
    mkdirSync(UNITS, { recursive: true });
    mkdirSync(dirname(INDEX), { recursive: true });
    writeFileSync(
      episodeFile,
      [late, unknown, early].map((m) => `${JSON.stringify(m)}\n`).join("")
    );
    writeFileSync(
      unitFile,
      [
        unit({
          date: day,
          end: at("00:55"),
          id: early.units[0],
          start: at("00:45"),
        }),
        unit({
          date: day,
          end: at("01:20"),
          id: late.units[0],
          start: at("01:10"),
        }),
      ]
        .map((u) => `${JSON.stringify(u)}\n`)
        .join("")
    );
    buildIndex([], INDEX, {
      corrections: [],
      live: new Set(),
      retired: new Map(),
      standing: new Map(),
    });
    const parts = await readDayParts(day);
    if (typeof parts === "string") {
      throw new TypeError(parts);
    }
    expect(parts.episodes.map((e) => [e.episode.id, e.stay, e.paid])).toEqual([
      [early.id, "Station (10.0000, 20.0000)", undefined],
      [late.id, "Market (11.0000, 21.0000)", 5],
      [unknown.id, undefined, undefined],
    ]);
    expect(dayLines(parts).join("\n")).toContain("01:12–01:14");
    const want = await wanted(new Date(at("06:00")), new Date(at("01:00")));
    if (!want) {
      throw new Error("missing test index");
    }
    expect(want.drafts.map((d) => [d.of, d.from, d.to])).toEqual([
      [late.id, at("01:10"), at("01:20")],
    ]);
    const held = new Map([[unknown.id, [{ hash: "old", id: "existing" }]]]);
    expect(
      reconcile(want.drafts, held, (id) => want.kept.has(id)).remove
    ).toEqual([{ id: "existing", of: unknown.id }]);
  } finally {
    money.mockRestore();
    stops.mockRestore();
    configured.mockRestore();
    for (const path of [unitFile, episodeFile, INDEX]) {
      rmSync(path, { force: true });
    }
  }
});

test("all-day episodes with null start and end stay published and are never deleted", () => {
  const day = "2026-10-12";
  const allDayEp: Episode = {
    copies: [],
    day,
    end: null,
    id: "ep_000000000099",
    importance: 1,
    madeBy: { engine: "codex", model: "m", prompt: "p", run: "r" },
    people: [],
    place: null,
    schemaVersion: 1,
    start: null,
    title: "All-day conference",
    units: ["unit_000000000099"],
    what: "Spent the day at the conference.",
    within: null,
  };
  const k = {
    byEpisode: new Map([["unit_000000000099", allDayEp]]),
    nameOf: (ref: string) => ref,
    noted: new Map<string, string[]>(),
    units: new Map(),
  };
  const settled = new Date("2026-10-14T12:00:00Z");
  const fresh = drafts([allDayEp], k, settled);
  expect(fresh.invalid.has(allDayEp.id)).toBe(false);
  expect(fresh.events).toHaveLength(1);
  expect(fresh.events[0]).toMatchObject({
    allDay: true,
    from: day,
    of: allDayEp.id,
    to: "2026-10-13",
  });
  const alreadyHeld = drafts([allDayEp], k, settled, undefined, [
    { of: allDayEp.id, published: { from: day, to: "2026-10-13" } },
  ]);
  expect(alreadyHeld.invalid.has(allDayEp.id)).toBe(false);
  expect(alreadyHeld.events).toHaveLength(1);
  const held = new Map([
    [allDayEp.id, [{ hash: fresh.events[0]?.hash ?? "", id: "ev_all_day" }]],
  ]);
  expect(
    reconcile(alreadyHeld.events, held, (id) => !alreadyHeld.invalid.has(id))
      .remove
  ).toEqual([]);
});

test("voice-refold-past-events-readable: unavailable optional voice links do not stop calendar descriptions", async () => {
  const sources = await import("../units/sources");
  const stores = await import("../../voice-server/voice-store");
  const on = spyOn(sources, "listening").mockReturnValue(true);
  const read = spyOn(stores, "withCaughtUpStore").mockRejectedValue(
    new Error("Life is rebuilding its recordings")
  );
  try {
    const want = draftsOf([episode({ end: null, start: null })]);
    const rows: { d: Draft }[] = [];
    for await (const row of described(want)) {
      rows.push(row);
    }
    expect(rows).toHaveLength(1);
    expect(rows[0]?.d).toEqual(want[0]);
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    on.mockRestore();
    read.mockRestore();
  }
});
