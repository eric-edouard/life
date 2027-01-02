import { describe, expect, test } from "bun:test";

import { sha256Hex } from "@life/server/src/core/hash";
import { transcriptionJobs } from "@voice/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";

import {
  fakeMai,
  OWNER_TOKEN,
  testConfig,
  testDb,
} from "../../test-support/testing";
import { createApp } from "../app";
import { services } from "../services";
import { memoryAudioStore } from "../store/audio/audio-store";
import { setSwitches } from "../store/housekeeping/switches";
import { jobWorker } from "../transcribe/jobs";
import { oggOpusSeconds } from "./audio";
import { blockFrom } from "./cutter";

const T0 = Date.parse("2026-12-16T10:00:00.000Z");
const SOURCE = "pendant-1";
const HTTP_OK = 200;
const FIRST_PAGE = 10;
const LAST_PAGE = 12;
const MS_200 = 200;
const MS_1000 = 1000;
const MS_2000 = 2000;
const MS_5000 = 5000;
const MS_6000 = 6000;
const MS_9500 = 9500;
const MS_10_000 = 10_000;
const MS_10_200 = 10_200;
const MS_10_500 = 10_500;
const MS_11_000 = 11_000;
const MS_40_000 = 40_000;
const CHANGES_PATH = ["/changes", "since=0&wait=0"].join("?");
const SCOPE_ENV: Record<string, string> = Object.fromEntries([
  ["LIFE_CLOUD_SPEECH_SCOPE", "mai"],
]);
const AUTH_HEADERS: Record<string, string> = {
  authorization: `Bearer ${OWNER_TOKEN}`,
};
const JSON_HEADERS: Record<string, string> = {
  ...AUTH_HEADERS,
  "content-type": "application/json",
};
const NONE = null;

const dir: URL = new URL("../../../../fixtures/fragments/", import.meta.url);
const fixture = z
  .object({
    fragments: z.array(
      z.object({
        file: z.string(),
        segments: z.array(z.tuple([z.number(), z.number()])),
      })
    ),
    separatorMs: z.number(),
  })
  .parse(await Bun.file(new URL("fragments.json", dir)).json());
const pieceAudio: Uint8Array<ArrayBuffer> = await Bun.file(
  new URL(fixture.fragments[0]?.file ?? "", dir)
).bytes();
const pieceSegments: [number, number][] = fixture.fragments[0]?.segments ?? [];
const pieceEnd: number = pieceSegments.at(-1)?.[1] ?? T0 + MS_5000;

const uploadFixtureFragment = (
  app: ReturnType<typeof createApp>
): Promise<Response> | Response => {
  const form = new FormData();
  form.append("audio", new File([pieceAudio], "f.ogg"));
  form.append(
    "metadata",
    JSON.stringify({
      audioSha256: sha256Hex(pieceAudio),
      durationSeconds: oggOpusSeconds(pieceAudio),
      map: { segments: pieceSegments, separatorMs: fixture.separatorMs },
      pages: [[FIRST_PAGE, LAST_PAGE]],
    })
  );
  return app.request(`/sources/${SOURCE}/speech/${FIRST_PAGE}`, {
    body: form,
    headers: AUTH_HEADERS,
    method: "PUT",
  });
};

const FeedSnapshotSchema = z.object({
  jobs: z.array(z.object({ endedOnSilence: z.boolean(), id: z.string() })),
  presses: z.array(
    z.object({
      id: z.string(),
      pressedAt: z.string(),
      readyAt: z.string().nullable(),
      sourceId: z.string(),
    })
  ),
});

const readFeed = async (app: ReturnType<typeof createApp>) =>
  FeedSnapshotSchema.parse(
    await (await app.request(CHANGES_PATH, { headers: AUTH_HEADERS })).json()
  );

const runPressLifecycle = async () => {
  const env = testDb();
  const audio = memoryAudioStore();
  const config = testConfig("http://localhost:1");
  // Transcription off: the worker closes blocks and sends nothing.
  setSwitches(env.db, { transcription: false });
  try {
    const worker = jobWorker(env.db, config, audio, () => pieceEnd + MS_1000);
    const app = createApp(services(config, env.db, { audio, worker }));
    const putStatus = (await uploadFixtureFragment(app)).status;
    await worker.work();
    const feedBefore = await readFeed(app);
    const pressInstant = new Date(pieceEnd - MS_200).toISOString();
    const body = JSON.stringify({ id: "press-1", pressedAt: pressInstant });
    const reqInit = { body, headers: JSON_HEADERS, method: "POST" };
    const r1 = await app.request(`/sources/${SOURCE}/presses`, reqInit);
    const r2 = await app.request(`/sources/${SOURCE}/presses`, reqInit);
    const r2Json = z
      .object({ readyAt: z.string().nullable() })
      .parse(await r2.json());
    await worker.work();
    const feedQueued = await readFeed(app);
    env.db
      .update(transcriptionJobs)
      .set({ completedAt: new Date(pieceEnd + MS_2000), state: "completed" })
      .where(eq(transcriptionJobs.id, feedQueued.jobs[0]?.id ?? ""))
      .run();
    await worker.work();
    return {
      feedAfter: await readFeed(app),
      feedBefore,
      feedQueued,
      pressInstant,
      putStatus,
      r1Status: r1.status,
      r2ReadyAt: r2Json.readyAt,
      r2Status: r2.status,
    };
  } finally {
    env.drop();
  }
};

