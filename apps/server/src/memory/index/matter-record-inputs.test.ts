import { expect, test } from "bun:test";

import type { Observation } from "../../records/observation";
import {
  appendUnits,
  clearIndexHistory,
  unitOf,
} from "../../test-data/index-history";
import { countReads, rowsFrom } from "../../test-data/read-counter";
import { readMatterRecordInputs } from "./memory-reads";

test("matter records fetch each overlapping source sibling once in sequence order", async () => {
  clearIndexHistory();
  try {
    const old = "2032-03-01";
    const recentFromDay = "2032-03-02";
    const step = unitOf(1, old);
    appendUnits(
      [
        { u: step },
        {
          o: { source: { channel: "whatsapp", ref: "w1" } },
          u: unitOf(2, old),
        },
        { u: unitOf(3, old) },
        { o: { type: "promise" }, u: unitOf(4, recentFromDay) },
      ],
      1
    );
    const reader = {
      corrections: [],
      project: (rows: Observation[]) => Promise.resolve(rows),
      refOf: (ref: string) => ref,
    };
    const read = async (stepRefs: string[]) =>
      (
        await readMatterRecordInputs({ recentFromDay, stepRefs }, reader)
      ).now.all.map((o) => o.source.ref);
    const count = await countReads(async () => {
      expect(await read([step.id, "obs_000000000004"])).toEqual([
        "w1",
        "w1",
        "w4",
      ]);
    });
    expect(rowsFrom(count, "observation_lines")).toBe(3);
    expect(await read([])).toEqual(["w4"]);
  } finally {
    clearIndexHistory();
  }
});
