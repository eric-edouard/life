import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";

import { clock, MIN, SECOND } from "@life/server/src/core/clock";
import * as reporting from "@life/server/src/core/developer-reporting";
import { diagnostics, heartbeats } from "@voice/db/schema";
import { z } from "zod";

import { OWNER_TOKEN, testConfig, testDb } from "../../../test-support/testing";
import { createApp } from "../../app";
import { services } from "../../services";
import {
  appBinaryUUIDs,
  Diagnostic,
  DiagnosticUpload,
  problemLines,
  signatureOf,
  topFrames,
} from "./diagnostics";
import { reportError, serverErrorMessage } from "./error-reporting";
import {
  latestHeartbeatPerPhone,
  latestHeartbeats,
  ownerZoneAt,
  pendantHeartbeat,
  pendantRecords,
} from "./heartbeats";
import {
  DEFAULT_TIME_ZONE,
  ownerTimeZone,
  setOwnerTimeZone,
} from "./owner-clock";

const config = testConfig("http://localhost:1");
let env: Awaited<ReturnType<typeof testDb>>;
let app: ReturnType<typeof createApp>;

beforeAll(() => {
  env = testDb();
  app = createApp(services(config, env.db, { intelligence: null }));
});
afterAll(() => env.drop());
beforeEach(() => {
  env.reset();
});

const auth = { Authorization: `Bearer ${OWNER_TOKEN}` };
const post = (path: string, body: unknown) =>
  app.request(path, {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { ...auth, "Content-Type": "application/json" },
    method: "POST",
  });
const get = (path: string) => app.request(path, { headers: auth });
const errorOf = async (res: Response) =>
  z.object({ error: z.string() }).parse(await res.json()).error;
const listJson = async (path: string) =>
  z.array(Diagnostic).parse(await (await get(path)).json());

const build = {
  appBuild: "7",
  appVersion: "1.0",
  device: "iPhone17,1",
  os: "iOS 27.0 (24A100)",
};
const frame = (depth: number, offset: number, binaryName = "Life") => ({
  address: 0x1_00_00_00_00 + offset,
  binaryName,
  binaryUUID: "8A0F7C3E-1B2D-3C4E-5F60-718293A4B5C6",
  depth,
  offsetIntoBinaryTextSegment: offset,
});
const crash = (id = randomUUID()) => ({
  begin: "2026-10-07T00:00:00.000Z",
  binaries: [{ name: "Life", uuid: "8A0F7C3E-1B2D-3C4E-5F60-718293A4B5C6" }],
  build,
  callStacks: [
    { frames: [frame(0, 0x99)], threadAttributed: false },
    {
      frames: [frame(0, 0x10), frame(1, 0x20), frame(2, 0x30), frame(3, 0x40)],
      threadAttributed: true,
    },
  ],
  crash: { exceptionType: 1, signal: 11 },
  end: "2026-10-08T00:00:00.000Z",
  id,
  kind: "crash",
});
const heartbeat = (
  id = randomUUID(),
  observedAt = "2026-10-08T05:00:00.000Z"
) => ({
  build,
  connection: { since: observedAt, state: "ready" },
  id,
  incidents: [],
  observedAt,
  pendant: { batteryPercent: 80 },
  phone: { lowPowerMode: false },
  reason: "periodic",
  recording: { state: "recording" },
  sync: "caught_up",
  wakes: { bytes24h: 0, duplicates24h: 0, last24h: 3, pagesSaved24h: 12 },
});

test("health reporting needs the owner; /health alone stays public", async () => {
  expect((await app.request("/health")).status).toBe(200);
  const statuses = await Promise.all(
    [
      ["POST", "/health/heartbeat"],
      ["POST", "/diagnostics"],
      ["GET", "/diagnostics"],
    ].map(
      async ([method, path]) =>
        (await app.request(path ?? "", { method: method ?? "GET" })).status
    )
  );
  expect(statuses).toEqual([401, 401, 401]);
});

