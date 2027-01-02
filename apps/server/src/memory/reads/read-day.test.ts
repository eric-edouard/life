import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import { writeWhole } from "../../core/files";
import { appendJsonl } from "../../core/jsonl";
import { Episode } from "../../records/episode";
import { Unit } from "../../records/unit";
import { buildIndex } from "../../test-data/build-index";
import {
  appendUnits,
  clearIndexHistory,
  observationOf,
  unitOf,
} from "../../test-data/index-history";
import { PAYMENTS_FIXTURE } from "../../test-data/payments-fixture";
import {
  madeBy,
  verdict as unitVerdict,
  unit as voiceUnit,
} from "../../test-data/record-fixtures";
import { dayRecords } from "../day-records";
import { OWNER } from "../identity/read-truth";
import { episodeLine } from "../search/index-rows";
import { EPISODES, INDEX, UNITS, ZONES } from "../store/memory-paths";
import { noteZones } from "../time/note-zones";
import { dayLines } from "./day-format";
import { day as readDay, readDayParts, shownEpisode } from "./read-day";

test("day: its key observations in no episode, then its units, a recorded conversation among them", () => {
  const lines = dayLines({
    facts: ['- obs_1 2026-10-14 todo: Call the glazier "call him"'],
    units: [
      {
        date: "2026-10-14",
        id: "unit_000000000001",
        source: "whatsapp",
        title: "Team",
        topics: "glass",
      },
      {
        date: "2026-10-14",
        id: "unit_000000000002",
        source: "voice",
        title: "Recorded conversation",
        topics: "plumbing",
      },
    ],
  });
  expect(lines).toContain("Units (2; `fetch <unit id>`):");
  expect(lines).toContain(
    "- unit_000000000002 2026-10-14 voice: Recorded conversation [plumbing]"
  );
  expect(lines).toContain(
    "- unit_000000000001 2026-10-14 whatsapp: Team [glass]"
  );
  expect(lines.slice(0, 2)).toEqual([
    "Key observations in no episode:",
    '- obs_1 2026-10-14 todo: Call the glazier "call him"',
  ]);
});

const minimalEpisode = (
  id: string,
  overrides: Partial<Episode> = {}
): Episode =>
  Episode.parse({
    copies: [],
    day: "2026-10-15",
    end: null,
    id,
    importance: 1,
    madeBy,
    people: [],
    place: null,
    schemaVersion: 1,
    start: "2026-10-15 10:00",
    title: "Test episode",
    units: ["unit_000000000001"],
    what: "Test summary.",
    within: null,
    ...overrides,
  });

test("a fact sits under the episode shown that reads its unit; one read by an episode not shown sits under none", () => {
  const dinner = minimalEpisode("ep_000000000001");
  const later = minimalEpisode("ep_000000000002");
  const of = shownEpisode(
    new Map([
      ["unit_000000000001", dinner],
      ["unit_000000000002", later],
    ]),
    new Set([dinner])
  );
  expect(of("unit_000000000001")).toBe(dinner);
  expect(of("unit_000000000002")).toBeUndefined();
  expect(of("unit_000000000003")).toBeUndefined();
});

const roadTripEpisode = minimalEpisode("ep_000000000001", {
  people: [
    { ref: "person:bastien", role: "with" },
    { ref: "unknown:Cédric", role: "with" },
  ],
  place: "Claire's house",
  start: "2026-10-16 16:20",
  title: "Road trip to see the sisters with Bastien",
  what: "They drove to Rouen.",
});

const sisterUnit = (id: string, importance: number | null) => ({
  date: "2026-10-16",
  id,
  importance,
  source: "whatsapp" as const,
  title: "Sisters",
  topics: "",
});

test("a day opens with what he did: its episodes in plain words, where he was, what happened and their facts; units worth nothing only counted", () => {
  const m = roadTripEpisode;
  expect(episodeLine(m)).toStartWith(
    "- ep_000000000001 Road trip to see the sisters with Bastien, 16 Oct"
  );
  expect(episodeLine(m)).toEndWith(
    ", at Claire's house; with bastien, Cédric. [unit_000000000001]"
  );
  expect(
    dayLines({
      episodes: [
        { episode: m, facts: ["- obs_1 a fact of the trip"], stay: "Rouen" },
      ],
      facts: ["- obs_2 a fact in no episode"],
      units: [
        sisterUnit("unit_000000000001", 2),
        sisterUnit("unit_000000000002", 0),
      ],
      whereUnknown: false,
    })
  ).toEqual([
    "Episodes (what Test did, in time order):",
    episodeLine(m),
    "    Where Test was: Rouen",
    "    They drove to Rouen.",
    "    - obs_1 a fact of the trip",
    "",
    "Key observations in no episode:",
    "- obs_2 a fact in no episode",
    "",
    "Units (2; `fetch <unit id>`; 1 worth nothing not listed):",
    "- unit_000000000001 2026-10-16 whatsapp: Sisters",
  ]);
});

