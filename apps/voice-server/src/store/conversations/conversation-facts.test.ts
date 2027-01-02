import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { conversations, transcriptionJobs } from "@voice/db/schema";
import { eq } from "drizzle-orm";

import { seedTranscript, testDb } from "../../../test-support/testing";
import { readConversationFacts } from "../index";

const AT = Date.parse("2026-10-01T02:00:00Z");
const PLACEHOLDER = /\?/gu;
const SOURCES = ["a", "b"] as const;
const STATES = ["queued", "submitted", "completed", "failed"] as const;
// Ranges in seconds: apart, touching and overlapping.
const CONVERSATIONS = [
  [0, 10],
  [10, 20],
  [40, 60],
  [90, 95],
] as const;
const JOBS = [
  [0, 10],
  [15, 45],
  [59, 61],
  [95, 99],
] as const;

const env = testDb();
afterAll(env.drop);
beforeEach(() => {
  env.db.delete(conversations).run();
});

const at = (seconds: number) => new Date(AT + seconds * 1000);

const seedConversations = () =>
  SOURCES.flatMap((sourceId) =>
    CONVERSATIONS.map(([start, end]) => {
      const id = randomUUID();
      env.db
        .insert(conversations)
        .values({
          captureEndedAt: at(end),
          captureStartedAt: at(start),
          id,
          sourceId,
        })
        .run();
      return { end, id, sourceId, start };
    })
  );

const placeJob = (
  id: string,
  sourceId: string,
  [start, end]: readonly [number, number],
  state: (typeof STATES)[number]
) => {
  env.db
    .update(transcriptionJobs)
    .set({ captureEnd: at(end), captureStart: at(start), sourceId, state })
    .where(eq(transcriptionJobs.id, id))
    .run();
};

interface JobFacts {
  busy: number;
  failed: number;
  id: string;
  sent: number;
}
const factsOf = (ids: string[]) =>
  readConversationFacts<JobFacts>(env.db, 0, ids);

describe("the jobs a conversation waits on", () => {
  test("voice-conversation-facts-jobs: only its own source's jobs that overlap it, by their state", () => {
    const seeded = seedConversations();
    const ids = seeded.map((c) => c.id);
    const jobId = seedTranscript(env.db, []);
    for (const sourceId of SOURCES) {
      for (const job of JOBS) {
        for (const state of STATES) {
          placeJob(jobId, sourceId, job, state);
          const facts = new Map(factsOf(ids).map((f) => [f.id, f]));
          for (const c of seeded) {
            const touches =
              c.sourceId === sourceId && job[0] < c.end && job[1] > c.start;
            const fact = facts.get(c.id);
            expect({
              busy: Boolean(fact?.busy),
              failed: Boolean(fact?.failed),
              sent: Boolean(fact?.sent),
            }).toEqual({
              busy: touches && (state === "queued" || state === "submitted"),
              failed: touches && state === "failed",
              sent: touches && state === "submitted",
            });
          }
        }
      }
    }
  });

  // By source, an old conversation read every later job of its source from disk, on the thread that serves clips.
  test("voice-conversation-facts-plan: jobs are found by state, never by walking the source's", () => {
    const [first] = seedConversations();
    const { $client: client } = env.db;
    const prepared = spyOn(client, "prepare");
    let texts: string[] = [];
    try {
      factsOf([first?.id ?? ""]);
      texts = prepared.mock.calls
        .map(([text]) => text)
        .filter((text) => text.includes("as for_credits"));
    } finally {
      prepared.mockRestore();
    }
    expect(texts).toHaveLength(1);
    const [text = ""] = texts;
    const steps = client
      .prepare<{ detail: string }, string[]>(`explain query plan ${text}`)
      .all(...Array.from(text.matchAll(PLACEHOLDER), () => "[]"))
      .map((row) => row.detail)
      .filter((step) => /^(?:SCAN|SEARCH) j\b/u.test(step));
    expect(steps).toHaveLength(4);
    for (const step of steps) {
      expect(step).toContain("(state=?");
    }
  });
});
