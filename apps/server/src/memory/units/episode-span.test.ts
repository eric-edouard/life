import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { writeWhole } from "../../core/files";
import { ZONES } from "../store/memory-paths";
import { noteZones } from "../time/note-zones";
import { episodeRangesOf, episodeSpanOf, span } from "./episode-span";

const day = "2025-10-26"; // Lisbon's 01:00 hour repeats in the test history.
const edge = (hm: string) => `${day} ${hm}`;
const at = (hm: string) => `${day}T${hm}:00.000Z`;
const episode = {
  day,
  end: edge("01:25"),
  start: edge("01:20"),
  units: ["cited"],
};
const evidence = (start: string, end: string) =>
  new Map([["cited", { end, start }]]);

test("either occurrence of a repeated minute can be supported, even by evidence seconds into it", () => {
  for (const hour of ["00", "01"]) {
    const units = evidence(`${day}T${hour}:20:47Z`, at(`${hour}:25`));
    expect(episodeSpanOf(episode, units)).toEqual({
      allDay: false,
      from: at(`${hour}:20`),
      to: at(`${hour}:25`),
    });
  }
  // The two edges can be on opposite sides of the rollback.
  expect(
    episodeSpanOf(
      { ...episode, end: edge("01:05"), start: edge("01:55") },
      evidence(at("00:55"), at("01:05"))
    )
  ).toMatchObject({
    from: at("00:55"),
    to: at("01:05"),
  });
});

test("a missing, unrelated or inconclusive citation cannot choose an occurrence or supply an explicit end", () => {
  const both = evidence(at("00:00"), at("02:00"));
  const unrelated = new Map([
    ["other", { end: at("00:30"), start: at("00:00") }],
  ]);
  for (const units of [new Map(), both, unrelated]) {
    expect(episodeRangesOf(episodeSpanOf(episode, units))).toEqual([]);
  }
  const one = evidence(at("00:20"), at("00:25"));
  expect(
    episodeSpanOf({ ...episode, units: ["cited", "missing"] }, one).from
  ).toBeUndefined();
  const partial = episodeSpanOf(
    { ...episode, start: edge("00:58") },
    new Map()
  );
  expect(partial.from).toBe("2025-10-25T23:58:00.000Z");
  expect(partial.to).toBeUndefined();
  expect(episodeRangesOf(partial)).toEqual([]);
  expect(episodeSpanOf({ ...episode, end: day }, one).to).toBeUndefined();
  expect(episodeSpanOf({ ...episode, end: null }, one).to).toBe(at("01:20"));
  expect(
    episodeRangesOf(episodeSpanOf({ ...episode, start: null }, one))
  ).toEqual([]);
  expect(
    episodeSpanOf({ ...episode, end: null, start: null }, new Map())
  ).toEqual({
    allDay: true,
    from: day,
    to: "2025-10-27",
  });
});

test("a skipped date has no timed interval, while a written calendar date and a civil appointment keep their forms", () => {
  const was = readFileSync(ZONES);
  const skipped = "2011-12-30";
  try {
    noteZones([{ from: "2011-01-01T00:00:00Z", tz: "Pacific/Apia" }]);
    const m = {
      ...episode,
      day: skipped,
      end: null,
      start: `${skipped} 09:00`,
    };
    expect(episodeSpanOf(m, new Map()).from).toBeUndefined();
    expect(episodeRangesOf(episodeSpanOf(m, new Map()))).toEqual([]);
    expect(episodeSpanOf({ ...m, start: skipped }, new Map())).toEqual({
      allDay: true,
      from: skipped,
      to: "2011-12-31",
    });
    expect(span(m, "Pacific/Apia").from).toBe("2011-12-30T19:00:00.000Z");
  } finally {
    writeWhole(ZONES, was);
  }
});

test("a move that repeats five hours uses the cited UTC interval, and a spring gap never becomes the open hour", () => {
  const m = {
    ...episode,
    day: "2026-10-06",
    end: "2026-10-06 21:00",
    start: "2026-10-06 20:30",
  };
  for (const [from, to] of [
    ["13:30", "14:00"],
    ["18:30", "19:00"],
  ]) {
    const a = `${m.day}T${from}:00.000Z`;
    const b = `${m.day}T${to}:00.000Z`;
    expect(episodeSpanOf(m, evidence(a, b))).toEqual({
      allDay: false,
      from: a,
      to: b,
    });
  }
  const gap = {
    ...episode,
    day: "2025-03-30",
    end: "2025-03-30 01:10",
    start: "2025-03-30 00:55",
  };
  expect(episodeSpanOf(gap, new Map())).toEqual({
    allDay: false,
    from: "2025-03-30T00:55:00.000Z",
    to: undefined,
  });
});

test("evidence after a mid-minute move belongs to the new local minute", () => {
  const was = readFileSync(ZONES);
  try {
    noteZones([
      { from: "2030-01-01T00:00:00Z", tz: "UTC" },
      { from: "2030-01-02T11:30:10Z", tz: "Etc/GMT+1" },
    ]);
    const m = { ...episode, end: null, start: "2030-01-02 11:30" };
    expect(
      episodeSpanOf(m, evidence("2030-01-02T11:30:45Z", "2030-01-02T11:30:50Z"))
        .from
    ).toBeUndefined();
    expect(
      episodeSpanOf(m, evidence("2030-01-02T12:30:45Z", "2030-01-02T12:30:50Z"))
        .from
    ).toBe("2030-01-02T12:30:00.000Z");
  } finally {
    writeWhole(ZONES, was);
  }
});

test("a rollback ten seconds into a minute has two occurrences, including the new zone's partial one", () => {
  const was = readFileSync(ZONES);
  const date = "2030-01-02";
  const instant = (hms: string) => `${date}T${hms}.000Z`;
  try {
    noteZones([
      { from: "2030-01-01T00:00:00Z", tz: "UTC" },
      { from: instant("11:30:10"), tz: "Etc/GMT+1" },
    ]);
    const around = {
      ...episode,
      day: date,
      end: `${date} 10:30`,
      start: `${date} 10:29`,
    };
    const when = (start: string, end: string) =>
      episodeSpanOf(around, evidence(instant(start), instant(end)));
    expect(when("10:29:00", "10:30:45").to).toBe(instant("10:30:45"));
    expect(when("11:30:15", "11:30:45").to).toBe(instant("11:30:45"));
    expect(episodeSpanOf(around, new Map()).to).toBeUndefined();
    const repeated = { ...around, start: around.end };
    // One unit starts in the first occurrence and ends in the partial second one.
    expect(
      episodeSpanOf(
        repeated,
        evidence(instant("10:30:40"), instant("11:30:45"))
      )
    ).toEqual({
      allDay: false,
      from: instant("10:30:00"),
      to: instant("11:30:45"),
    });
    expect(
      episodeSpanOf(
        repeated,
        evidence(instant("11:30:12"), instant("11:30:45"))
      )
    ).toEqual({
      allDay: false,
      from: instant("11:30:10"),
      to: instant("11:30:45"),
    });
  } finally {
    writeWhole(ZONES, was);
  }
});