test("a heartbeat is stored once and unknown fields are dropped", async () => {
  expect(latestHeartbeats(env.db)).toEqual([]);
  const id = randomUUID();
  const body = { ...heartbeat(id), transcript: "never stored" };
  expect(await (await post("/health/heartbeat", body)).json()).toEqual({
    stored: true,
  });
  expect(await (await post("/health/heartbeat", body)).json()).toEqual({
    stored: false,
  });
  await post(
    "/health/heartbeat",
    heartbeat(randomUUID(), "2026-10-08T01:00:00.000Z")
  );
  const [latest] = latestHeartbeats(env.db);
  expect(latest?.id).toBe(id);
  expect(latest?.wakes.last24h).toBe(3);
  expect(latest).not.toHaveProperty("transcript");
  expect(latest?.receivedAt).toBeString();
});

test("each iPhone keeps its own newest build, and since when it runs it", async () => {
  const beat = (device: string, appBuild: string, observedAt: string) =>
    post("/health/heartbeat", {
      ...heartbeat(randomUUID(), observedAt),
      build: { ...build, appBuild, device },
    });
  await beat("iPhone18,3", "20261001.0900", "2026-10-01T10:00:00.000Z");
  await beat("iPhone18,3", "20261006.0900", "2026-10-06T10:00:00.000Z");
  await beat("iPhone18,3", "20261006.0900", "2026-10-06T11:00:00.000Z");
  await beat("iPhone19,4", "20261008.0400", "2026-10-08T05:00:00.000Z");
  await beat("iPhone17,1", "20260801.0900", "2026-08-01T10:00:00.000Z");
  // The newest heartbeat is one phone's; the other's build stays known.
  expect(latestHeartbeats(env.db)[0]?.build.device).toBe("iPhone19,4");
  expect(
    latestHeartbeatPerPhone(env.db, new Date("2026-10-09T00:00:00.000Z"))
  ).toEqual([
    {
      build: "20261008.0400",
      model: "iPhone19,4",
      runningSince: "2026-10-08T05:00:00.000Z",
      seenAt: "2026-10-08T05:00:00.000Z",
    },
    {
      build: "20261006.0900",
      model: "iPhone18,3",
      runningSince: "2026-10-06T10:00:00.000Z",
      seenAt: "2026-10-06T11:00:00.000Z",
    },
  ]);
});

// Regression case: phone-heartbeats-hide-each-other.
test("phone-heartbeats-hide-each-other: each phone's newest heartbeat of the last day, and the one that knows the Pendant speaks for it", async () => {
  const beat = (device: string, observedAt: string, state: string) =>
    post("/health/heartbeat", {
      ...heartbeat(randomUUID(), observedAt),
      build: { ...build, device },
      recording: { state },
    });
  await beat("iPhone17,1", "2026-10-06T10:00:00.000Z", "paused");
  await beat("iPhone18,3", "2026-10-08T04:00:00.000Z", "paused");
  await beat("iPhone18,3", "2026-10-08T05:00:00.000Z", "recording");
  // A phone without the Pendant speaks last.
  await beat("Pixel 9", "2026-10-08T05:10:00.000Z", "unknown");
  const beats = latestHeartbeats(env.db, new Date("2026-10-08T06:00:00.000Z"));
  expect(beats.map((b) => b.observedAt)).toEqual([
    "2026-10-08T05:10:00.000Z",
    "2026-10-08T05:00:00.000Z",
  ]);
  expect(pendantHeartbeat(beats)?.build.device).toBe("iPhone18,3");
  expect(pendantRecords(beats)).toBe(true);
  // A failed command of a phone that never saw the Pendant record says nothing of it.
  await beat("Pixel 9", "2026-10-08T05:15:00.000Z", "failed");
  expect(
    pendantRecords(
      latestHeartbeats(env.db, new Date("2026-10-08T06:00:00.000Z"))
    )
  ).toBe(true);
  // It paused since, on the phone that has it now.
  await beat("Pixel 9", "2026-10-08T05:20:00.000Z", "paused");
  expect(
    pendantRecords(
      latestHeartbeats(env.db, new Date("2026-10-08T06:00:00.000Z"))
    )
  ).toBe(false);
  // Silent for more than a day, the last one there is stays known.
  const later = latestHeartbeats(env.db, new Date("2026-10-20T00:00:00.000Z"));
  expect(later.map((b) => b.build.device)).toEqual(["Pixel 9"]);
});

