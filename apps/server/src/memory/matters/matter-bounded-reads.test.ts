import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { countReads, rowsFrom } from "../../test-data/read-counter";
import type { MatterSeed } from "../../test-data/test-matters";
import { seedMatterEvents } from "../../test-data/test-matters";
import { NO_DELETIONS } from "../corrections/deletions";
import { indexFileOf } from "./matter-index";
import {
  HAND_OUT_CANDIDATES,
  readArrivalMatters,
  readAutomaticAssignmentCandidates,
  readOpenMatters,
  readSweepMatters,
  SWEEP_CANDIDATES,
} from "./matter-index-reads";

const A = "matter_00000000000a";
const B = "matter_00000000000b";
const C = "matter_00000000000c";
const AT = "2026-10-01T00:00:00Z";
const NOW = new Date("2026-12-12T00:00:00Z");
const FUTURE = "2027-02-01T00:00:00Z";
const FULL_SCAN = /SCAN matters(?:$| )/u;
const BACKGROUND_MATTERS = 80;
const FIRST_ID = 100;
const HEX = 16;
const ID_LENGTH = 12;
const WATCH: NonNullable<MatterSeed["watch"]> = {
  ends: false,
  expects: "A reply",
  triggers: [{ person: "person:waiting" }],
  until: FUTURE,
};
const SEEDS: MatterSeed[] = [
  ...Array.from({ length: BACKGROUND_MATTERS }, (_, n) => ({
    id: `matter_${(n + FIRST_ID).toString(HEX).padStart(ID_LENGTH, "0")}`,
    at: AT,
    followedFor: "money" as const,
    nextLook: FUTURE,
    watch: WATCH,
  })),
  {
    id: A,
    at: AT,
    followedFor: "money",
    nextLook: "2026-12-11T00:00:00Z",
    watch: WATCH,
  },
  {
    id: B,
    at: "2026-12-11T00:00:00Z",
    followedFor: "money",
    nextLook: FUTURE,
    watch: WATCH,
  },
  {
    id: C,
    at: AT,
    followedFor: "money",
    nextLook: FUTURE,
    watch: WATCH,
    nextStep: { kind: "do", text: "Check the parcel" },
    people: ["person:parcel"],
  },
];
interface Fixture extends AsyncDisposable {
  db: Database;
  file: string;
}
const fixture = async (): Promise<Fixture> => {
  const dir = await mkdtemp(join(tmpdir(), "matter-bounded-"));
  const file = join(dir, "matter-log.jsonl");
  seedMatterEvents(SEEDS, file);
  readOpenMatters(NO_DELETIONS, file);
  const db = new Database(indexFileOf(file));
  return {
    file,
    db,
    async [Symbol.asyncDispose](): Promise<void> {
      db.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
};
const detailsOf = (db: Database, sql: string): string[] =>
  db
    .query<{ detail: string }, Record<string, number>>(
      `explain query plan ${sql}`
    )
    .all({ $now: NOW.getTime(), $ask: NOW.getTime(), $changed: NOW.getTime() })
    .map((r) => r.detail);
describe("bounded matter readers", () => {
  it("matters-bounded-due-index-query: routine sweep and automatic assignment reads exclude unrelated future matters", async () => {
    await using s = await fixture();
    const sweep = await countReads(() =>
      expect(
        readSweepMatters(NOW, NO_DELETIONS, s.file).map((m) => m.id)
      ).toEqual([A, B])
    );
    expect(rowsFrom(sweep, "matters")).toBeLessThanOrEqual([A, B].length + 1);
    const hand = await countReads(() =>
      expect(
        readAutomaticAssignmentCandidates(NO_DELETIONS, s.file).map((m) => m.id)
      ).toEqual([C])
    );
    expect(rowsFrom(hand, "matters")).toBeLessThanOrEqual([C].length + 1);
  });
  it("matters-bounded-due-index-query: a held matter with no look and one not judged yet are read; a judged one resting is not", async () => {
    await using s = await fixture();
    const held = "matter_00000000000d";
    const unjudged = "matter_00000000000e";
    seedMatterEvents(
      [
        {
          at: AT,
          closingRefs: [{ at: AT, ref: "msg:whatsapp|clue" }],
          followedFor: "money",
          id: held,
        },
        { at: AT, id: unjudged, nextLook: FUTURE, watch: WATCH },
      ],
      s.file
    );
    expect(
      readSweepMatters(NOW, NO_DELETIONS, s.file).map((m) => m.id)
    ).toEqual([A, B, held, unjudged]);
  });
  it("matters-bounded-due-index-query: due, changed and automatic assignment plans use their indexes", async () => {
    await using s = await fixture();
    const details = detailsOf(
      s.db,
      `select matter_json from matters where ${SWEEP_CANDIDATES}`
    );
    expect(details.some((detail) => FULL_SCAN.test(detail))).toBe(false);
    for (const index of [
      "matters_by_sweep",
      "matters_by_ask_due",
      "matters_by_changed",
      "matters_by_quiet",
    ]) {
      expect(details.some((detail) => detail.includes(index))).toBe(true);
    }
    const hand = s.db
      .query<{ detail: string }, []>(
        `explain query plan select matter_json from matters indexed by matters_by_do where ${HAND_OUT_CANDIDATES}`
      )
      .all();
    expect(hand.some((r) => FULL_SCAN.test(r.detail))).toBe(false);
  });
  it("matters-bounded-due-index-query: arrivals find folded person aliases through indexed search keys", async () => {
    await using s = await fixture();
    const arrival = await countReads(() =>
      expect(
        readArrivalMatters(NOW, NO_DELETIONS, s.file, {
          items: [
            {
              at: AT,
              channel: "whatsapp",
              ref: "unrelated",
              text: "",
              people: ["person:alias"],
            },
          ],
          refOf: (p) => (p === "person:alias" ? "person:parcel" : p),
        }).map((m) => m.id)
      ).toEqual([C])
    );
    expect(rowsFrom(arrival, "matters")).toBeLessThanOrEqual([C].length + 1);
    const sql: string | undefined = arrival.statements.find((stmt) =>
      stmt.sql.includes("json_each")
    )?.sql;
    expect(sql).toBeDefined();
    const plan = s.db
      .query<{ detail: string }, [string, number]>(`explain query plan ${sql}`)
      .all('["person:person:parcel"]', NOW.getTime());
    expect(
      plan.some((r) =>
        r.detail.includes("SEARCH matter_matches USING PRIMARY KEY")
      )
    ).toBe(true);
    expect(plan.some((r) => FULL_SCAN.test(r.detail))).toBe(false);
  });
});
