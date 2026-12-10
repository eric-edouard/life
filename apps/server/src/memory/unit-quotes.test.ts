import { expect, spyOn, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import type { Unit } from "../records/unit";
import { readUnitQuoteDays, UNIT_QUOTES } from "./unit-quotes";
import { writeUnits } from "./unit-writer";

const ref = "msg:line|line:room/target";
const unit = (date: string, quotes: string[]): Unit => ({
  date,
  end: `${date}T12:00:00.000Z`,
  hash: "0123456789abcdef",
  id: `unit_${date.replaceAll("-", "")}0000`,
  key: "room",
  people: [],
  quotes,
  refs: ["line:room/reaction"],
  schemaVersion: 1,
  source: "line",
  start: `${date}T12:00:00.000Z`,
  stats: { chars: 10, fromMe: 0, items: 1 },
  title: "Group",
});

test("quote-day-index: seeks refs, removes rewritten quotes, keeps untouched days and rebuilds a missing or empty index", async () => {
  await writeUnits(["2026-11-02"], [unit("2026-11-02", ["line:room/target"])]);
  await writeUnits(["2026-12-01"], [unit("2026-12-01", ["line:room/target"])]);
  const files = await import("./memory-files");
  const reads = spyOn(files, "readUnits");
  try {
    expect(await readUnitQuoteDays([ref])).toEqual([
      "2026-11-02",
      "2026-12-01",
    ]);
    expect(await readUnitQuoteDays(["msg:whatsapp|line:room/target"])).toEqual(
      []
    );
    expect(reads).not.toHaveBeenCalled();
    await writeUnits(["2026-11-02"], [unit("2026-11-02", [])]);
    expect(await readUnitQuoteDays([ref])).toEqual(["2026-12-01"]);
    expect(reads).not.toHaveBeenCalled();
    for (const suffix of ["", "-wal", "-shm"]) {
      rmSync(`${UNIT_QUOTES}${suffix}`, { force: true });
    }
    expect(await readUnitQuoteDays([ref])).toEqual(["2026-12-01"]);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(await readUnitQuoteDays([ref])).toEqual(["2026-12-01"]);
    expect(reads).toHaveBeenCalledTimes(1);
    for (const suffix of ["", "-wal", "-shm"]) {
      rmSync(`${UNIT_QUOTES}${suffix}`, { force: true });
    }
    writeFileSync(UNIT_QUOTES, "");
    expect(await readUnitQuoteDays([ref])).toEqual(["2026-12-01"]);
    expect(reads).toHaveBeenCalledTimes(2);
  } finally {
    reads.mockRestore();
  }
});