describe("dayLines optional fields", (): void => {
  test("dayLines renders talkedAbout, unknown location, and empty/absent units cleanly", (): void => {
    const m = roadTripEpisode;
    expect(
      dayLines({
        episodes: [{ episode: m, facts: [], talkedAbout: ["Alma", "Hugo"] }],
      })
    ).toContain("    Talked about: Alma, Hugo");
    expect(
      dayLines({ episodes: [{ episode: m, facts: [], talkedAbout: [] }] })
    ).not.toContain("    Talked about: ");
    expect(
      dayLines({ episodes: [{ episode: m, facts: [] }], whereUnknown: true })
    ).toContain(
      "Where Test was is unknown: the voice server could not be read."
    );
    expect(dayLines({ units: [] })[0]).toStartWith("Units (0;");
    expect(dayLines({}).join("\n")).not.toContain("Units (");
  });
});

test("day: the conversation summaries follow the episodes, each with what opens it", () => {
  const line =
    "- 2026-10-14 12:00 A quote: They agreed. (`fetch person:me/conversation/job-1:0@2026-10-14T10:00:00.000Z`)";
  const lines = dayLines({
    facts: ['- obs_1 2026-10-14 todo: Call the glazier "call him"'],
    summaries: [line],
    units: [],
  });
  const at = lines.findIndex((l) => l.startsWith("Conversation summaries"));
  expect(lines[at]).toContain("`fetch <ref>` opens one");
  expect(lines[at + 1]).toBe(line);
  expect(
    dayLines({ facts: [], units: [] }).some((l) =>
      l.includes("Conversation summaries")
    )
  ).toBe(false);
});

test("a payment after crossing the date line stays under its episode on that historical day and in the nightly input", async () => {
  const day = "2030-01-02";
  const filed = "2030-01-03";
  const zoneFile = readFileSync(ZONES);
  const episode = {
    copies: [],
    day: filed,
    end: null,
    id: "ep_0000000000ab",
    importance: 1,
    madeBy,
    people: [],
    place: null,
    schemaVersion: 1,
    start: `${filed} 01:55`,
    title: "Ferry crossing",
    units: ["unit_0000000000ab"],
    what: "Took the ferry.",
    within: null,
  } satisfies Episode;
  const episodePath = join(EPISODES, `${filed}.jsonl`);
  const unitPath = join(UNITS, `${filed}.jsonl`);
  const money = spyOn(
    await import("../../payments/backend"),
    "payments"
  ).mockReturnValue({
    ...PAYMENTS_FIXTURE,
    between: () =>
      Promise.resolve([
        {
          amount: -7,
          category: null,
          currency: "EUR",
          date: day,
          eur: -7,
          id: "fare",
          merchant: "Ferry",
          note: null,
          paidAt: `${day}T12:15:00Z`,
          spending: true,
        },
      ]),
  });
  const replies = spyOn(
    await import("../people/store-reply"),
    "makeReplies"
  ).mockResolvedValue({ failed: [], stored: 1 });
  try {
    noteZones([
      { from: "2030-01-01T00:00:00Z", tz: "Pacific/Kiritimati" },
      { from: `${day}T12:00:00Z`, tz: "Etc/GMT+12" },
    ]);
    mkdirSync(dirname(INDEX), { recursive: true });
    appendJsonl(episodePath, Episode, [episode]);
    appendJsonl(unitPath, Unit, [
      voiceUnit({
        date: filed,
        end: `${day}T11:56:00Z`,
        id: episode.units[0],
        start: `${day}T11:55:12Z`,
      }),
    ]);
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
    expect(parts.refs.episodes).toEqual([episode.id]);
    expect(parts.refs.payments).toEqual(["fare"]);
    expect(parts.episodes[0]?.paid).toBe(7);
    expect(parts.payments[0]).toContain(`in ${episode.id}`);
    const first = await readDayParts(filed);
    if (typeof first === "string") {
      throw new TypeError(first);
    }
    expect(first.refs.episodes).toEqual([episode.id]);
    expect(first.refs.payments).toEqual([]);
    const stubStep = await (
      await import("../runs/run")
    ).begin("day-records", "main", {}, undefined, { ephemeral: true });
    await dayRecords([day], undefined, stubStep);
    expect(replies).toHaveBeenCalledTimes(1);
    const call = replies.mock.calls[0]?.[0][0]?.call;
    expect(call?.keys).toEqual([episode.id]);
    expect(call?.input).toMatchObject({ day });
    expect(
      call?.input !== undefined &&
        "day_lines" in call.input &&
        typeof call.input.day_lines === "string"
        ? call.input.day_lines
        : ""
    ).toContain("Paid: €7");
  } finally {
    replies.mockRestore();
    money.mockRestore();
    writeWhole(ZONES, zoneFile);
    await Promise.all(
      [episodePath, unitPath, INDEX].map((path) => rm(path, { force: true }))
    );
  }
});