describe("press-to-ask blockFrom acceleration", (): void => {
  test("blockFrom closes immediately on a pending press covering or immediately following a fragment without 30 s silence", (): void => {
    const spans = [{ end: T0 + MS_10_000, kept: MS_5000, start: T0 + MS_5000 }];
    expect(
      blockFrom(spans, 0, T0 + MS_10_000, T0 + MS_10_000, T0 + MS_11_000)
    ).toStrictEqual({ last: NONE, onSilence: false, wakeAt: T0 + MS_40_000 });
    expect(
      blockFrom(spans, 0, T0 + MS_10_000, T0 + MS_10_000, T0 + MS_11_000, [
        T0 + MS_9500,
      ])
    ).toStrictEqual({ last: 0, onSilence: false, wakeAt: NONE });
    expect(
      blockFrom(spans, 0, T0 + MS_10_500, T0 + MS_10_500, T0 + MS_11_000, [
        T0 + MS_10_500,
      ])
    ).toStrictEqual({ last: 0, onSilence: false, wakeAt: NONE });
    expect(
      blockFrom(spans, 0, T0 + MS_10_000, T0 + MS_10_200, T0 + MS_11_000, [
        T0 + MS_10_500,
      ])
    ).toStrictEqual({ last: NONE, onSilence: false, wakeAt: NONE });
  });
});

describe("press-to-ask HTTP lifecycle", (): void => {
  test("a press closes its block at once and is emitted on /changes once its words are in", async (): Promise<void> => {
    const res = await runPressLifecycle();
    expect(res.putStatus).toBe(HTTP_OK);
    expect(res.r1Status).toBe(HTTP_OK);
    expect(res.r2Status).toBe(HTTP_OK);
    expect(res.r2ReadyAt).toBeNull();
    expect(res.feedBefore.presses).toStrictEqual([]);
    expect(res.feedBefore.jobs).toStrictEqual([]);
    expect(res.feedQueued.jobs).toHaveLength(1);
    expect(res.feedQueued.jobs[0]?.endedOnSilence).toBe(false);
    expect(res.feedQueued.presses).toStrictEqual([]);
    expect(res.feedAfter.presses).toHaveLength(1);
    expect(res.feedAfter.presses[0]?.id).toBe("press-1");
    expect(res.feedAfter.presses[0]?.sourceId).toBe(SOURCE);
    expect(res.feedAfter.presses[0]?.pressedAt).toBe(res.pressInstant);
    expect(res.feedAfter.presses[0]?.readyAt).not.toBeNull();
  });
});

describe("press-to-ask quiet settlement", (): void => {
  test("press with no fresh speech settles once timeline heardThrough and sentThrough pass pressedAt", async (): Promise<void> => {
    const env = testDb();
    const fake = fakeMai();
    const audioStore = memoryAudioStore();
    setSwitches(env.db, { transcriber: "mai" });
    try {
      const s = services(
        testConfig(`http://localhost:${fake.server.port ?? 0}`, SCOPE_ENV),
        env.db,
        { audio: audioStore }
      );
      const app = createApp(s);
      const pressInstant = new Date(T0 + MS_5000).toISOString();
      const r = await app.request(`/sources/${SOURCE}/presses`, {
        body: JSON.stringify({ id: "press-quiet", pressedAt: pressInstant }),
        headers: JSON_HEADERS,
        method: "POST",
      });
      expect(r.status).toBe(HTTP_OK);
      expect((await readFeed(app)).presses).toStrictEqual([]);
      const putTl = await app.request(`/sources/${SOURCE}/timeline`, {
        body: JSON.stringify({
          heardThrough: new Date(T0 + MS_6000).toISOString(),
          sentThrough: new Date(T0 + MS_6000).toISOString(),
          spans: [],
        }),
        headers: JSON_HEADERS,
        method: "PUT",
      });
      expect(putTl.status).toBe(HTTP_OK);
      const after = await readFeed(app);
      expect(after.presses).toHaveLength(1);
      expect(after.presses[0]?.id).toBe("press-quiet");
      expect(after.presses[0]?.readyAt).not.toBeNull();
    } finally {
      env.drop();
      await fake.server.stop(true);
    }
  });
});
