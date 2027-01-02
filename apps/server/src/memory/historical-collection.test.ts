import { expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { daysBefore, iso, MIN } from "../core/clock";
import { readSettings, setSettings } from "../core/settings";
import { collectHistorical, historicalWindow } from "./historical-collection";
import { loadTruth } from "./identity/read-truth";
import { reindex } from "./search/index-writer";
import { INDEX, MEMORY, PUBLICATIONS, UNITS } from "./store/memory-paths";
import { readIndex } from "./store/read-index";
import { dayNow, dayStart } from "./time/zone-store";
import { monthsOf, unitDays } from "./time/zone-time";
import { gather } from "./units/gather";
import { readPassages } from "./units/passages";
import { readUnitDays } from "./units/read-units";
import { SOURCES } from "./units/sources";
import { publishUnits, writeUnits } from "./units/unit-writer";

const window = { from: "2024-01-31", to: "2024-03-02" };

test("history is bounded by local months and excludes the nightly's seven days", () => {
  expect(monthsOf(window)).toEqual([
    { from: "2024-01-31", to: "2024-01-31" },
    { from: "2024-02-01", to: "2024-02-29" },
    { from: "2024-03-01", to: "2024-03-02" },
  ]);
  expect(unitDays({ from: "2024-02-28", to: "2024-03-01" })).toEqual([
    "2024-02-28",
    "2024-02-29",
    "2024-03-01",
  ]);
  expect(historicalWindow("2024-01-01").to).toBe(daysBefore(dayNow(), 7));
  expect(() => historicalWindow("2024-01-01", daysBefore(dayNow(), 6))).toThrow(
    "seven-day"
  );
  expect(() => historicalWindow("2024-03-01", "2024-01-01")).toThrow("ordered");
});

test("historical collection has no voice/files model step; failed publication leaves units and downstream memory intact; retry clears empty days and preserves voice", async () => {
  const { sources } = readSettings();
  const date = "2024-02-20";
  const hadDirectory = existsSync(UNITS);
  const path = join(UNITS, `${date}.jsonl`);
  const had = existsSync(path) ? readFileSync(path) : undefined;
  const otherPaths = [
    "verdicts.jsonl",
    "fact-check-answers.jsonl",
    "appointments.json",
    "ledger.jsonl",
    "extracted.jsonl",
    "people-inferred.jsonl",
  ];
  const snapshot = () =>
    otherPaths.map((p) =>
      existsSync(join(MEMORY, p)) ? readFileSync(join(MEMORY, p), "utf8") : null
    );
  const before = snapshot();
  try {
    setSettings({ sources: [] });
    const evidence = await gather(
      { from: date, to: date },
      { resolve: () => null, truth: await loadTruth() },
      { files: false, voice: false }
    );
    expect(evidence.files).toBeUndefined();
    expect(evidence.skipped).toContain("voice");
    expect(evidence.conversations).toEqual([]);
    const voice = {
      date,
      end: `${date}T10:00:00.000Z`,
      hash: "0123456789abcdef",
      id: "unit_00000000000a",
      key: "made-up-conversation",
      people: [],
      refs: ["made-up#chapter"],
      schemaVersion: 1 as const,
      source: "voice" as const,
      start: `${date}T09:00:00.000Z`,
      stats: { chars: 40, fromMe: 1, items: 1 },
      summary: "A made-up chapter",
      title: "A visit",
    };
    const chat = {
      ...voice,
      id: "unit_00000000000b",
      source: "whatsapp" as const,
      summary: undefined,
    };
    await writeUnits([date], [voice, chat]);
    const stored = readFileSync(path, "utf8");
    await expect(
      publishUnits({ ...evidence, failed: ["whatsapp"] })
    ).rejects.toThrow("sources failed");
    expect(readFileSync(path, "utf8")).toBe(stored);
    // Nothing was published: the record of what was read gains no line.
    expect(existsSync(PUBLICATIONS)).toBe(false);
    await publishUnits({ ...evidence, skipped: ["whatsapp", "voice"] });
    // One line per publication: its days and the sources it read, nothing else.
    expect(JSON.parse(readFileSync(PUBLICATIONS, "utf8").trim())).toMatchObject(
      {
        from: date,
        sources: Object.keys(evidence.read),
        to: date,
      }
    );
    expect(readUnitDays([date]).map((u) => u.id)).toEqual([voice.id, chat.id]);
    await publishUnits({ ...evidence, skipped: ["voice"] });
    expect(readUnitDays([date])).toEqual([voice]);
    await publishUnits({ ...evidence, skipped: ["voice"] });
    expect(readUnitDays([date])).toEqual([voice]);
    expect(snapshot()).toEqual(before);
  } finally {
    setSettings({ sources });
    rmSync(PUBLICATIONS, { force: true });
    if (had) {
      await Bun.write(path, had);
    } else {
      rmSync(path, { force: true });
    }
    if (!hadDirectory) {
      rmSync(UNITS, { force: true, recursive: true });
    }
  }
});

test("a failed later month preserves its files and reindexes the already published month", async () => {
  const { sources } = readSettings();
  const source = SOURCES.find((s) => s.name === "told-life");
  if (!source || source.kind === "voice" || source.kind === "repo") {
    throw new Error("missing fixture source");
  }
  const { read } = source;
  const date = "2024-01-20";
  const hadDirectory = existsSync(UNITS);
  const path = join(UNITS, `${date}.jsonl`);
  const next = join(UNITS, "2024-02-01.jsonl");
  const had = existsSync(path) ? readFileSync(path) : undefined;
  const hadNext = existsSync(next) ? readFileSync(next) : undefined;
  const hadIndex = existsSync(INDEX);
  try {
    setSettings({ sources: ["told-life"] });
    await Bun.write(next, "\n");
    source.read = (since) => {
      if (since.toISOString() >= "2024-02-01T00:00:00.000Z") {
        throw new Error("made-up source failure");
      }
      return [
        {
          at: `${date}T10:00:00.000Z`,
          chat: "made-up-chat",
          fromMe: true,
          id: "told-life:made-up",
          sender: "me",
          source: "told-life",
          text: "A made-up visit to the garden",
        },
      ];
    };
    const result = await collectHistorical(
      { from: "2024-01-01", to: "2024-02-02" },
      () =>
        Promise.resolve({
          deferred: [],
          gaps: [],
          runs: [],
        })
    );
    expect(result).toMatchObject({
      failed: 1,
      months: 1,
      sources: ["told-life"],
    });
    const [unit] = readUnitDays([date]);
    expect(unit).toBeDefined();
    expect(
      readIndex(
        (db) =>
          db
            .query<{ id: string }, [string]>(
              "select id from units where id = ?"
            )
            .get(unit?.id ?? "")?.id
      )
    ).toBe(unit?.id);
    expect(readFileSync(next, "utf8")).toBe("\n");
  } finally {
    source.read = read;
    setSettings({ sources });
    if (had) {
      await Bun.write(path, had);
    } else {
      rmSync(path, { force: true });
    }
    if (hadNext) {
      await Bun.write(next, hadNext);
    } else {
      rmSync(next, { force: true });
    }
    if (!hadDirectory) {
      rmSync(UNITS, { force: true, recursive: true });
    }
    if (hadIndex) {
      await reindex();
    } else {
      rmSync(INDEX, { force: true });
    }
  }
});

test("a conflicting zone just before the requested range defers the complete expanded passage", async () => {
  const { sources } = readSettings();
  const source = SOURCES.find((s) => s.name === "told-life");
  if (!source || source.kind === "voice" || source.kind === "repo") {
    throw new Error("missing fixture source");
  }
  const { read } = source;
  const date = "2020-05-01";
  const boundary = dayStart(date).getTime();
  const events = [-5, 5].map((offset, i) => ({
    at: iso(boundary + offset * MIN),
    chat: "boundary-case",
    fromMe: true,
    id: `told-life:boundary-${i}`,
    sender: "me",
    source: "told-life" as const,
    text: "A made-up midnight conversation",
  }));
  const hadDirectory = existsSync(UNITS);
  const hadIndex = existsSync(INDEX);
  try {
    setSettings({ sources: ["told-life"] });
    source.read = (from, before) =>
      events.filter(
        (e) =>
          e.at >= from.toISOString() && (!before || e.at < before.toISOString())
      );
    let expanded: { from: string; to: string } | undefined;
    const result = await collectHistorical(
      { from: date, to: date },
      () => Promise.resolve({ deferred: [], gaps: [], runs: [] }),
      (range) => {
        expanded = range;
        return { deferred: ["2020-04-30"], gaps: [], runs: [] };
      }
    );
    expect(expanded).toEqual({ from: "2020-04-30", to: date });
    expect(result.deferred).toContain("2020-04-30");
    expect(
      readPassages({
        from: dayStart("2020-04-30").toISOString(),
        to: dayStart("2020-05-02").toISOString(),
      })
        .flatMap((p) => p.events)
        .filter((e) => e.chat === "boundary-case")
    ).toEqual([]);
  } finally {
    source.read = read;
    setSettings({ sources });
    if (!hadDirectory) {
      rmSync(UNITS, { force: true, recursive: true });
    }
    if (hadIndex) {
      await reindex();
    } else {
      rmSync(INDEX, { force: true });
    }
  }
});
