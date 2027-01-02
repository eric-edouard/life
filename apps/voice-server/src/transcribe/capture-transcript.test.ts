import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import {
  conversations,
  quietRanges,
  speakerAssignments,
  transcriptionJobs,
} from "@voice/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { jobBench } from "../../test-support/job-bench";
import { seedConversation, seedTranscript } from "../../test-support/testing";
import { loadInput } from "../intelligence/voices-input";
import { feed } from "../reads/feed";
import { addQuietRange } from "../store/audio/quiet-ranges";
import { latestSeq } from "../store/housekeeping/change-log";
import { rebuildTurns } from "./turns";

const { appWith, auth, env, T0 } = jobBench();

test("voice-reader-route-contract: capture timing keeps the original turn indices and maps only visible words across audio cuts", async () => {
  const app = appWith();
  const job = seedTranscript(
    env.db,
    [
      { end: 5.4, speakerId: "speaker_0", start: 1, text: "Room first later" },
      { end: 12, speakerId: "speaker_1", start: 11, text: "Media" },
      { end: 100, speakerId: "speaker_0", start: 99, text: "Unplaced" },
    ],
    [
      { end: 1.5, speakerId: "speaker_0", start: 1, text: "Room" },
      { end: 2.5, speakerId: "speaker_0", start: 2, text: "first" },
      { end: 5.4, speakerId: "speaker_0", start: 4.4, text: "later" },
    ].map((w) => ({ ...w, logprob: null, spacing: " " }))
  );
  env.db
    .update(transcriptionJobs)
    .set({
      map: {
        segments: [
          [T0, T0 + 3000],
          [T0 + 61_000, T0 + 71_000],
        ],
        separatorMs: 400,
      },
    })
    .where(eq(transcriptionJobs.id, job))
    .run();
  rebuildTurns(env.db, job);
  env.db
    .insert(quietRanges)
    .values({
      endedAt: new Date(T0 + 1800),
      id: randomUUID(),
      source: "com.apple.dictation",
      startedAt: new Date(T0 + 900),
    })
    .run();
  env.db
    .insert(speakerAssignments)
    .values({
      jobId: job,
      source: "owner",
      speakerLabel: "speaker_1",
      status: "media",
    })
    .run();
  const transcriptRespSchema = z.object({
    turns: z.array(z.object({ captureTiming: z.unknown().optional() })),
  });

  const path = `/transcription-jobs/${job}/transcript`;
  const timed = `${path}?captureTiming=true`;
  const plain = await app.request(path, { headers: auth });
  expect(
    transcriptRespSchema.parse(await plain.json()).turns[0]?.captureTiming
  ).toBeUndefined();
  expect((await app.request(timed)).status).toBe(401);
  const captured = await app.request(timed, { headers: auth });
  expect(captured.status).toBe(200);
  const body = transcriptRespSchema.parse(await captured.json());
  expect(body.turns.map((t) => t.captureTiming)).toEqual([
    {
      at: new Date(T0 + 1000).toISOString(),
      text: "first later",
      words: [
        [1000, 1500, 5],
        [61_000, 62_000, 6],
      ],
    },
    { at: new Date(T0 + 68_600).toISOString(), text: "", words: [] },
    null,
  ]);
});

test("feed, capture timing, and model input hide a final instant in quiet and invalidate incremental pulls", async () => {
  const app = appWith();
  const speakerId = "speaker_0";
  const { id, jobId } = seedConversation(
    env.db,
    [{ end: 5, speakerId, start: 0, text: "ก ข ค ง" }],
    {
      at: T0,
      ms: 3000,
      // No spaces in the current words; the fourth is outside the capture map.
      words: ["ก", "ข", "ค", "ง"].map((text, i) => ({
        end: i,
        logprob: null,
        spacing: "",
        speakerId,
        start: i,
        text,
      })),
    }
  );
  // Conversation ends right at the zero-duration final word's start (T0 + 2000).
  env.db
    .update(conversations)
    .set({ captureEndedAt: new Date(T0 + 2000) })
    .where(eq(conversations.id, id))
    .run();
  const expectShown = async (text: string, words: number[][], since = 0) => {
    const response = await app.request(
      `/transcription-jobs/${jobId}/transcript?captureTiming=true`,
      { headers: auth }
    );
    expect(
      z
        .object({
          turns: z.array(z.object({ captureTiming: z.unknown().optional() })),
        })
        .parse(await response.json()).turns[0]?.captureTiming
    ).toMatchObject({
      text,
      words,
    });
    expect(feed(env.db, since).turns[0]).toMatchObject({ text, words });
    expect(loadInput(env.db, id)?.turns[0]?.text).toBe(text);
  };
  const firstTwo = [
    [0, 0, 1],
    [1000, 1000, 1],
  ];
  await expectShown("กขค", [...firstTwo, [2000, 2000, 1]]);
  const beforeQuiet = latestSeq(env.db);
  addQuietRange(env.db, {
    endedAt: new Date(T0 + 2500).toISOString(),
    id: randomUUID(),
    source: "com.apple.dictation",
    startedAt: new Date(T0 + 2000).toISOString(),
  });
  await expectShown("กข", firstTwo, beforeQuiet);
});
