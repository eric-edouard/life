import type { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { rm } from "node:fs/promises";

import { countReads } from "../../test-data/read-counter";
import { madeBy } from "../../test-data/record-fixtures";
import { openMemoryStore } from "../index/memory-store";
import { storeReply } from "../people/store-reply";
import { READ_REPLIES } from "../store/memory-paths";
import { readSummaryIndexWork } from "./summary-index-work";

const DIGEST_LENGTH = 16;
const BASE = {
  at: "2032-03-01T10:00:00.000Z",
  madeBy,
  messages: ["job-1:0@2032-03-01T10:00:00.000Z me"],
  promptDigest: "0".repeat(DIGEST_LENGTH),
  schemaVersion: 1 as const,
  starts: [0],
};
const SUMMARY = {
  ...BASE,
  read: "conversation_summary" as const,
  reply: { summary: "A meeting." },
};
const HISTORY = 100;
const read = (): Promise<[]> => Promise.resolve([]);

const seedSummaries = async (db: Database): Promise<void> => {
  for (let i = 0; i < HISTORY; i += 1) {
    storeReply(SUMMARY, BASE.at);
  }
  (await readSummaryIndexWork(db, true, read)).advance();
};

describe("summary index work", () => {
  it("summary-index-cursor: unrelated new read replies never fold older summaries", async () => {
    const { db } = openMemoryStore();
    try {
      await seedSummaries(db);
      storeReply(
        { ...BASE, read: "mentions", reply: { exchanges: [] } },
        BASE.at
      );
      const unrelated = await countReads(async () => {
        const result = await readSummaryIndexWork(db, false, read);
        expect(result.summaries).toBeUndefined();
        result.advance();
      });
      storeReply(SUMMARY, BASE.at);
      const changed = await readSummaryIndexWork(db, false, read);
      expect([changed.summaries, unrelated.decoded]).toStrictEqual([[], 1]);
    } finally {
      db.close();
      await rm(READ_REPLIES, { recursive: true, force: true });
    }
  });
});
