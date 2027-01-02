import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";

import {
  conversations,
  sources,
  timelineSpans,
  transcriptionJobs,
  turns,
} from "@voice/db/schema";
import { eq } from "drizzle-orm";

import { seedTranscript, testDb } from "../../../test-support/testing";
import { closeAndClassify, groupingSpans, readGroupingWords } from "./grouping";

const AT = Date.parse("2026-10-01T02:00:00Z");
const PLACEHOLDER = /\?/gu;
const FOREVER = Number.POSITIVE_INFINITY;

const env = testDb();
afterAll(env.drop);
beforeEach(() => {
  env.db.delete(turns).run();
  env.db.delete(conversations).run();
});

const ms = (seconds: number) => AT + seconds * 1000;
const at = (seconds: number) => new Date(ms(seconds));

// A job of `sourceId` with one turn over [start, end), named by its word; `hasRange` false leaves its capture range unknown.
const seedTurn = (
  sourceId: string,
  word: string,
  [start, end]: readonly [number, number],
  hasRange = true
) => {
  const jobId = seedTranscript(env.db, []);
  env.db
    .update(transcriptionJobs)
    .set({
      captureEnd: hasRange ? at(end) : null,
      captureStart: hasRange ? at(start) : null,
      sourceId,
      state: "completed",
    })
    .where(eq(transcriptionJobs.id, jobId))
    .run();
  env.db
    .insert(turns)
    .values({
      endAt: at(end),
      jobId,
      language: "en",
      speakerLabel: "speaker_0",
      startAt: at(start),
      text: word,
      turnIndex: 0,
      words: [{ end: ms(end), spacing: "", start: ms(start), text: word }],
    })
    .run();
};

const heard = (cut: number, stop: number) =>
  readGroupingWords(env.db, "a", { cut, stop })
    .flatMap((t) => t.words.map((w) => w.text))
    .toSorted();

// The plan steps over jobs or turns of the statements `run` prepares.
const stepsOf = (run: () => unknown) => {
  const { $client: client } = env.db;
  const prepared = spyOn(client, "prepare");
  let texts: string[] = [];
  try {
    run();
    texts = prepared.mock.calls.map(([text]) => text);
  } finally {
    prepared.mockRestore();
  }
  return texts.flatMap((text) =>
    client
      .prepare<{ detail: string }, string[]>(`explain query plan ${text}`)
      .all(...Array.from(text.matchAll(PLACEHOLDER), () => "[]"))
      .map((row) => row.detail)
      .filter((d) =>
        /^(?:SCAN|SEARCH) (?:transcription_jobs|turns|timeline_spans|j|t)\b/u.test(
          d
        )
      )
  );
};
// Every job of the source, or every turn.
const isWholeSource = (step: string) =>
  step.startsWith("SCAN") || step.endsWith("(source_id=?)");

describe("grouping's reads of a source", () => {
  test("voice-grouping-words: the source's words that overlap the window, and no others", () => {
    seedTurn("a", "before", [0, 10]);
    seedTurn("a", "touching", [10, 20]);
    seedTurn("a", "across", [15, 30]);
    seedTurn("a", "inside", [30, 40]);
    seedTurn("a", "rangeless", [32, 38], false);
    seedTurn("a", "after", [60, 70]);
    seedTurn("b", "another source", [30, 40]);
    expect(heard(ms(20), ms(60))).toEqual(["across", "inside", "rangeless"]);
    expect(heard(ms(20), FOREVER)).toEqual([
      "across",
      "after",
      "inside",
      "rangeless",
    ]);
    expect(heard(-FOREVER, ms(20))).toEqual(["across", "before", "touching"]);
  });

  // Both run on the thread that serves clips, each time a block closes, and read every job of the source from disk.
  test("voice-grouping-plan: a regroup never walks every job of its source", () => {
    seedTurn("a", "inside", [30, 40]);
    env.db
      .insert(conversations)
      .values({
        captureEndedAt: at(40),
        captureStartedAt: at(30),
        id: randomUUID(),
        sourceId: "a",
      })
      .run();
    const source = env.db
      .insert(sources)
      .values({ id: "a" })
      .onConflictDoUpdate({ set: { id: "a" }, target: sources.id })
      .returning()
      .get();
    const words = stepsOf(() =>
      readGroupingWords(env.db, "a", { cut: ms(20), stop: FOREVER })
    );
    const classified = stepsOf(() =>
      closeAndClassify(
        env.db,
        source,
        { cut: ms(20), stop: FOREVER },
        {
          conversations: [],
        }
      )
    );
    expect(words.length).toBeGreaterThan(0);
    expect(classified.length).toBeGreaterThan(0);
    expect([...words, ...classified].filter(isWholeSource)).toEqual([]);
  });

  // Regression case voice-regroup-walks-every-span (23 Dec 2026): each new span read every span the source ever sent, about 0.1 s of nobody answered.
  test("voice-regroup-walks-every-span: a regroup reads the spans of its window alone, the same ones in the same order", () => {
    const facts = {
      audible: [],
      breaks: [],
      pauses: [],
      speech: [],
      unanalyzed: [],
    };
    // Long ones over short ones, equal starts, a first page sent late: by end is no order of start or page.
    const stored = Array.from({ length: 200 }, (_, i) => {
      const start = ((i * 37) % 100) * 10;
      return {
        endAt: at(start + 5 + ((i * 53) % 400)),
        facts,
        firstPage: i,
        sourceId: i % 5 === 0 ? "b" : "a",
        startAt: at(start),
      };
    });
    env.db.insert(timelineSpans).values(stored).run();
    const windows = [
      [-FOREVER, FOREVER],
      [ms(300), FOREVER],
      [ms(305), ms(700)],
      [-FOREVER, ms(400)],
      [ms(1390), FOREVER],
    ] as const;
    for (const [cut, stop] of windows) {
      expect(
        groupingSpans(env.db, "a", { cut, stop }).map((s) => s.firstPage)
      ).toEqual(
        stored
          .filter(
            (s) =>
              s.sourceId === "a" &&
              s.endAt.getTime() > cut &&
              s.startAt.getTime() < stop
          )
          .toSorted(
            (a, b) =>
              a.startAt.getTime() - b.startAt.getTime() ||
              a.firstPage - b.firstPage
          )
          .map((s) => s.firstPage)
      );
    }
    const steps = stepsOf(() =>
      groupingSpans(env.db, "a", { cut: ms(300), stop: FOREVER })
    );
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.filter(isWholeSource)).toEqual([]);
  });
});
