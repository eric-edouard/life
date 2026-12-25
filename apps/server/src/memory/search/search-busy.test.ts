import { Database } from "bun:sqlite";
import { describe, expect, it, spyOn } from "bun:test";
import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { madeBy } from "../../test-data/record-fixtures";
import { readCorrections } from "../corrections/corrections";
import {
  readEpisodesByIds,
  readEpisodesOverlapping,
} from "../index/memory-reads";
import { EPISODES, INDEX } from "../store/memory-paths";
import { syncSearchedEpisodes } from "./episode-index-sync";
import { reindex } from "./index-writer";
import { search } from "./search";

const NO_EXTRA = () => [] as const;
const searchPlain = (
  words: string,
  range: { busyMs?: number; from?: string; to?: string } = {}
) => search(words, range, NO_EXTRA);

const episodeLineFixture = (id: string, title: string, what: string): string =>
  `${JSON.stringify({
    copies: [],
    day: "2031-03-02",
    end: null,
    id,
    importance: 2,
    madeBy,
    people: [],
    place: null,
    schemaVersion: 1,
    start: "2031-03-02 10:00",
    title,
    units: [`unit_${id.slice(3)}`],
    what,
    within: null,
  })}\n`;

const BUSY_DAY_RANGE = { from: "2031-03-01", to: "2031-03-03" };
const BUSY_EPISODE_ID = "ep_0000000000b1";
const NO_WAIT_BUSY_MS = 0;
const SHORT_BUSY_MS = 50;

const seedBusyEpisodeIndex = async (): Promise<string> => {
  const day = join(EPISODES, "2031-03-02.jsonl");
  await mkdir(EPISODES, { recursive: true });
  await writeFile(
    day,
    episodeLineFixture(
      BUSY_EPISODE_ID,
      "Harbour ferry",
      "Crossed the harbour by ferry."
    )
  );
  await reindex();
  await appendFile(
    day,
    episodeLineFixture(
      BUSY_EPISODE_ID,
      "Harbour ferry updated",
      "Crossed the harbour later."
    )
  );
  return day;
};

const readBusyByIds = (busyMs: number): string[] =>
  readEpisodesByIds([BUSY_EPISODE_ID], readCorrections(), INDEX, busyMs).map(
    (item) => item.id
  );

const readBusyOverlapping = (busyMs: number): string[] =>
  readEpisodesOverlapping(BUSY_DAY_RANGE, readCorrections(), INDEX, busyMs).map(
    (item) => item.id
  );

const withSeededBusyIndex = async (run: () => Promise<void>): Promise<void> => {
  const day = await seedBusyEpisodeIndex();
  try {
    await run();
  } finally {
    await rm(day, { force: true });
    await rm(INDEX, { force: true });
  }
};

describe("search-busy-index-reads-readonly", () => {
  it("ranged search returns last synced episodes when index.sqlite holds a write transaction", async () => {
    await withSeededBusyIndex(async () => {
      const holder = new Database(INDEX);
      holder.run("begin immediate");
      try {
        expect(
          await searchPlain("harbour", {
            ...BUSY_DAY_RANGE,
            busyMs: SHORT_BUSY_MS,
          })
        ).toContain(BUSY_EPISODE_ID);
        expect(readBusyOverlapping(SHORT_BUSY_MS)).toStrictEqual([
          BUSY_EPISODE_ID,
        ]);
      } finally {
        holder.run("rollback");
        holder.close();
      }
    });
  });

  it("busyMs=0 reads read-only directly without calling openWritable", async () => {
    await withSeededBusyIndex(async () => {
      const openWritableSpy = spyOn(
        await import("../../core/sqlite"),
        "openWritable"
      );
      try {
        expect(readBusyByIds(NO_WAIT_BUSY_MS)).toStrictEqual([BUSY_EPISODE_ID]);
        expect(openWritableSpy).not.toHaveBeenCalled();
      } finally {
        openWritableSpy.mockRestore();
      }
    });
  });

  it("falls back to read-only when openWritable throws busy and rethrows non-busy errors", async () => {
    await withSeededBusyIndex(async () => {
      const openWritableSpy = spyOn(
        await import("../../core/sqlite"),
        "openWritable"
      ).mockImplementation(() => {
        throw new Error("database is locked");
      });
      try {
        expect(readBusyByIds(SHORT_BUSY_MS)).toStrictEqual([BUSY_EPISODE_ID]);
        expect(readBusyOverlapping(SHORT_BUSY_MS)).toStrictEqual([
          BUSY_EPISODE_ID,
        ]);
        expect(() =>
          syncSearchedEpisodes(readCorrections(), INDEX, SHORT_BUSY_MS)
        ).not.toThrow();
        openWritableSpy.mockImplementation(() => {
          throw new Error("disk I/O error");
        });
        expect(() => readBusyOverlapping(SHORT_BUSY_MS)).toThrow(
          "disk I/O error"
        );
      } finally {
        openWritableSpy.mockRestore();
      }
    });
  });
});
