import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import type { PageRanges } from "@voice/db/schema";
import { speechFragments, transcriptionJobs } from "@voice/db/schema";
import { z } from "zod";

import { OWNER_TOKEN, testConfig, testDb } from "../../test-support/testing";
import { createApp } from "../app";
import { services } from "../services";
import { memoryAudioStore } from "../store/audio/audio-store";

let env: ReturnType<typeof testDb>;
beforeAll(() => {
  env = testDb();
});
afterAll(() => env.drop());
const SOURCE = "pendant-1";
const auth = { Authorization: `Bearer ${OWNER_TOKEN}` };

test("voice-blocks-from-cursor: held jobs and fragments overlap from inclusively, with no ids", async () => {
  const app = createApp(
    services(testConfig("http://127.0.0.1:1"), env.db, {
      audio: memoryAudioStore(),
    })
  );
  env.db
    .insert(speechFragments)
    .values({
      audioSha256: "test",
      captureEnd: new Date(1000),
      captureStart: new Date(0),
      map: { segments: [[0, 1000]], separatorMs: 400 },
      pages: [[1, 10]],
      sourceId: SOURCE,
    })
    .run();
  env.db
    .insert(transcriptionJobs)
    .values(
      [
        {
          pages: [
            [20, 29],
            [40, 49],
          ] as PageRanges,
          sourceId: SOURCE,
        },
        { pages: [[100, 110]] as PageRanges, sourceId: "another-source" },
      ].map((row) => ({
        ...row,
        audioSha256: randomUUID(),
        billableSeconds: 1,
        preparedDurationSeconds: 1,
        settings: { keyterms: [], languageCode: null, numSpeakers: null },
        settingsHash: randomUUID(),
        state: "failed" as const,
      }))
    )
    .run();
  const read = async (query: string) => {
    const response = await app.request(`/sources/${SOURCE}/blocks${query}`, {
      headers: auth,
    });
    expect(response.status).toBe(200);
    return z.object({ blocks: z.unknown() }).parse(await response.json())
      .blocks;
  };
  expect(await read("?from=10")).toEqual([
    {
      pages: [
        [20, 29],
        [40, 49],
      ],
    },
    { pages: [[1, 10]] },
  ]);
  expect(await read("?from=11")).toEqual([
    {
      pages: [
        [20, 29],
        [40, 49],
      ],
    },
  ]);
  expect(await read("?from=49")).toEqual([
    {
      pages: [
        [20, 29],
        [40, 49],
      ],
    },
  ]);
  expect(await read("?from=50")).toEqual([]);
  expect(await read("")).toEqual(await read("?from=0"));
  await Promise.all(
    ["-1", "1.5", "no", "9007199254740992"].map(async (invalid) => {
      const response = await app.request(
        `/sources/${SOURCE}/blocks?from=${invalid}`,
        { headers: auth }
      );
      expect(response.status).toBe(400);
    })
  );
});