const DAY_CURSOR_PATTERN = /Cursor: (?<cursor>day:[^\s]+)/u;
const DAY_OFFSET_CURSOR = /^day:2026-12-17:[0-9a-f]{12}:\d+$/u;
const PAGE_UNIT_COUNT = 600;
const UNIT_ID_PAD = 12;
const SESSION_PAD = 3;
const MAX_PAGE_CHARS = 25_000;
const MAX_PAGE_HOPS = 10;
const OFFSET_CURSOR_PARTS = 4;

const seedPagedDay = (day: string): void => {
  const units = Array.from({ length: PAGE_UNIT_COUNT }, (_, i) =>
    voiceUnit({
      date: day,
      end: `${day}T10:30:00Z`,
      id: `unit_${String(i + 1).padStart(UNIT_ID_PAD, "0")}`,
      start: `${day}T10:00:00Z`,
      title: `Session #${String(i + 1).padStart(SESSION_PAD, "0")} — agenda detail`,
    })
  );
  buildIndex(
    [],
    INDEX,
    {
      corrections: [],
      live: new Set(units.map((u) => u.id)),
      retired: new Map(),
      standing: new Map(),
    },
    units.map((u) => ({
      unit: u,
      verdict: unitVerdict(u, { topics: ["long-day"] }),
    }))
  );
};

describe("read_day opt-in summary", (): void => {
  test("read_day default output is unchanged while opt-in summary and section views return a version-bound cursor", async (): Promise<void> => {
    const day = "2026-12-16";
    const u = voiceUnit({
      date: day,
      end: `${day}T10:30:00Z`,
      id: "unit_000000000901",
      start: `${day}T10:00:00Z`,
      title: "Morning planning",
    });
    buildIndex(
      [],
      INDEX,
      {
        corrections: [],
        live: new Set([u.id]),
        retired: new Map(),
        standing: new Map(),
      },
      [{ unit: u, verdict: unitVerdict(u, { topics: ["planning"] }) }]
    );
    try {
      const full = await readDay(day);
      expect(full).toContain("Morning planning");
      expect(full).not.toContain("Cursor: day:");
      const summary = await readDay(day, { view: "summary" });
      expect(summary).toContain(`Day summary for ${day}`);
      expect(summary).toContain("- units: 1");
      const cursor = DAY_CURSOR_PATTERN.exec(summary)?.groups?.cursor;
      expect(cursor).toBeDefined();
      if (typeof cursor !== "string" || cursor === "") {
        throw new Error("missing cursor");
      }
      const unitsOnly = await readDay(day, { cursor, sections: ["units"] });
      expect(unitsOnly).toContain("Morning planning");
      expect(unitsOnly).not.toContain("changed since cursor");
      expect(unitsOnly).toContain(`Cursor: ${cursor}`);
      const stale = await readDay(day, {
        cursor: `day:${day}:000000000000`,
        sections: ["units"],
      });
      expect(stale).toContain("changed since cursor");
      expect(stale).toContain("Morning planning");
    } finally {
      await rm(INDEX, { force: true });
    }
  });
});

// The read half of case owner-step-not-a-matter: with no card for it, an old undated promise of his no matter holds was in
// no read at all once its two days in Due had passed.
test("read_day-open-on-no-matter: section `open` lists his steps on no matter whatever their day, and only when named", async (): Promise<void> => {
  const day = "2026-12-16";
  const unit = unitOf(7001, "2026-10-02");
  try {
    appendUnits(
      [
        {
          o: {
            quote: "I'll bring the ladder back",
            speaker: OWNER,
            text: "Bring the ladder back",
            type: "promise",
          },
          u: unit,
        },
      ],
      7001
    );
    buildIndex([], INDEX, {
      corrections: [],
      live: new Set([unit.id]),
      retired: new Map(),
      standing: new Map(),
    });
    expect(await readDay(day, { sections: ["open"] })).toContain(
      "Bring the ladder back"
    );
    expect(await readDay(day, { view: "summary" })).toContain(
      '- open on no matter: 1 (section "open")'
    );
    expect(await readDay(day)).not.toContain("Bring the ladder back");
  } finally {
    clearIndexHistory();
  }
});

