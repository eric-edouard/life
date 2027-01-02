import { describe, expect, it } from "bun:test";

import type { Observation } from "../../records/observation";
import {
  appendHistory,
  appendUnits,
  clearIndexHistory,
  unitOf,
} from "../../test-data/index-history";
import type { ReadCount } from "../../test-data/read-counter";
import { countReads, rowsFrom } from "../../test-data/read-counter";
import { readPageObservations } from "./page-observation-reads";

const reader = {
  corrections: [],
  project: (rows: Observation[]): Promise<Observation[]> =>
    Promise.resolve(rows),
  refOf: (ref: string): string => ref,
};
const query = {
  ids: ["obs_000000000001"],
  recentFrom: "2032-04-01",
  stamp: "directory-and-pages",
};

const workAfter = async (
  history: number
): Promise<{ count: ReadCount; initial: number; seen: string[][] }> => {
  clearIndexHistory();
  appendHistory(history);
  appendUnits([{ u: unitOf(1, "2032-03-01") }], 1);
  const first = await readPageObservations(reader, query);
  first.advance(query.stamp);
  appendUnits([{ u: unitOf(2, "2032-03-02") }], 2);
  const seen: string[][] = [];
  const count = await countReads(async () => {
    const next = await readPageObservations(reader, query);
    seen.push(
      next.all.map((o) => o.id),
      // Killing a run before it finishes does not acknowledge its new facts.
      (await readPageObservations(reader, query)).all.map((o) => o.id)
    );
    next.advance(query.stamp);
    seen.push((await readPageObservations(reader, query)).all.map((o) => o.id));
  });
  return { count, initial: first.all.length, seen };
};

describe("page observation reads", () => {
  it("pages-cursor-bounded: new facts and cites read constant unrelated history, and retry reads the new fact again", async () => {
    const small = 10;
    const large = 100;
    const one = await workAfter(small);
    const ten = await workAfter(large);
    clearIndexHistory();
    const expected = ["obs_000000000001", "obs_000000000002"];
    expect([one.initial, ten.initial]).toStrictEqual([small + 1, large + 1]);
    expect(one.seen).toStrictEqual([expected, expected, query.ids]);
    expect(ten.seen).toStrictEqual(one.seen);
    expect([
      ten.count.decoded,
      rowsFrom(ten.count, "observation_lines"),
    ]).toStrictEqual([
      one.count.decoded,
      rowsFrom(one.count, "observation_lines"),
    ]);
  });
});
