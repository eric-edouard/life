import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  quietRanges,
  speakerAssignments,
  transcriptionJobs,
} from "@lifelog/db/schema";
import { eq } from "drizzle-orm";
import { jobBench } from "./job-bench";
import { seedTranscript } from "./testing";
import { rebuildTurns } from "./turns";

const { appWith, auth, env, T0 } = jobBench();

test("capture timing keeps the original turn indices and maps only visible words across audio cuts", async () => {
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
  const path = `/transcription-jobs/${job}/transcript`;
  const timed = `${path}?captureTiming=true`;
  const plain = await app.request(path, { headers: auth });
  expect((await plain.json()).turns[0].captureTiming).toBeUndefined();
  expect((await app.request(timed)).status).toBe(401);
  const captured = await app.request(timed, { headers: auth });
  expect(captured.status).toBe(200);
  const body = await captured.json();
  expect(
    body.turns.map((t: { captureTiming: unknown }) => t.captureTiming)
  ).toEqual([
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