test("pendantHeartbeat returns null when no phone has ever seen a pendant", async () => {
  await post("/health/heartbeat", {
    ...heartbeat(randomUUID(), "2026-10-08T05:10:00.000Z"),
    build: { ...build, device: "iPhone18,3" },
    recording: { state: "unknown" },
  });
  await post("/health/heartbeat", {
    ...heartbeat(randomUUID(), "2026-10-08T05:15:00.000Z"),
    build: { ...build, device: "Pixel 9" },
    recording: { state: "failed" },
  });
  const beats = latestHeartbeats(env.db, new Date("2026-10-08T06:00:00.000Z"));
  expect(beats).toHaveLength(2);
  expect(pendantHeartbeat(beats)).toBeNull();
  expect(pendantRecords(beats)).toBe(false);
});

test("only a fresh, newly observed large speech queue reports a fixed diagnostic", async () => {
  const report = spyOn(reporting, "reportToDeveloper").mockImplementation(
    () => {}
  );
  const now = clock().getTime();
  const send = async (
    ms: number,
    unsentSeconds: number,
    failing = false,
    heavyWorkAllowed = true,
    id = randomUUID()
  ) => {
    const response = await post("/health/heartbeat", {
      ...heartbeat(id, new Date(now + ms).toISOString()),
      uploads: { failedJobs: 0, failing, heavyWorkAllowed, unsentSeconds },
    });
    expect(response.status).toBe(200);
  };
  try {
    await send(-6 * MIN, 400);
    await send(-12 * SECOND, 299);
    await send(-13 * SECOND, 500);
    const id = randomUUID();
    await send(-10 * SECOND, 300, false, true, id);
    await send(-9 * SECOND, 580);
    await send(-8 * SECOND, 0);
    await send(-7 * SECOND, 300, false, true, id);
    await send(-6 * SECOND, 350, false, false);
    await send(-5 * SECOND, 5);
    await send(-4 * SECOND, 900, true, false);
    await send(-3 * SECOND, 0);
    await send(MIN, 600);
    expect(report.mock.calls).toEqual([
      [Bun.env.LIFE_STATE_DIR, "speech_upload_waiting", now - 10 * SECOND],
      [Bun.env.LIFE_STATE_DIR, "speech_upload_deferred", now - 6 * SECOND],
      [Bun.env.LIFE_STATE_DIR, "speech_upload_failing", now - 4 * SECOND],
    ]);
  } finally {
    report.mockRestore();
  }
});

test("a heartbeat keeps the phone's upload side: why speech may be late", async () => {
  const uploads = {
    failedJobs: 2,
    failing: true,
    heardThrough: "2026-10-08T04:00:00.000Z",
    heavyWorkAllowed: false,
    lastErrorStatus: 413,
    storedThrough: "2026-10-08T04:50:00.000Z",
    unsentSeconds: 7200,
  };
  expect(
    (await post("/health/heartbeat", { ...heartbeat(), uploads })).status
  ).toBe(200);
  expect(latestHeartbeats(env.db)[0]?.uploads).toEqual(uploads);
  expect(
    (
      await post("/health/heartbeat", {
        ...heartbeat(),
        uploads: { ...uploads, unsentSeconds: -1 },
      })
    ).status
  ).toBe(400);
});

test("the owner's zone is the newest heartbeat's that names a valid one", async () => {
  const send = async (time: string, timeZone?: string) =>
    (
      await post("/health/heartbeat", {
        ...heartbeat(randomUUID(), `2026-10-08T${time}:00.000Z`),
        timeZone,
      })
    ).status;
  try {
    const bad = ["Mars/Olympus", "+07:00", "Europe/Berlin'"];
    expect(await Promise.all(bad.map((zone) => send("06:00", zone)))).toEqual([
      400, 400, 400,
    ]);
    expect(await send("05:00")).toBe(200);
    expect(ownerTimeZone()).toBe(DEFAULT_TIME_ZONE);
    expect(await send("06:00", "Europe/Berlin")).toBe(200);
    expect(ownerTimeZone()).toBe("Europe/Berlin");
    // An older heartbeat delivered late, and a newer one from a build that doesn't send it.
    expect(await send("04:00", "Asia/Tokyo")).toBe(200);
    expect(await send("07:00")).toBe(200);
    expect(ownerTimeZone()).toBe("Europe/Berlin");
    // Where he was at an instant: a block recorded then, routed later, uses that zone.
    const at = (time: string) =>
      ownerZoneAt(env.db, new Date(`2026-10-08T${time}:00.000Z`));
    expect(at("04:30")).toBe("Asia/Tokyo");
    expect(at("06:30")).toBe("Europe/Berlin");
    expect(at("03:00")).toBe("Asia/Tokyo");
  } finally {
    setOwnerTimeZone(null);
  }
});

