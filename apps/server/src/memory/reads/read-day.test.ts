import { expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeWhole } from "../../core/files";
import { appendJsonl } from "../../core/jsonl";
import { Episode } from "../../records/episode";
import { Unit } from "../../records/unit";
import { buildIndex } from "../../test-data/build-index";
import { PAYMENTS_FIXTURE } from "../../test-data/payments-fixture";
import { madeBy, unit as voiceUnit } from "../../test-data/record-fixtures";
import type { Step } from "../runs/run";
import { episodeLine } from "../search/index-rows";
import { EPISODES, INDEX, UNITS, ZONES } from "../store/memory-paths";
import { noteZones } from "../time/note-zones";
import { dayRecords } from "./day-records";
import { dayLines, readDayParts, shownEpisode } from "./read-day";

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

test("a fact sits under the episode shown that reads its unit; one read by an episode not shown sits under none", () => {
  const dinner = { id: "ep_000000000001" } as Episode;
  const later = { id: "ep_000000000002" } as Episode;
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

test("a day opens with what he did: its episodes in plain words, where he was, what happened and their facts; units worth nothing only counted", () => {
  const m = {
    day: "2026-10-15",
    end: null,
    id: "ep_000000000001",
    people: [
      { ref: "person:bastien", role: "with" },
      { ref: "unknown:Cédric", role: "with" },
    ],
    place: "Claire's house",
    start: "2026-10-16 16:20",
    title: "Road trip to see the sisters with Bastien",
    units: ["unit_000000000001"],
    what: "They drove to Rouen.",
  } as Episode;
  expect(episodeLine(m)).toStartWith(
    "- ep_000000000001 Road trip to see the sisters with Bastien, 16 Oct"
  );
  expect(episodeLine(m)).toEndWith(
    ", at Claire's house; with bastien, Cédric. [unit_000000000001]"
  );
  const unit = (id: string, importance: number | null) => ({
    date: "2026-10-16",
    id,
    importance,
    source: "whatsapp" as const,
    title: "Sisters",
    topics: "",
  });
  expect(
    dayLines({
      episodes: [
        { episode: m, facts: ["- obs_1 a fact of the trip"], stay: "Rouen" },
      ],
      facts: ["- obs_2 a fact in no episode"],
      units: [unit("unit_000000000001", 2), unit("unit_000000000002", 0)],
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
  // Who it talked about is its own line; the episode line (the memory line) is not touched.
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
  ).toContain("Where Test was is unknown: the voice server could not be read.");
  expect(dayLines({ units: [] })[0]).toStartWith("Units (0;");
  // No units given: no Units section (a day record's lines show none).
  expect(dayLines({}).join("\n")).not.toContain("Units (");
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
    await import("../people/read-replies"),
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
      throw new Error(parts);
    }
    expect(parts.refs.episodes).toEqual([episode.id]);
    expect(parts.refs.payments).toEqual(["fare"]);
    expect(parts.episodes[0]?.paid).toBe(7);
    expect(parts.payments[0]).toContain(`in ${episode.id}`);
    const first = await readDayParts(filed);
    if (typeof first === "string") {
      throw new Error(first);
    }
    expect(first.refs.episodes).toEqual([episode.id]);
    expect(first.refs.payments).toEqual([]);
    await dayRecords([day], undefined, {
      end: () => undefined,
    } as unknown as Step);
    expect(replies).toHaveBeenCalledTimes(1);
    const call = replies.mock.calls[0]?.[0][0]?.call;
    expect(call?.keys).toEqual([episode.id]);
    expect(call?.input).toMatchObject({
      day,
      day_lines: expect.stringContaining("Paid: €7"),
    });
  } finally {
    replies.mockRestore();
    money.mockRestore();
    writeWhole(ZONES, zoneFile);
    for (const path of [episodePath, unitPath, INDEX]) {
      rmSync(path, { force: true });
    }
  }
});
