import { expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readSettings, setSettings } from "../../core/settings";
import { unit, verdict } from "../../test-data/record-fixtures";
import { loadTruth } from "../identity/read-truth";
import { EXTRACTED, MEMORY } from "../store/memory-paths";
import { gather } from "../units/gather";
import { appendVerdicts } from "../units/record-verdicts";
import { extract } from "./extract";

const noMatters = { endStepsOnRecords: () => [], mattersSince: () => [] };

/** A kept note on `date`, its one line `words` long enough that two notes never share a call (extraction's 40,000-character budget). */
const note = (id: string, date: string, words: string) => {
  const text = `${words} `.repeat(30_000 / words.length);
  const u = unit({
    date,
    end: `${date}T09:00:00.000Z`,
    id,
    key: `note-${id}`,
    source: "notes",
    start: `${date}T09:00:00.000Z`,
  });
  return {
    messages: [
      { at: u.start, fromMe: true, id: `${id}-m`, sender: "me", text },
    ],
    text,
    unit: u,
  };
};

const extractedUnits = () =>
  readFileSync(EXTRACTED, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l).unit as string);

test("extract-killed-lane-resumes-without-calls: a lane's reading is down as it ends, so a run killed in another lane re-reads only that lane's units", async () => {
  const { sources } = readSettings();
  const a = note("unit_00000000ee01", "2026-10-20", "Fixed the gate.");
  const b = note("unit_00000000ee02", "2026-10-21", "Painted the shed.");
  const llm = await import("../../models/llm");
  let aWritten: string[] = [];
  // A's lane ending is the trigger B's call waits on: the reading written with A's unit in it.
  const reading = await import("./record-reading");
  const { recordReading } = reading;
  let aDown: () => void = () => undefined;
  const aLane = new Promise<void>((resolve) => {
    aDown = () => resolve();
  });
  const writes = spyOn(reading, "recordReading").mockImplementation(((
    o: Parameters<typeof recordReading>[0]
  ) => {
    const out = recordReading(o);
    if (existsSync(EXTRACTED) && extractedUnits().includes(a.unit.id)) {
      aDown();
    }
    return out;
  }) as typeof recordReading);
  const ask = spyOn(llm, "askOnce").mockImplementation((async (o: {
    input: { episodes: { units: { id: string }[] }[] };
  }) => {
    const ids = o.input.episodes.flatMap((e) => e.units.map((u) => u.id));
    if (ids.includes(b.unit.id)) {
      // B's call waits until A's lane has ended, then the run is "killed" in it.
      await aLane;
      aWritten = extractedUnits();
      throw new Error("killed");
    }
    return { observations: [] };
  }) as never);
  try {
    setSettings({ sources: [] });
    appendVerdicts([verdict(a.unit), verdict(b.unit)]);
    const evidence = {
      ...(await gather(
        { from: "2026-10-20", to: "2026-10-21" },
        { resolve: () => null, truth: await loadTruth() },
        { files: false }
      )),
      built: [a, b],
    };
    expect(await extract(evidence, noMatters)).toMatchObject({
      failed: 1,
      read: 1,
    });
    // A's lane was written before B's call ended.
    expect(aWritten).toEqual([a.unit.id]);
    expect(ask).toHaveBeenCalledTimes(2);

    ask.mockClear();
    ask.mockResolvedValue({ observations: [] } as never);
    expect(await extract(evidence, noMatters)).toMatchObject({ read: 1 });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(extractedUnits()).toEqual([a.unit.id, b.unit.id]);

    // Unchanged: no call, nothing written.
    ask.mockClear();
    const before = readFileSync(EXTRACTED, "utf8");
    expect(await extract(evidence, noMatters)).toMatchObject({ read: 0 });
    expect(ask).not.toHaveBeenCalled();
    expect(readFileSync(EXTRACTED, "utf8")).toBe(before);
  } finally {
    ask.mockRestore();
    writes.mockRestore();
    setSettings({ sources });
    for (const f of [EXTRACTED, join(MEMORY, "verdicts.jsonl")]) {
      rmSync(f, { force: true });
    }
  }
});
