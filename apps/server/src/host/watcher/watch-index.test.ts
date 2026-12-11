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
import { TRUTH } from "../../memory/identity/read-truth";
import { INDEX, UNITS } from "../../memory/store/memory-paths";
// biome-ignore lint/performance/noNamespaceImport: fake the source-off condition while running the real index path
import * as sources from "../../memory/units/sources";
import { Unit } from "../../records/unit";
import { unit } from "../../test-data/record-fixtures";
import { publishToday } from "./watch-index";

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