test("invalid uploads are refused with the reason", async () => {
  const bad = await post("/health/heartbeat", {
    ...heartbeat(),
    reason: "bored",
  });
  expect(bad.status).toBe(400);
  expect(await errorOf(bad)).toBe("invalid_request");
  const frames = {
    ...crash(),
    callStacks: [
      { frames: [{ ...frame(0, 1), depth: -1 }], threadAttributed: true },
    ],
  };
  expect((await post("/diagnostics", frames)).status).toBe(400);
  expect((await post("/diagnostics", "{not json")).status).toBe(400);
});

test("bodies over the limit are refused before parsing", async () => {
  const huge = `{"pad":"${"x".repeat(1024 * 1024)}"}`;
  const res = await post("/diagnostics", huge);
  expect(res.status).toBe(413);
  expect(await errorOf(res)).toBe("payload_too_large");
  const big = `{"pad":"${"x".repeat(17 * 1024)}"}`;
  expect((await post("/health/heartbeat", big)).status).toBe(413);
});

test("diagnostics list since a time, newest first, with a signature", async () => {
  const id = randomUUID();
  expect(await (await post("/diagnostics", crash(id))).json()).toEqual({
    stored: true,
  });
  expect(await (await post("/diagnostics", crash(id))).json()).toEqual({
    stored: false,
  });
  const listed = await listJson("/diagnostics?since=2020-01-01T00:00:00Z");
  expect(listed).toHaveLength(1);
  expect(listed[0]?.id).toBe(id);
  expect(listed[0]?.signature).toBe(
    "crash | signal 11 | Life+0x10 | Life+0x20 | Life+0x30"
  );
  expect(listed[0]?.callStacks[1]?.frames).toHaveLength(4);
  const later = new Date(Date.now() + 60_000).toISOString();
  expect(await (await get(`/diagnostics?since=${later}`)).json()).toEqual([]);
  expect(await (await get("/diagnostics?kind=hang")).json()).toEqual([]);
  expect(await (await get(`/diagnostics?id=${id}`)).json()).toHaveLength(1);
  expect(await (await get(`/diagnostics?id=${randomUUID()}`)).json()).toEqual(
    []
  );
});

test("rows older than 90 days go when anything new arrives", async () => {
  const days = (n: number) => new Date(Date.now() - n * 24 * 3600 * 1000);
  const row = (receivedAt: Date) => ({
    appBuild: "1",
    appVersion: "1",
    body: {},
    id: randomUUID(),
    kind: "crash" as const,
    receivedAt,
    signature: "s",
  });
  env.db
    .insert(diagnostics)
    .values([row(days(91)), row(days(89))])
    .run();
  env.db
    .insert(heartbeats)
    .values({
      body: {},
      id: randomUUID(),
      observedAt: days(91),
      reason: "periodic",
      receivedAt: days(91),
    })
    .run();
  await post("/health/heartbeat", heartbeat());
  expect(env.db.select().from(diagnostics).all()).toHaveLength(1);
  expect(env.db.select().from(heartbeats).all()).toHaveLength(1);
});

test("the top frames follow the first path down the tree", () => {
  const stack = {
    frames: [frame(0, 1), frame(1, 2), frame(2, 3), frame(1, 4), frame(0, 5)],
    threadAttributed: true,
  };
  expect(topFrames(stack, 5).map((f) => f.offsetIntoBinaryTextSegment)).toEqual(
    [1, 2, 3]
  );
  expect(
    signatureOf({
      ...crash(),
      callStacks: [stack],
      crash: {
        objcException: {
          className: "NSException",
          formatString: "%@",
          name: "NSRangeException",
          type: "NSException",
        },
      },
      kind: "crash",
      truncated: false,
    })
  ).toBe("crash | NSRangeException | Life+0x1 | Life+0x2 | Life+0x3");
});

