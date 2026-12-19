import { describe, expect, test } from "bun:test";

import { sha256Hex } from "@life/server/src/core/hash";
import { transcriptionJobs } from "@voice/db/schema";
import { eq } from "drizzle-orm";

import { createApp } from "../app";
import { services } from "../services";
import { memoryAudioStore } from "../store/audio-store";
import { setSwitches } from "../store/switches";
import {
  fakeMai,
  maiTranscript,
  OWNER_TOKEN,
  testConfig,
  testDb,
} from "../test-support/testing";
import { priceAdmission } from "../transcribe/mai-pricing";
import { oggOpusSeconds } from "./audio";
import { blockFrom, cut } from "./cutter";

const T0 = Date.parse("2026-12-16T10:00:00.000Z");
const SOURCE = "pendant-1";
const HTTP_OK = 200;
const WS_IDLE_TIMEOUT = 70;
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
const NONE: null = null;

const dir: URL = new URL("../../../../fixtures/fragments/", import.meta.url);
const fixture: {
  fragments: { file: string; segments: [number, number][] }[];
  separatorMs: number;
} = await Bun.file(new URL("fragments.json", dir)).json();
const pieceAudio: Uint8Array<ArrayBuffer> = await Bun.file(
  new URL(fixture.fragments[0]?.file ?? "", dir)
).bytes();
const pieceSegments: [number, number][] = fixture.fragments[0]?.segments ?? [];
const pieceStart: number = pieceSegments[0]?.[0] ?? T0;
const pieceEnd: number = pieceSegments.at(-1)?.[1] ?? T0 + MS_5000;

const createPressHarness = (
  port: number,
  db: ReturnType<typeof testDb>["db"],
  audioStore: ReturnType<typeof memoryAudioStore>,
  getVouched: () => Date,
  onProof: () => void
): ReturnType<typeof createApp> => {
  const s = services(testConfig(`http://localhost:${port}`, SCOPE_ENV), db, {
    audio: audioStore,
    mac: {
      able: () => true,
      dictatingSince: () => NONE,
      live: () => NONE,
      llm: () => Promise.resolve({ inputTokens: 0, outputTokens: 0, text: "" }),
      llmState: () => ({ able: true, reason: NONE }),
      onAble: () => undefined,
      onState: () => undefined,
      requestProof: () => {
        onProof();
        return true;
      },
      resetUnable: () => undefined,
      stuckSince: () => NONE,
      upgrade: () => false,
      vouchedThrough: getVouched,
      websocket: {
        close: () => undefined,
        idleTimeout: WS_IDLE_TIMEOUT,
        message: () => undefined,
        open: () => undefined,
      },
    },
  });
  return createApp(s);
};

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

interface FeedSnapshot {
  jobs: { endedOnSilence: boolean; id: string }[];
  presses: {
    id: string;
    pressedAt: string;
    readyAt: string | null;
    sourceId: string;
  }[];
}

const readFeed = async (
  app: ReturnType<typeof createApp>
): Promise<FeedSnapshot> =>
  await (await app.request(CHANGES_PATH, { headers: AUTH_HEADERS })).json();

const settlePressJob = async (
  env: ReturnType<typeof testDb>,
  audioStore: ReturnType<typeof memoryAudioStore>,
  app: ReturnType<typeof createApp>,
  vouchedAt: Date,
  jobId: string
): Promise<FeedSnapshot> => {
  env.db
    .update(transcriptionJobs)
    .set({ completedAt: new Date(pieceEnd + MS_2000), state: "completed" })
    .where(eq(transcriptionJobs.id, jobId))
    .run();
  await cut(
    env.db,
    audioStore,
    () => vouchedAt,
    pieceEnd + MS_2000,
    priceAdmission
  );
  return await readFeed(app);
};

const runPressLifecycle = async () => {
  const env = testDb();
  const fake = fakeMai();
  const audioStore = memoryAudioStore();
  setSwitches(env.db, { transcriber: "mai" });
  fake.respond = (): Response => Response.json(maiTranscript);
  let vouchedAt = new Date(pieceStart - MS_1000);
  let proofRequests = 0;
  try {
    const app = createPressHarness(
      fake.server.port ?? 0,
      env.db,
      audioStore,
      () => vouchedAt,
      () => {
        proofRequests += 1;
      }
    );
    const putStatus = (await uploadFixtureFragment(app)).status;
    const pressInstant = new Date(pieceEnd - MS_200).toISOString();
    const body = JSON.stringify({ id: "press-1", pressedAt: pressInstant });
    const reqInit = { body, headers: JSON_HEADERS, method: "POST" };
    const r1 = await app.request(`/sources/${SOURCE}/presses`, reqInit);
    const proofAfterFirst = proofRequests;
    const r2 = await app.request(`/sources/${SOURCE}/presses`, reqInit);
    const r2Json: { readyAt: string | null } = await r2.json();
    const getVouched = (): Date => vouchedAt;
    await cut(
      env.db,
      audioStore,
      getVouched,
      pieceEnd + MS_1000,
      priceAdmission
    );
    const feedBefore = await readFeed(app);
    vouchedAt = new Date(pieceEnd + MS_1000);
    await cut(
      env.db,
      audioStore,
      getVouched,
      pieceEnd + MS_1000,
      priceAdmission
    );
    const feedQueued = await readFeed(app);
    const feedAfter = await settlePressJob(
      env,
      audioStore,
      app,
      vouchedAt,
      feedQueued.jobs[0]?.id ?? ""
    );
    return {
      feedAfter,
      feedBefore,
      feedQueued,
      pressInstant,
      proofRequests: proofAfterFirst,
      putStatus,
      r1Status: r1.status,
      r2ReadyAt: r2Json.readyAt,
      r2Status: r2.status,
    };
  } finally {
    env.drop();
    fake.server.stop(true);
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
  test("post presses requests ordered proof, respects Mac watermark, and emits on /changes once settled", async (): Promise<void> => {
    const res = await runPressLifecycle();
    expect(res.putStatus).toBe(HTTP_OK);
    expect(res.r1Status).toBe(HTTP_OK);
    expect(res.proofRequests).toBe(1);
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
      fake.server.stop(true);
    }
  });
});
