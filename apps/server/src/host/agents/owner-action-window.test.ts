import { describe, expect, it, spyOn } from "bun:test";
import { rm } from "node:fs/promises";

import { MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { deletionsOf } from "../../memory/corrections/deletions";
import { OwnerChange } from "../../records/owner-change";
import { OWNER_CHANGES } from "../settings/owner-changes";
import { readActionLog } from "./action-log";

const PAGE_SIZE = 50;
const BASE_ROWS = 200;
const GROWTH = 10;
const rowsOfCount = (count: number): OwnerChange[] =>
  Array.from({ length: count }, (_, i) => ({
    act: "setting",
    allowedBy: "his tap",
    at: new Date(
      Date.parse("2025-01-01T00:00:00.000Z") + i * MIN
    ).toISOString(),
    ref: `setting.${i}`,
    schemaVersion: 1,
    what: `changed ${i}`,
  }));
const measure = async (
  count: number
): Promise<{ parsed: number; more: boolean[]; refs: string[] }> => {
  await rm(OWNER_CHANGES, { force: true });
  appendJsonl(OWNER_CHANGES, OwnerChange, rowsOfCount(count));
  const stats = { parsed: 0 };
  const { parse } = JSON;
  const spy = spyOn(JSON, "parse").mockImplementation((...args): unknown => {
    if (args[0].includes('"ref":"setting.')) {
      stats.parsed += 1;
    }
    const value: unknown = parse(...args);
    return value;
  });
  try {
    const first = readActionLog({ limit: PAGE_SIZE }, deletionsOf([]));
    const next = readActionLog(
      { before: first.acts.at(-1)?.at, limit: PAGE_SIZE },
      deletionsOf([])
    );
    return {
      ...stats,
      more: [first.more, next.more],
      refs: [...first.acts, ...next.acts].map((row) => row.ref),
    };
  } finally {
    spy.mockRestore();
  }
};

describe("owner action-log window", () => {
  it("host-action-log-bounded-window: cold pages parse only the tail with 10x history and continue without gaps", async (): Promise<void> => {
    try {
      const small = await measure(BASE_ROWS);
      const large = await measure(BASE_ROWS * GROWTH);
      expect(large.parsed).toBe(small.parsed);
      expect(large.parsed).toBeLessThan(BASE_ROWS);
      for (const [result, count] of [
        [small, BASE_ROWS],
        [large, BASE_ROWS * GROWTH],
      ] as const) {
        expect(result.more).toStrictEqual([true, true]);
        expect(result.refs).toStrictEqual(
          rowsOfCount(count)
            .slice(-2 * PAGE_SIZE)
            .toReversed()
            .map((row) => row.ref)
        );
      }
    } finally {
      await rm(OWNER_CHANGES, { force: true });
    }
  });
});
