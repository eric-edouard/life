import { describe, expect, it, spyOn } from "bun:test";
import type { Db } from "@voice/db";
import { conversations, speechFragments } from "@voice/db/schema";
import { testDb } from "../test-support/testing";
import { openFragments } from "./jobs";
import { liveNamingConversations } from "./naming-rows";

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
      expect({
        namingFirst: naming.next().value?.id,
        namingRest: [...naming].length,
        fragmentFirst: fragments.next().value?.fragment.id,
        fragmentRest: new Set([...fragments].map((row) => row.fragment.id))
          .size,
      }).toStrictEqual({
        namingFirst: "0000",
        namingRest: sample.count - 1,
        fragmentFirst: "0000",
        fragmentRest: sample.count - 1,
      });
      const reads = queries.mock.calls.filter(
        ([sql]) =>
          String(sql).includes('from "speech_fragments"') ||
          String(sql).includes('from "conversations"')
      );
      expect({
        several: reads.length > sample.count / sample.fragmentPage,
        bounded: reads.every(([sql]) => String(sql).includes("limit ?")),
      }).toStrictEqual({ several: true, bounded: true });
    } finally {
      queries.mockRestore();
      env.drop();
    }
  });
});
