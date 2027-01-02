import { describe, expect, it, spyOn } from "bun:test";

import type { Db } from "@voice/db";
import { conversations, speechFragments } from "@voice/db/schema";
import { sql } from "drizzle-orm";

import { testDb } from "../../../test-support/testing";
import { latestSeq, logChange } from "../housekeeping/change-log";
import {
  liveNamingConversations,
  namingChangesSql,
  readNamingChanges,
} from "../people/naming-rows";
import { openFragments } from "./jobs";

const seeksChange = /SEARCH change_log[\s\S]+SEARCH c USING INDEX/u;
const sample = {
  count: 259,
  start: 1000,
  end: 2000,
  namingPage: 7,
  fragmentPage: 11,
  digits: 4,
};
const seed = (db: Db): void =>
  db.transaction((tx) => {
    for (let i = 0; i < sample.count; i += 1) {
      const id = String(i).padStart(sample.digits, "0");
      tx.insert(conversations)
        .values({
          id,
          captureStartedAt: new Date(sample.start),
          captureEndedAt: new Date(sample.end),
        })
        .run();
      tx.insert(speechFragments)
        .values({
          id,
          sourceId: "pendant-test",
          captureStart: new Date(sample.start),
          captureEnd: new Date(sample.end),
          audioSha256: id,
          objectKey: `fragments/${id}`,
          pages: [[i, i]],
          map: { segments: [[sample.start, sample.end]], separatorMs: 0 },
        })
        .run();
    }
  });
const fixture = (): ReturnType<typeof testDb> => {
  const env = testDb();
  seed(env.db);
  return env;
};
describe("bounded voice queues", () => {
  it("voice-queue-and-backup-bounded: queues seek through bounded pages including tied instants", () => {
    const env = fixture();
    const queries = spyOn(env.db.$client, "prepare");
    try {
      const naming = liveNamingConversations(env.db, sample.namingPage);
      const fragments = openFragments(env.db, sample.fragmentPage);
      const firstNaming = naming.next();
      const firstFragment = fragments.next();
      expect({
        namingFirst:
          firstNaming.done === true ? undefined : firstNaming.value.id,
        namingRest: [...naming].length,
        fragmentFirst:
          firstFragment.done === true
            ? undefined
            : firstFragment.value.fragment.id,
        fragmentRest: new Set([...fragments].map((row) => row.fragment.id))
          .size,
      }).toStrictEqual({
        namingFirst: "0000",
        namingRest: sample.count - 1,
        fragmentFirst: "0000",
        fragmentRest: sample.count - 1,
      });
      const reads = queries.mock.calls.filter(
        ([statement]) =>
          statement.includes('from "speech_fragments"') ||
          statement.includes('from "conversations"')
      );
      expect({
        several: reads.length > sample.count / sample.fragmentPage,
        bounded: reads.every(([statement]) => statement.includes("limit ?")),
      }).toStrictEqual({ several: true, bounded: true });
    } finally {
      queries.mockRestore();
      env.drop();
    }
  });
});

describe("naming changes", () => {
  it("streams every change beyond the first page", () => {
    const env = fixture();
    try {
      const since = latestSeq(env.db);
      logChange(
        env.db,
        "conversation",
        [...liveNamingConversations(env.db)].map((row) => row.id)
      );
      expect([
        ...readNamingChanges(env.db, since, latestSeq(env.db), false),
      ]).toHaveLength(sample.count);
    } finally {
      env.drop();
    }
  });
  it("voice-queue-progress: a single change seeks the log and its holder including a retirement", () => {
    const env = fixture();
    try {
      const { since, through } = retireOne(env.db);
      const rows = [...readNamingChanges(env.db, since, through, false)];
      expect(rows.map((row) => row.id)).toStrictEqual(["0001", "0002"]);
      expect(rows[0]?.started).toBe(sample.start);
      expect(rows[1]?.started).toBeNull();
      expect(planOfChanges(env.db, since, through)).toMatch(seeksChange);
    } finally {
      env.drop();
    }
  });
});
const planOfChanges = (db: Db, since: number, through: number): string =>
  db
    .all<{ detail: string }>(
      sql`explain query plan ${namingChangesSql(since, through, false)}`
    )
    .map((r) => r.detail)
    .join("\n");

const retireOne = (db: Db): { since: number; through: number } => {
  const since = latestSeq(db);
  logChange(db, "conversation", ["0001", "0002"]);
  logChange(db, "conversation", "0001");
  const through = latestSeq(db);
  db.update(conversations)
    .set({ retiredAt: new Date(sample.end) })
    .where(sql`id = '0002'`)
    .run();
  return { since, through };
};