const appError = (id: string, count: number) => ({
  begin: "2026-10-08T05:00:00.000Z",
  binaries: [{ name: "Life", uuid: "8A0F7C3E-1B2D-3C4E-5F60-718293A4B5C6" }],
  build,
  callStacks: [
    { frames: [frame(0, 0x10), frame(1, 0x20)], threadAttributed: true },
  ],
  end: "2026-10-08T05:20:00.000Z",
  error: {
    code: 1,
    count,
    domain: "Processing.TranscriptionClient.ClientError",
    file: "Life/Library/LibraryListStore.swift",
    httpStatus: 503,
    line: 127,
    message: 'server(status: 503, code: "search_unavailable")',
    serverCode: "search_unavailable",
    type: "Processing.TranscriptionClient.ClientError",
  },
  id,
  kind: "app_error",
});

test("an app error's repeats replace it with a higher count", async () => {
  const id = randomUUID();
  expect((await post("/diagnostics", appError(id, 1))).status).toBe(200);
  expect((await post("/diagnostics", appError(id, 4))).status).toBe(200);
  const listed = await listJson("/diagnostics?kind=app_error");
  expect(listed).toHaveLength(1);
  expect(listed[0]?.error?.count).toBe(4);
  expect(listed[0]?.signature).toBe(
    "app_error | Life/Library/LibraryListStore.swift:127 | " +
      "Processing.TranscriptionClient.ClientError | code 1 | 503 | search_unavailable"
  );
});

test("problem lines name the cause and an error's detail; app binaries are Life's", () => {
  const c = DiagnosticUpload.parse(crash());
  expect(problemLines(c)).toEqual(["signal 11; exception type 1"]);
  expect(appBinaryUUIDs(c)).toEqual(["8A0F7C3E-1B2D-3C4E-5F60-718293A4B5C6"]);
  const e = DiagnosticUpload.parse(appError(randomUUID(), 3));
  expect(problemLines(e)).toEqual([
    "Life/Library/LibraryListStore.swift:127  Processing.TranscriptionClient.ClientError  3x since 2026-10-08T05:00:00.000Z",
    "Processing.TranscriptionClient.ClientError 1, HTTP 503, search_unavailable",
    'server(status: 503, code: "search_unavailable")',
  ]);
});

test("a failed query's 500 keeps SQLite's reason and drops its parameters", () => {
  const e = new Error(
    "Failed query: select 1 where id in (?)\nparams: what was said",
    {
      cause: new Error("no such column: b"),
    }
  );
  expect(serverErrorMessage(e)).toBe(
    "no such column: b: Failed query: select 1 where id in (?)"
  );
  expect(serverErrorMessage(new Error("boom"))).toBe("boom");
});

test("a route that throws is answered 500 and kept as a server error", async () => {
  const failed = spyOn(env.db, "select").mockImplementationOnce(() => {
    throw new Error("relation missing\nparams: secret transcript text");
  });
  const res = await app.request("/diagnostics", { headers: auth });
  failed.mockRestore();
  expect(res.status).toBe(500);
  expect(await errorOf(res)).toBe("internal_error");
  const [stored] = await listJson("/diagnostics?kind=server_error");
  expect(stored?.error).toMatchObject({
    httpStatus: 500,
    message: "relation missing",
    method: "GET",
    route: "/diagnostics",
    type: "Error",
  });
  expect(stored?.error?.stack).toContain("at ");
  expect(JSON.stringify(stored)).not.toContain("secret");
  expect(JSON.stringify(stored)).not.toContain("never");
  expect(stored?.signature).toBe(
    "server_error | GET /diagnostics | Error | 500"
  );
});

