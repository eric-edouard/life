import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { z } from "zod";

import { OWNER_TOKEN, testConfig, testDb } from "../../test-support/testing";
import { createApp } from "../app";
import { services } from "../services";
import { addQuietRange } from "../store/audio/quiet-ranges";
import { latestSeq } from "../store/housekeeping/change-log";

test("a long poll answers as soon as something is written, and empty at its timeout", async () => {
  const env = testDb();
  const s = services(testConfig("http://localhost:1"), env.db, {
    intelligence: null,
    queue: { items: () => [], likeness: () => [], map: () => null },
    search: null,
  });
  const app = createApp(s);
  const PageResponse = z.object({
    cursor: z.string(),
    more: z.boolean(),
    quietRanges: z.array(z.unknown()),
    turns: z.array(z.unknown()),
  });
  const get = async (query: string) =>
    PageResponse.parse(
      await (
        await app.request(`/changes?${query}`, {
          headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
        })
      ).json()
    );
  const start = Date.parse("2026-10-01T00:00:00Z");
  try {
    const since = latestSeq(env.db);
    const asked = Date.now();
    const answer = get(`since=${since}&wait=10`);
    await Bun.sleep(300);
    addQuietRange(env.db, {
      endedAt: new Date(start + 1000).toISOString(),
      id: randomUUID(),
      source: "com.apple.dictation",
      startedAt: new Date(start).toISOString(),
    });
    const page = await answer;
    expect(Date.now() - asked).toBeLessThan(3000);
    expect(page.quietRanges).toHaveLength(1);
    expect(Number(page.cursor)).toBeGreaterThan(since);

    const idle = Date.now();
    const empty = await get(`since=${page.cursor}&wait=1`);
    expect(Date.now() - idle).toBeGreaterThanOrEqual(1000);
    expect(empty.cursor).toBe(page.cursor);
    expect(empty.turns).toEqual([]);
    expect(empty.more).toBe(false);
  } finally {
    await s.worker.stop();
    env.drop();
  }
});
