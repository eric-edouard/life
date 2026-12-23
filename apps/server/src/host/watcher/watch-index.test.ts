import { Database } from "bun:sqlite";
import { expect, test as it, spyOn } from "bun:test";
import {
  existsSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import * as logs from "../../core/log";
import { TRUTH } from "../../memory/identity/read-truth";
import { INDEX, UNITS } from "../../memory/store/memory-paths";
import * as sources from "../../memory/units/sources";
import * as unitWriter from "../../memory/units/unit-writer";
import { Unit } from "../../records/unit";
import { unit } from "../../test-data/record-fixtures";
import { voiceStore } from "../../test-data/store-fixtures";
import { publishToday, syncVoiceIndex, voiceSyncWait } from "./watch-index";

it("voice-off-staleness-reindex: a truth edit reprojects kept unit names even while voice is off", async (): Promise<void> => {
  const file = join(TRUTH, "people.yaml");
  const original = readFileSync(file, "utf8");
  const listening = spyOn(sources, "listening").mockReturnValue(false);
  const kept = unit({ id: "unit_00000000af42", people: ["unknown:Test Ana"] });
  const units = join(UNITS, `${kept.date}.jsonl`);
  const originalUnits = existsSync(units)
    ? readFileSync(units, "utf8")
    : undefined;
  appendJsonl(units, Unit, [kept]);
  const indexedPeople = () => {
    const db = new Database(INDEX, { readonly: true });
    try {
      return db
        .query<{ person: string }, [string]>(
          "select person from unit_people where unit = ?"
        )
        .all(kept.id)
        .map((r) => r.person);
    } finally {
      db.close();
    }
  };
  try {
    await publishToday();
    expect(indexedPeople()).toContain("person:test-ana");
    writeFileSync(file, original.replace("name: Test Ana", "name: Test Bea"));
    const changed = new Date("2030-01-01T00:00:00Z");
    utimesSync(file, changed, changed);
    await publishToday();
    expect(indexedPeople()).not.toContain("person:test-ana");
    expect(indexedPeople()).toContain("unknown:Test Ana");
  } finally {
    listening.mockRestore();
    writeFileSync(file, original);
    if (originalUnits === undefined) {
      rmSync(units, { force: true });
    } else {
      writeFileSync(units, originalUnits);
    }
  }
});

it("units-in-the-log: what memory wrote is logged by source as ids alone, and a tick that wrote nothing logs nothing", async (): Promise<void> => {
  const wrote = [
    unit({
      id: "unit_0000000000b1",
      people: ["unknown:+33199000101"],
      source: "whatsapp",
      title: "Made-up chat at 1 Test Street",
    }),
    unit({ id: "unit_0000000000b2", source: "whatsapp" }),
    unit({ id: "unit_0000000000b3", source: "gmail" }),
  ];
  const diff = { added: 0, changed: 3, dates: [], hasGoneOrBack: false };
  const published = spyOn(unitWriter, "publishTodayUnits")
    .mockResolvedValueOnce({ ...diff, removed: 0, written: wrote })
    .mockResolvedValueOnce({ ...diff, removed: 0, written: [] });
  const log = spyOn(logs, "log");
  const lines = () => log.mock.calls.filter(([k]) => k === "memory.units");
  try {
    await publishToday();
    const expected = [
      [
        "memory.units",
        {
          source: "whatsapp",
          units: ["unit_0000000000b1", "unit_0000000000b2"],
        },
      ],
      ["memory.units", { source: "gmail", units: ["unit_0000000000b3"] }],
    ];
    expect(lines()).toMatchObject(expected);
    await publishToday();
    expect(lines()).toHaveLength(2);
    // Nothing new from the voice server: no unit is read or written.
    const store = voiceStore();
    try {
      expect(await syncVoiceIndex(store, null)).toBeNull();
    } finally {
      store.close();
    }
    expect(lines()).toHaveLength(2);
  } finally {
    published.mockRestore();
    log.mockRestore();
  }
});

it("voice-sync-paced: speech landing every few seconds syncs once each 30 s; the first is due at once, and a clock set back holds nothing", (): void => {
  const at = Date.parse("2026-12-23T12:00:00Z");
  expect(voiceSyncWait(0, at)).toBe(0);
  expect(voiceSyncWait(at, at + 4000)).toBe(26_000);
  expect(voiceSyncWait(at, at + 30_000)).toBe(0);
  expect(voiceSyncWait(at, at - 3_600_000)).toBe(0);
});
