import { expect, test } from "bun:test";

import { searchPassagePeople, searchPassages } from "@voice/db/schema";
import { sql } from "drizzle-orm";

import { testDb } from "../../../test-support/testing";
import {
  lexicalPassageIds,
  MAX_PROBED_PASSAGES,
  meaningCandidates,
  passageRowsQuery,
} from "./passages";

test("voice-search-passages-bounded: meaning rows plateau while old short-query matches remain visible", () => {
  expect(MAX_PROBED_PASSAGES).toBe(2000);
  const env = testDb();
  try {
    for (let batch = 0; batch < 3; batch += 1) {
      for (let i = 0; i < 2500; i += 100) {
        const rows = Array.from({ length: 100 }, (_, j) => {
          const n = batch * 2500 + i + j;
          return {
            capturedFrom: new Date(n + 1),
            conversationId: "fixture-conversation",
            embedding: [1, 0],
            firstTurn: 0,
            id: `passage-${String(n).padStart(5, "0")}`,
            jobId: "fixture-job",
            languageCode: "en",
            lastTurn: 0,
            model: "fixture",
            personIds: n === 0 ? ["fixture-person"] : [],
            speakers: [],
            text: n === 0 ? "xy" : `unrelated ${n}`,
            textHash: `hash-${n}`,
          };
        });
        env.db.insert(searchPassages).values(rows).run();
      }
      if (batch === 0) {
        env.db
          .insert(searchPassagePeople)
          .values({ passageId: "passage-00000", personId: "fixture-person" })
          .run();
      }
      const rows = meaningCandidates(env.db, "fixture", [1, 0], {});
      expect(rows).toHaveLength(MAX_PROBED_PASSAGES);
      expect(rows[0]?.id).toBe(
        `passage-${String((batch + 1) * 2500 - 1).padStart(5, "0")}`
      );
      expect(
        meaningCandidates(env.db, "fixture", [1, 0], {
          people: ["fixture-person"],
        }).map((r) => r.id)
      ).toEqual(["passage-00000"]);
      expect(
        meaningCandidates(env.db, "fixture", [1, 0], {
          from: new Date(1),
          to: new Date(2),
        }).map((r) => r.id)
      ).toEqual(["passage-00000"]);
      expect(lexicalPassageIds(env.db, { text: "xy" })).toEqual([
        "passage-00000",
      ]);
    }
    const seeks = env.db.all<{ detail: string }>(
      sql`explain query plan ${passageRowsQuery(env.db, ["passage-00001"]).getSQL()}`
    );
    expect(seeks.map((r) => r.detail).join("\n")).toContain(
      "SEARCH p USING COVERING INDEX search_passages_conversation"
    );
    // The person filter is an indexed membership seek, never per-passage JSON.
    const plan = env.db
      .all<{ detail: string }>(
        sql`explain query plan select passage_id from search_passage_people where person_id='fixture-person'`
      )
      .map((r) => r.detail)
      .join("\n");
    expect(plan).toContain("SEARCH");
    expect(plan).not.toContain("SCAN search_passage_people");
  } finally {
    env.drop();
  }
});