describe("read_day oversized section pagination", (): void => {
  test("read_day paginates oversized sections below the 30k agent budget and continues cleanly with version-bound cursors", async (): Promise<void> => {
    const day = "2026-12-17";
    seedPagedDay(day);
    try {
      const page1 = await readDay(day, { sections: ["units"] });
      expect(page1.length).toBeLessThan(MAX_PAGE_CHARS);
      expect(page1).toContain("Session #001");
      expect(page1).toContain("More:");
      const nextCursor = DAY_CURSOR_PATTERN.exec(page1)?.groups?.cursor;
      expect(nextCursor).toMatch(DAY_OFFSET_CURSOR);
      if (typeof nextCursor !== "string" || nextCursor === "") {
        throw new Error("missing continuation cursor");
      }
      const fetchMore = async (
        pageCursor: string,
        collected: string[],
        hop: number
      ): Promise<string[]> => {
        if (
          hop >= MAX_PAGE_HOPS ||
          pageCursor.split(":").length !== OFFSET_CURSOR_PARTS
        ) {
          return collected;
        }
        const page = await readDay(day, {
          cursor: pageCursor,
          sections: ["units"],
        });
        expect(page.length).toBeLessThan(MAX_PAGE_CHARS);
        expect(page).not.toContain("changed since cursor");
        const next = DAY_CURSOR_PATTERN.exec(page)?.groups?.cursor;
        if (typeof next !== "string" || next === "") {
          return [...collected, page];
        }
        return await fetchMore(next, [...collected, page], hop + 1);
      };
      const collectedPages = await fetchMore(nextCursor, [page1], 0);
      const combined = collectedPages.join("\n");
      expect(combined).toContain("Session #001");
      expect(combined).toContain(
        `Session #${String(PAGE_UNIT_COUNT).padStart(SESSION_PAD, "0")}`
      );
      expect(collectedPages.at(-1)).not.toContain("More:");
    } finally {
      await rm(INDEX, { force: true });
    }
  });
});

test("a busy episode shows its most important facts and says how many more, so another episode keeps its own", async () => {
  const day = "2030-03-04";
  const busy = voiceUnit({
    date: day,
    end: `${day}T09:30:00Z`,
    id: "unit_0000000000c1",
    start: `${day}T09:00:00Z`,
  });
  const quiet = voiceUnit({
    date: day,
    end: `${day}T15:30:00Z`,
    id: "unit_0000000000c2",
    start: `${day}T15:00:00Z`,
  });
  const episodeOf = (id: string, u: Unit, start: string) =>
    minimalEpisode(id, { day, start, units: [u.id] });
  const episodePath = join(EPISODES, `${day}.jsonl`);
  const unitPath = join(UNITS, `${day}.jsonl`);
  try {
    mkdirSync(dirname(INDEX), { recursive: true });
    appendJsonl(episodePath, Episode, [
      episodeOf("ep_0000000000c1", busy, `${day} 10:00`),
      episodeOf("ep_0000000000c2", quiet, `${day} 16:00`),
    ]);
    appendJsonl(unitPath, Unit, [busy, quiet]);
    buildIndex(
      [
        ...Array.from({ length: 14 }, (_, i) =>
          observationOf(busy, i + 1, { importance: 3 })
        ),
        observationOf(quiet, 15),
      ],
      INDEX,
      {
        corrections: [],
        live: new Set(),
        retired: new Map(),
        standing: new Map(),
      }
    );
    const parts = await readDayParts(day);
    if (typeof parts === "string") {
      throw new TypeError(parts);
    }
    const [first, second] = parts.episodes;
    expect(first?.facts).toHaveLength(11);
    expect(first?.facts.at(-1)).toBe(
      `(+4 more: \`search\` with \`from\` and \`to\` ${day})`
    );
    expect(second?.facts).toHaveLength(1);
    expect(parts.refs.facts).toHaveLength(11);
  } finally {
    await rm(episodePath, { force: true });
    await rm(unitPath, { force: true });
    await rm(INDEX, { force: true });
  }
});
