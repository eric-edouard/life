import { expect, test } from "bun:test";
import { transcriptionJobs } from "@voice/db/schema";
import { eq } from "drizzle-orm";
import { seedTranscript, testDb } from "../test-support/testing";
import { back, retry } from "./job-sends";

test("voice-paid-work-maybe-billed-refused: durable billed proof defeats a stale unbilled caller", () => {
  const env = testDb();
  try {
    for (const change of [back, retry]) {
      const id = seedTranscript(env.db, []);
      env.db
        .update(transcriptionJobs)
        .set({
          maybeBilled: true,
          requestSentAt: new Date(100),
          state: "submitted",
        })
        .where(eq(transcriptionJobs.id, id))
        .run();
      const stored = env.db
        .select()
        .from(transcriptionJobs)
        .where(eq(transcriptionJobs.id, id))
        .get();
      if (!stored) {
        throw new Error("missing fixture send");
      }
      const stale = { ...stored, maybeBilled: false };
      expect(change(env.db, stale, "original failure")).toBe("failed");
      expect(
        env.db
          .select()
          .from(transcriptionJobs)
          .where(eq(transcriptionJobs.id, id))
          .get()
      ).toMatchObject({
        error: "original failure",
        maybeBilled: true,
        state: "failed",
      });
      expect(change(env.db, stale, "stale reader")).toBeNull();
    }
  } finally {
    env.drop();
  }
});

test("voice-claim-unattempted-first: bounded reconciliation advances past unanswered sends and wraps", async () => {
  const fixture = testDb();
  const { reconcile } = await import("./job-results");
  const { testConfig } = await import("../test-support/testing");
  const cursor: { after: import("../store/jobs").SubmittedPosition | null } = {
    after: null,
  };
  try {
    for (let i = 0; i < 65; i += 1) {
      const id = seedTranscript(fixture.db, []);
      fixture.db
        .update(transcriptionJobs)
        .set({
          requestSentAt: new Date(Date.parse("2099-01-01T00:00:00Z") + i),
          state: "submitted",
        })
        .where(eq(transcriptionJobs.id, id))
        .run();
    }
    const check = () =>
      reconcile(
        fixture.db,
        testConfig("http://localhost:1"),
        () => Promise.resolve(),
        () => undefined,
        cursor
      );
    expect(await check()).toMatchObject({ checked: 50, failed: 0 });
    const first = cursor.after?.id;
    expect(await check()).toMatchObject({ checked: 15, failed: 0 });
    expect(cursor.after?.id).not.toBe(first);
    expect(await check()).toMatchObject({ checked: 50, failed: 0 });
    expect(cursor.after?.id).toBe(first);
  } finally {
    fixture.drop();
  }
});