test("a background step that keeps failing is one server error a day's triage reads, with its count, never a row per try", () => {
  const stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
  try {
    for (const _ of [1, 2, 3]) {
      reportError(
        env.db,
        "reconcile loop",
        new Error("audio store unreachable")
      );
    }
  } finally {
    stderr.mockRestore();
  }
  const rows = env.db.select().from(diagnostics).all();
  expect(rows).toHaveLength(1);
  const body = DiagnosticUpload.parse(rows[0]?.body);
  expect(body.kind).toBe("server_error");
  expect(body.error?.route).toBe("reconcile loop");
  expect(body.error?.count).toBe(3);
});

describe("developer reporting", (): void => {
  it("only the first diagnostic reports its original occurrence time, never metrics", async (): Promise<void> => {
    const upload = crash();
    const send = spyOn(
      await import("@life/server/src/core/developer-reporting"),
      "reportToDeveloper"
    );
    try {
      expect((await post("/diagnostics", upload)).ok).toBe(true);
      expect((await post("/diagnostics", upload)).ok).toBe(true);
      expect(
        (
          await post("/diagnostics", {
            ...crash(),
            kind: "metrics",
            metrics: { seconds: 10 },
          })
        ).ok
      ).toBe(true);
      expect(send.mock.calls).toStrictEqual([
        [
          Bun.env.LIFE_STATE_DIR,
          "crash",
          Date.parse(upload.begin),
          { phoneBuild: upload.build.appBuild, platform: "ios" },
        ],
      ]);
      send.mockClear();
      const serverErr = {
        ...crash(),
        id: crypto.randomUUID(),
        kind: "server_error" as const,
        build: {
          appBuild: "server",
          appVersion: "1.0",
          device: "mac",
          os: "macOS 15",
        },
        error: {
          httpStatus: 503,
          message: "secret internal error",
          route: "/private",
          type: "Error",
        },
      };
      expect((await post("/diagnostics", serverErr)).ok).toBe(true);
      const androidErr = {
        ...crash(),
        id: crypto.randomUUID(),
        kind: "app_error" as const,
        build: {
          appBuild: "10000001",
          appVersion: "1.0",
          device: "Pixel 9",
          os: "Android 15",
        },
        error: {
          httpStatus: 502,
          message: "secret android error",
          type: "IOException",
        },
      };
      expect((await post("/diagnostics", androidErr)).ok).toBe(true);
      expect(send.mock.calls).toStrictEqual([
        [
          Bun.env.LIFE_STATE_DIR,
          "server_error",
          Date.parse(serverErr.begin),
          {
            httpStatus: 503,
            platform: process.platform === "win32" ? "windows" : "macos",
            voiceStage: "http_route",
          },
        ],
        [
          Bun.env.LIFE_STATE_DIR,
          "app_error",
          Date.parse(androidErr.begin),
          {
            httpStatus: 502,
            phoneBuild: "10000001",
            platform: "android",
          },
        ],
      ]);
      send.mockClear();
      // Repeating within the same bucket does not re-emit; crossing into 2-5 emits once.
      const bgErr = {
        ...serverErr,
        id: crypto.randomUUID(),
        error: {
          count: 1,
          httpStatus: 500,
          message: "secret identity error",
          method: "background",
          route: "voice-identity embed",
          type: "Error",
        },
      };
      expect((await post("/diagnostics", bgErr)).ok).toBe(true);
      expect(
        (
          await post("/diagnostics", {
            ...bgErr,
            error: { ...bgErr.error, count: 2 },
          })
        ).ok
      ).toBe(true);
      expect(
        (
          await post("/diagnostics", {
            ...bgErr,
            error: { ...bgErr.error, count: 3 },
          })
        ).ok
      ).toBe(true);
      expect(send.mock.calls).toStrictEqual([
        [
          Bun.env.LIFE_STATE_DIR,
          "server_error",
          Date.parse(bgErr.begin),
          {
            httpStatus: 500,
            platform: process.platform === "win32" ? "windows" : "macos",
            voiceStage: "identity",
          },
        ],
        [
          Bun.env.LIFE_STATE_DIR,
          "server_error",
          Date.parse(bgErr.begin),
          {
            httpStatus: 500,
            platform: process.platform === "win32" ? "windows" : "macos",
            repeatBucket: "2-5",
            voiceStage: "identity",
          },
        ],
      ]);
    } finally {
      send.mockRestore();
    }
  });
});
