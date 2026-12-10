// The one rule for where a conversation stands and why it waits, on its facts alone.
import { expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { conversations, sources } from "@voice/db/schema";
import { eq } from "drizzle-orm";
import { logChange } from "../store/change-log";
// biome-ignore lint/performance/noNamespaceImport: spies replace the real module functions.
import * as runs from "../store/runs";
import { setSwitches } from "../store/switches";
import { mapJob, seedTranscript, testDb } from "../test-support/testing";
import type { Facts, World } from "./conversation-state";
import { conversationStates, stateOf, waitingOf } from "./conversation-state";

const facts = (f: Partial<Facts> = {}): Facts => ({
  busy: false,
  due: false,
  failed: false,
  for_credits: false,
  id: "c",
  imported: false,
  mac_held: false,
  open: false,
  reason: null,
  sent: false,
  stalled: false,
  state: "transcribed",
  summarized: false,
  words: false,
  ...f,
});
const world = (w: Partial<World> = {}): World => ({
  ai: true,
  creditsOut: false,
  macAble: true,
  recording: false,
  transcription: true,
  ...w,
});

test("state: words, then where its audio is", () => {
  expect(stateOf(facts({ busy: true, words: true }))).toBe("transcribing");
  expect(stateOf(facts({ summarized: true, words: true }))).toBe("summarized");
  expect(stateOf(facts({ words: true }))).toBe("transcribed");
  expect(stateOf(facts({ busy: true, sent: true }))).toBe("transcribing");
  expect(stateOf(facts({ busy: true }))).toBe("uploaded");
  expect(stateOf(facts({ failed: true }))).toBe("failed");
  expect(stateOf(facts())).toBe("transcribed");
});

test("waiting: its audio first, then the Mac's watermark, the phone, the summary", () => {
  const out = facts({ busy: true });
  expect(waitingOf(out, world({ transcription: false }))).toBe(
    "transcriptionOff"
  );
  expect(waitingOf(out, world({ creditsOut: true }))).toBe("creditsOut");
  // With the speech service, only a conversation with a block waiting for credits says so.
  expect(waitingOf({ ...out, for_credits: true }, world())).toBe("creditsOut");
  expect(waitingOf(out, world())).not.toBe("creditsOut");
  expect(waitingOf(out, world())).toBeNull();
  expect(waitingOf(facts({ mac_held: true }), world())).toBe("macAway");
  const quiet = facts({ open: true, stalled: true });
  expect(waitingOf(quiet, world({ recording: true }))).toBe("phoneQuiet");
  expect(waitingOf(quiet, world())).toBeNull();
  const due = facts({ due: true, words: true });
  // Summaries off (the default): none is coming, so none waits.
  expect(waitingOf(due, world({ ai: false, macAble: false }))).toBeNull();
  expect(waitingOf(due, world({ macAble: false }))).toBe("macAway");
  expect(
    waitingOf(facts({ words: true }), world({ macAble: false }))
  ).toBeNull();
  expect(
    waitingOf(
      facts({ busy: true, imported: true }),
      world({ transcription: false })
    )
  ).toBeNull();
});

test("voice-conversation-states-scoped-due: incremental refresh updates open and touched conversations and skips untouched settled ones", () => {
  const env = testDb();
  try {
    setSwitches(env.db, { ai: true, transcription: true });
    const start = Date.parse("2026-12-09T10:00:00.000Z");
    const sourceId = randomUUID();
    env.db
      .insert(sources)
      .values({
        heardThrough: new Date(start + 3_600_000),
        id: sourceId,
      })
      .run();
    const settledId = randomUUID();
    const openId = randomUUID();
    env.db
      .insert(conversations)
      .values([
        {
          captureEndedAt: new Date(start + 60_000),
          captureStartedAt: new Date(start),
          closedAt: new Date(start + 600_000),
          id: settledId,
          sourceId,
        },
        {
          captureEndedAt: new Date(start + 180_000),
          captureStartedAt: new Date(start + 120_000),
          id: openId,
          sourceId,
        },
      ])
      .run();
    const openJob = seedTranscript(env.db, [
      { end: 5, speakerId: "speaker_0", start: 0, text: "hello" },
    ]);
    mapJob(env.db, openJob, [[start + 125_000, start + 130_000]]);
    const states = conversationStates(env.db, {
      creditsOut: () => false,
      macAble: () => false,
      macStuckSince: () => null,
    });
    const scopedCalls: (string[] | null)[] = [];
    const origRunDue = runs.runDue;
    const dueSpy = spyOn(runs, "runDue").mockImplementation((db, ids) => {
      scopedCalls.push(ids);
      return origRunDue(db, ids);
    });
    const now = new Date(start + 3_600_000);
    try {
      states.refresh(now);
      const read = (id: string) =>
        env.db.query.conversations
          .findFirst({ where: eq(conversations.id, id) })
          .sync();
      expect(read(openId)?.waitingReason).toBe("macAway");
      expect(read(settledId)?.waitingReason).toBeNull();
      expect(scopedCalls).toEqual([null]);

      // Incremental tick with no new changes: scopes runDue to open conversations only.
      scopedCalls.length = 0;
      states.refresh(now);
      expect(read(openId)?.waitingReason).toBe("macAway");
      expect(scopedCalls).toEqual([[openId]]);

      // Touching the settled conversation with a new turn scopes runDue to open + touched only.
      scopedCalls.length = 0;
      const settledJob = seedTranscript(env.db, [
        { end: 10, speakerId: "speaker_0", start: 0, text: "missed turn" },
      ]);
      mapJob(env.db, settledJob, [[start + 10_000, start + 20_000]]);
      logChange(env.db, "conversation", [settledId]);
      states.refresh(now);
      expect(read(settledId)?.waitingReason).toBe("macAway");
      expect(scopedCalls).toEqual([[openId, settledId]]);

      // Once all conversations are settled and nothing changed (after the previous update's own change-log entry drains),
      // incremental refresh skips runDue completely.
      env.db
        .update(conversations)
        .set({ closedAt: now })
        .where(eq(conversations.id, openId))
        .run();
      states.refresh(now);
      scopedCalls.length = 0;
      states.refresh(now);
      expect(read(openId)?.waitingReason).toBe("macAway");
      expect(scopedCalls).toEqual([]);
    } finally {
      dueSpy.mockRestore();
    }
  } finally {
    env.drop();
  }
});
