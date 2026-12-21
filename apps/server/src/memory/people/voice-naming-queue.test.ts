import { afterAll, beforeAll, expect, test } from "bun:test";

import { setSettings, settings } from "../../core/settings";
import {
  createVoiceNamingHarness,
  VOICE_NAMING_V1_LINE,
} from "../../test-data/voice-naming-harness";
import { unnamedTurnKey } from "../units/voice-units";
import { READS } from "./read-replies";
import { storeReply } from "./store-reply";
import { readVoiceCardParts } from "./voice-card-parts";
import { voiceNaming } from "./voice-naming";

let harness: Awaited<ReturnType<typeof createVoiceNamingHarness>>;
beforeAll(async () => {
  setSettings({ sources: [...settings().sources, "voice"] });
  harness = await createVoiceNamingHarness();
});
afterAll(async () => {
  await harness.cleanup();
});

test("skips queueing parts whose unnamed voices all belong to recurring queue groups already at sure consensus, respecting where, again, and hiding", async () => {
  const sOpen = harness.sceneOf({
    before: true,
    queue: (job) => [
      {
        clips: [],
        conversations: 2,
        evidence: [],
        id: "q-sure",
        isLikely: false,
        kind: "new_person",
        likely: [],
        name: null,
        personId: null,
        voices: [
          {
            conversationId: "c0",
            jobId: `${job}-0`,
            speakerLabel: "speaker_1",
          },
          { conversationId: "c1", jobId: job, speakerLabel: "speaker_1" },
        ],
        words: 100,
      },
    ],
    voices: (job, before) => [harness.row(before), harness.row(job)],
  });
  // Seed a sure guess for c0's voice in sOpen.where (never READ_REPLIES).
  storeReply(
    {
      at: "2026-10-09T12:00:00.000Z",
      madeBy: {
        engine: "codex",
        model: "m",
        prompt: READS.voice_naming.prompt,
        run: "r-sure",
      },
      messages: [
        `${sOpen.job}-0:0@2026-10-09T10:00:00.000Z person:me`,
        unnamedTurnKey(
          `${sOpen.job}-0:1@2026-10-09T10:01:00.000Z`,
          "speaker_1"
        ),
      ],
      promptDigest: "0123456789abcdef",
      read: "voice_naming",
      reply: {
        voices: [
          {
            confidence: "sure",
            lines: [1],
            person: "person:dana",
            voice: "V1",
          },
        ],
      },
      schemaVersion: 1,
      starts: [0],
    },
    "2026-10-09T10:00:00.000Z",
    sOpen.where
  );
  // Both c0 and c1 belong to q-sure which already has a sure consensus in sOpen.where -> 0 calls queued.
  const skipped = await harness.workOf(sOpen);
  expect(skipped.counts.calls).toBe(0);
  // Bypassed when `again: true`.
  const againWork = await harness.workOf(sOpen, [], { again: true });
  expect(againWork.counts.calls).toBeGreaterThanOrEqual(1);
  // Bypassed when `hiding: true` (on a scene with answered voices).
  const s = harness.sceneOf({
    before: true,
    name: "Dana",
    queue: (job) => [
      {
        clips: [],
        conversations: 2,
        evidence: [],
        id: "q-sure",
        isLikely: false,
        kind: "new_person",
        likely: [],
        name: null,
        personId: null,
        voices: [
          {
            conversationId: "c0",
            jobId: `${job}-0`,
            speakerLabel: "speaker_1",
          },
          { conversationId: "c1", jobId: job, speakerLabel: "speaker_1" },
        ],
        words: 100,
      },
    ],
    voices: (job, before) => [
      harness.row(before, {
        basis: "owner",
        personId: "p1",
        status: "person",
      }),
      harness.row(job, {
        basis: "owner",
        personId: "p1",
        status: "person",
      }),
    ],
  });
  const hidingWork = await harness.workOf(s, [], { hiding: true });
  expect(hidingWork.counts.calls).toBeGreaterThanOrEqual(1);
});

test("a card's voice heard as not talking with him is still read, from its own recording and with no such prefix, however old, and once", async () => {
  // His own voice nobody named: the voice server hears it as talking with someone else than him.
  const t = harness.sceneOf({
    count: 10,
    kinds: (job) => [
      {
        jobId: job,
        kind: "live",
        speakerLabel: "speaker_1",
        withOwner: false,
      },
    ],
    queue: (job) => [
      {
        clips: [],
        conversations: 1,
        evidence: [],
        id: "g1",
        isLikely: false,
        kind: "new_person",
        likely: [],
        name: null,
        personId: null,
        voices: [
          { conversationId: "c1", jobId: job, speakerLabel: "speaker_1" },
        ],
        words: 400,
      },
    ],
    voices: (job) => [harness.row(job)],
  });
  // The conversation's own read leaves the voice out: nothing to name there.
  expect((await harness.workOf(t)).counts.calls).toBe(0);
  const later = new Date("2027-02-01T10:00:00.000Z");
  const cards = async () =>
    await harness.namingWorkOf(
      {
        parts: await readVoiceCardParts(later, harness.people, t.where, t.open),
      },
      t
    );
  harness.resetAsked();
  await voiceNaming(
    await cards(),
    40,
    t.where,
    harness.stepOf(() => ({
      voices: [{ confidence: "likely", lines: [1], person: "me", voice: "V1" }],
    }))
  );
  expect(harness.asked).toHaveLength(1);
  expect(harness.asked[0]?.lines[1]).toMatch(VOICE_NAMING_V1_LINE);
  expect(JSON.stringify(harness.asked[0]?.lines)).not.toContain(
    "not talking with him"
  );
  // Life now has someone to suggest, him: the card is not read again.
  expect(
    await readVoiceCardParts(later, harness.people, t.where, t.open)
  ).toEqual([]);
});
