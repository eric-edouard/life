import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { z } from "@hono/zod-openapi";
import { DAY, HOUR, MIN } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import { heartbeats } from "@voice/db/schema";

import { OWNER_TOKEN, testConfig, testDb } from "../../../test-support/testing";
import { createApp } from "../../app";
import { services } from "../../services";
import type { HeartbeatUpload } from "../../shared/index";
import { latestHeartbeats, pendantHolder, storeHeartbeat } from "./heartbeats";

const LiveReply = z.object({
  pendant: z
    .object({
      batteryPercent: z.number().nullable(),
      charging: z.string().nullable(),
      connection: z.string(),
      isAskingPhone: z.boolean().nullable(),
      knownAt: z.string(),
      linkedPlatform: z.string(),
      recording: z.string(),
      recordingKnownAt: z.string(),
    })
    .nullable(),
  phoneHeartbeats: z.array(z.record(z.string(), z.unknown())),
});

const CLIENT_ID_HEADER = "x-life-client-id";
const NOW = new Date();

type Upload = z.infer<typeof HeartbeatUpload>;

interface BeatInput {
  batteryPercent?: number;
  charging?: "charging" | "unverified";
  clientId?: string | null;
  connection?: Upload["connection"]["state"];
  device?: string;
  isLinked?: boolean;
  lastKnown?: "recording" | "not_recording" | "listening" | "unknown";
  lastKnownAt?: string;
  observedAt: string;
  os?: string;
  recording?: Upload["recording"]["state"];
}

function makeBeat(input: BeatInput): Upload {
  return {
    build: {
      appBuild: "100",
      appVersion: "1.0",
      device: input.device ?? "iPhone18,3",
      os: input.os ?? "iOS 27.0",
    },
    connection: {
      since: input.observedAt,
      state: input.connection ?? "ready",
    },
    id: randomUUID(),
    incidents: [],
    observedAt: input.observedAt,
    pendant: {
      ...(input.batteryPercent !== undefined
        ? { batteryPercent: input.batteryPercent }
        : {}),
      ...(input.charging !== undefined ? { charging: input.charging } : {}),
      ...(input.isLinked !== undefined ? { isLinked: input.isLinked } : {}),
    },
    phone: { lowPowerMode: false },
    reason: "periodic",
    recording: {
      ...(input.lastKnown !== undefined ? { lastKnown: input.lastKnown } : {}),
      ...(input.lastKnownAt !== undefined
        ? { lastKnownAt: input.lastKnownAt }
        : {}),
      state: input.recording ?? "recording",
    },
    sync: "caught_up",
    wakes: { bytes24h: 0, duplicates24h: 0, last24h: 0, pagesSaved24h: 0 },
  };
}

const iso = (ms: number) => new Date(ms).toISOString();

let env: ReturnType<typeof testDb>;

beforeEach(() => {
  env = testDb();
});

afterEach(() => {
  env.drop();
});

const allPaired = () => Promise.resolve("paired" as const);

test("linked phone silent for 3 days while the other reports still holds the pendant, and other callers keep one day", async () => {
  const threeDaysAgo = iso(NOW.getTime() - 3 * DAY);
  const oneHourAgo = iso(NOW.getTime() - HOUR);

  storeHeartbeat(
    env.db,
    makeBeat({
      device: "iPhone18,3",
      isLinked: true,
      observedAt: threeDaysAgo,
      recording: "recording",
    }),
    "phone-a"
  );
  storeHeartbeat(
    env.db,
    makeBeat({
      connection: "idle",
      device: "iPhone19,4",
      isLinked: false,
      observedAt: oneHourAgo,
      recording: "unknown",
    }),
    "phone-b"
  );

  const holder = await pendantHolder(env.db, allPaired, NOW);
  expect(holder?.clientId).toBe("phone-a");
  expect(holder?.sighting.observedAt).toBe(threeDaysAgo);

  // latestHeartbeats (used by conversation-state and latency) keeps its 1-day window.
  const recent = latestHeartbeats(env.db, NOW);
  expect(recent.map((b) => b.build.device)).toEqual(["iPhone19,4"]);
});

test("two phones of one model are told apart by client_id, and isAskingPhone answers yes/no", async () => {
  const t1 = iso(NOW.getTime() - 2 * HOUR);
  const t2 = iso(NOW.getTime() - HOUR);

  storeHeartbeat(
    env.db,
    makeBeat({
      device: "iPhone18,3",
      isLinked: true,
      observedAt: t1,
      recording: "recording",
    }),
    "phone-a"
  );
  storeHeartbeat(
    env.db,
    makeBeat({
      connection: "idle",
      device: "iPhone18,3",
      isLinked: false,
      observedAt: t2,
      recording: "unknown",
    }),
    "phone-b"
  );

  const app = createApp(
    services(testConfig("http://localhost:1"), env.db, {
      intelligence: null,
      isClientPaired: allPaired,
    })
  );
  const ask = async (clientId: string) => {
    const res = await app.request("/status/live", {
      headers: {
        authorization: `Bearer ${OWNER_TOKEN}`,
        [CLIENT_ID_HEADER]: clientId,
      },
    });
    expect(res.status).toBe(200);
    return LiveReply.parse(await res.json());
  };

  const fromA = await ask("phone-a");
  expect(fromA.pendant?.isAskingPhone).toBe(true);
  expect(fromA.pendant?.linkedPlatform).toBe("ios");
  // client_id never leaks into heartbeat bodies phones read.
  expect(JSON.stringify(fromA.phoneHeartbeats)).not.toContain("phone-a");

  const fromB = await ask("phone-b");
  expect(fromB.pendant?.isAskingPhone).toBe(false);
  expect(fromB.pendant?.linkedPlatform).toBe("ios");
});

test("the same phone paired again drops its revoked id and counts from its new id", async () => {
  const t1 = iso(NOW.getTime() - 2 * HOUR);
  const t2 = iso(NOW.getTime() - 5 * MIN);

  storeHeartbeat(
    env.db,
    makeBeat({ isLinked: true, observedAt: t1, recording: "recording" }),
    "old-id"
  );
  // Before the new id reports, old-id is revoked so holder is null.
  const isPaired = (id: string) =>
    Promise.resolve(
      id === "old-id" ? ("revoked" as const) : ("paired" as const)
    );
  expect(await pendantHolder(env.db, isPaired, NOW)).toBeNull();

  // Right after pairing, the linked phone sends an immediate report with its pendant connected.
  storeHeartbeat(
    env.db,
    makeBeat({ isLinked: true, observedAt: t2, recording: "recording" }),
    "new-id"
  );
  const holder = await pendantHolder(env.db, isPaired, NOW);
  expect(holder?.clientId).toBe("new-id");
  expect(holder?.latest.observedAt).toBe(t2);
});

test("a replaced phone removed, and one silent for 31 days, both stop holding the pendant", async () => {
  const thirtyOneDaysAgo = iso(NOW.getTime() - 31 * DAY);
  const twoDaysAgo = iso(NOW.getTime() - 2 * DAY);

  storeHeartbeat(
    env.db,
    makeBeat({
      isLinked: true,
      observedAt: thirtyOneDaysAgo,
      recording: "recording",
    }),
    "silent-phone"
  );
  storeHeartbeat(
    env.db,
    makeBeat({
      isLinked: true,
      observedAt: twoDaysAgo,
      recording: "recording",
    }),
    "removed-phone"
  );

  const isPaired = (id: string) =>
    Promise.resolve(
      id === "removed-phone" ? ("revoked" as const) : ("paired" as const)
    );
  expect(await pendantHolder(env.db, isPaired, NOW)).toBeNull();
});

test("forget on the new phone returns none and does not bring back the old phone", async () => {
  const t1 = iso(NOW.getTime() - 3 * HOUR);
  const t2 = iso(NOW.getTime() - 2 * HOUR);
  const t3 = iso(NOW.getTime() - HOUR);

  storeHeartbeat(
    env.db,
    makeBeat({ isLinked: true, observedAt: t1, recording: "recording" }),
    "old-phone"
  );
  storeHeartbeat(
    env.db,
    makeBeat({ isLinked: true, observedAt: t2, recording: "recording" }),
    "new-phone"
  );
  storeHeartbeat(
    env.db,
    makeBeat({
      connection: "idle",
      isLinked: false,
      observedAt: t3,
      recording: "unknown",
    }),
    "new-phone"
  );

  expect(await pendantHolder(env.db, allPaired, NOW)).toBeNull();
});

test("app restart away from the pendant keeps the last sighting and reports current connection", async () => {
  const t1 = iso(NOW.getTime() - 3 * HOUR);
  const t2 = iso(NOW.getTime() - 10 * MIN);

  storeHeartbeat(
    env.db,
    makeBeat({
      batteryPercent: 72,
      charging: "charging",
      connection: "ready",
      isLinked: true,
      observedAt: t1,
      recording: "recording",
    }),
    "phone-a"
  );
  storeHeartbeat(
    env.db,
    makeBeat({
      connection: "disconnected",
      isLinked: true,
      observedAt: t2,
      recording: "unknown",
    }),
    "phone-a"
  );

  const app = createApp(
    services(testConfig("http://localhost:1"), env.db, {
      intelligence: null,
      isClientPaired: allPaired,
    })
  );
  const res = await app.request("/status/live", {
    headers: {
      authorization: `Bearer ${OWNER_TOKEN}`,
      [CLIENT_ID_HEADER]: "phone-a",
    },
  });
  const body = LiveReply.parse(await res.json());
  expect(body.pendant).toEqual({
    batteryPercent: null,
    charging: null,
    connection: "disconnected",
    isAskingPhone: true,
    knownAt: t2,
    linkedPlatform: "ios",
    recording: "recording",
    recordingKnownAt: t1,
  });
});

test("older app without pendant.isLinked requires its newest report to be a sighting", async () => {
  const t1 = iso(NOW.getTime() - 2 * HOUR);
  const t2 = iso(NOW.getTime() - HOUR);

  storeHeartbeat(
    env.db,
    makeBeat({ observedAt: t1, recording: "recording" }),
    "old-app"
  );
  expect((await pendantHolder(env.db, allPaired, NOW))?.clientId).toBe(
    "old-app"
  );

  // Newer report without isLinked and without a sighting drops it (as today).
  storeHeartbeat(
    env.db,
    makeBeat({ connection: "idle", observedAt: t2, recording: "unknown" }),
    "old-app"
  );
  expect(await pendantHolder(env.db, allPaired, NOW)).toBeNull();
});

test("paired check unavailable treats the phone as paired so a short failure does not blank the pendant", async () => {
  storeHeartbeat(
    env.db,
    makeBeat({
      isLinked: true,
      observedAt: iso(NOW.getTime() - HOUR),
      recording: "recording",
    }),
    "phone-a"
  );

  const unavailable = () => Promise.resolve("unavailable" as const);
  expect((await pendantHolder(env.db, unavailable, NOW))?.clientId).toBe(
    "phone-a"
  );
  const throwing = () => Promise.reject(new Error("timeout"));
  expect((await pendantHolder(env.db, throwing, NOW))?.clientId).toBe(
    "phone-a"
  );
});

test("a forged client id is dropped on a read and on a write with non-proxy tokens", async () => {
  const readToken = "reader-secret-token";
  const lifeToken = "life-secret-token";
  const config = {
    ...testConfig("http://localhost:1"),
    LIFE_TOKEN_HASH: sha256Hex(lifeToken),
    READ_TOKEN_HASH: sha256Hex(readToken),
  };
  const app = createApp(
    services(config, env.db, {
      intelligence: null,
      isClientPaired: allPaired,
    })
  );

  // Proxy token sets client_id on write.
  const writeOk = await app.request("/health/heartbeat", {
    body: JSON.stringify(
      makeBeat({
        isLinked: true,
        observedAt: iso(NOW.getTime() - 10 * MIN),
        recording: "recording",
      })
    ),
    headers: {
      authorization: `Bearer ${OWNER_TOKEN}`,
      "content-type": "application/json",
      [CLIENT_ID_HEADER]: "phone-a",
    },
    method: "POST",
  });
  expect(writeOk.status).toBe(200);

  // Non-proxy tokens cannot write heartbeats (403).
  for (const tok of [readToken, lifeToken]) {
    const forgedWrite = await app.request("/health/heartbeat", {
      body: JSON.stringify(
        makeBeat({
          isLinked: true,
          observedAt: iso(NOW.getTime() - 5 * MIN),
          recording: "recording",
        })
      ),
      headers: {
        authorization: `Bearer ${tok}`,
        "content-type": "application/json",
        [CLIENT_ID_HEADER]: "forged-phone",
      },
      method: "POST",
    });
    expect(forgedWrite.status).toBe(403);
  }

  // Non-proxy tokens sending a forged x-life-client-id on read get isAskingPhone: null (unknown).
  for (const tok of [readToken, lifeToken]) {
    const forgedRead = await app.request("/status/live", {
      headers: {
        authorization: `Bearer ${tok}`,
        [CLIENT_ID_HEADER]: "phone-a",
      },
    });
    expect(forgedRead.status).toBe(200);
    const body = LiveReply.parse(await forgedRead.json());
    expect(body.pendant?.isAskingPhone).toBeNull();
  }
});

test("an Android phone walks away while recording: sighting supplies recording, newest report supplies connection", async () => {
  const t1 = iso(NOW.getTime() - 2 * HOUR);
  const t2 = iso(NOW.getTime() - 5 * MIN);

  storeHeartbeat(
    env.db,
    makeBeat({
      batteryPercent: 80,
      charging: "charging",
      connection: "ready",
      device: "Google Pixel 9",
      isLinked: true,
      observedAt: t1,
      os: "Android 15",
      recording: "recording",
    }),
    "android-1"
  );
  storeHeartbeat(
    env.db,
    makeBeat({
      connection: "disconnected",
      device: "Google Pixel 9",
      isLinked: true,
      observedAt: t2,
      os: "Android 15",
      recording: "unknown",
    }),
    "android-1"
  );

  const app = createApp(
    services(testConfig("http://localhost:1"), env.db, {
      intelligence: null,
      isClientPaired: allPaired,
    })
  );
  const res = await app.request("/status/live", {
    headers: {
      authorization: `Bearer ${OWNER_TOKEN}`,
      [CLIENT_ID_HEADER]: "iphone-1",
    },
  });
  const body = LiveReply.parse(await res.json());
  expect(body.pendant).toEqual({
    batteryPercent: null,
    charging: null,
    connection: "disconnected",
    isAskingPhone: false,
    knownAt: t2,
    linkedPlatform: "android",
    recording: "recording",
    recordingKnownAt: t1,
  });
});

test("an old phone repeating an old lastKnown after the new phone's sighting does not take the pendant back", async () => {
  const t1 = iso(NOW.getTime() - 2 * DAY);
  const t2 = iso(NOW.getTime() - DAY);
  const t3 = iso(NOW.getTime() - HOUR);

  storeHeartbeat(
    env.db,
    makeBeat({ isLinked: true, observedAt: t2, recording: "recording" }),
    "new-phone"
  );
  // Old phone reports later (t3 > t2) repeating its older lastKnownAt (t1 < t2).
  storeHeartbeat(
    env.db,
    makeBeat({
      connection: "disconnected",
      isLinked: true,
      lastKnown: "recording",
      lastKnownAt: t1,
      observedAt: t3,
      recording: "unknown",
    }),
    "old-phone"
  );

  const holder = await pendantHolder(env.db, allPaired, NOW);
  expect(holder?.clientId).toBe("new-phone");
  expect(holder?.sighting.observedAt).toBe(t2);
});

test("upgrade day: the phone without the pendant reports first, and the only phone asks before its first report with an id", async () => {
  const twoHoursAgo = iso(NOW.getTime() - 2 * HOUR);
  const oneMinAgo = iso(NOW.getTime() - MIN);

  // Pre-column report (clientId: null) from the linked phone.
  storeHeartbeat(
    env.db,
    makeBeat({
      device: "iPhone18,3",
      observedAt: twoHoursAgo,
      recording: "recording",
    }),
    null
  );

  const app = createApp(
    services(testConfig("http://localhost:1"), env.db, {
      intelligence: null,
      isClientPaired: allPaired,
    })
  );

  // Case B: the only phone asks before its first report with an id -> isAskingPhone is null (unknown), not false.
  const onlyAsk = await app.request("/status/live", {
    headers: {
      authorization: `Bearer ${OWNER_TOKEN}`,
      [CLIENT_ID_HEADER]: "phone-a",
    },
  });
  const onlyBody = LiveReply.parse(await onlyAsk.json());
  expect(onlyBody.pendant?.isAskingPhone).toBeNull();
  expect(onlyBody.pendant?.linkedPlatform).toBe("ios");

  // Case A: another phone (without the pendant) reports first with an id -> linked phone's pre-column report still holds.
  storeHeartbeat(
    env.db,
    makeBeat({
      connection: "idle",
      device: "iPhone19,4",
      isLinked: false,
      observedAt: oneMinAgo,
      recording: "unknown",
    }),
    "phone-b"
  );
  const afterOther = await pendantHolder(env.db, allPaired, NOW);
  expect(afterOther).not.toBeNull();
  expect(afterOther?.clientId).toBeNull();
  expect(afterOther?.latest.build.device).toBe("iPhone18,3");
});

test("benchmark: pendantHolder on a made-up 90-day archive of real size (9,000 rows)", async () => {
  const totalRows = 9000;
  const stepMs = (90 * DAY) / totalRows;
  const startMs = NOW.getTime() - 90 * DAY;
  const rows: (typeof heartbeats.$inferInsert)[] = [];
  for (let i = 0; i < totalRows; i++) {
    const at = new Date(startMs + i * stepMs);
    const phone = i % 3;
    const clientId =
      phone === 0 ? "phone-a" : phone === 1 ? "phone-b" : "phone-c";
    const isLinked = phone === 0;
    const body = makeBeat({
      connection: phone === 0 ? "ready" : "idle",
      device: phone === 2 ? "Google Pixel 9" : "iPhone18,3",
      isLinked,
      observedAt: at.toISOString(),
      os: phone === 2 ? "Android 15" : "iOS 27.0",
      recording: phone === 0 ? "recording" : "unknown",
    });
    rows.push({
      body,
      clientId,
      id: body.id,
      observedAt: at,
      reason: "periodic",
      receivedAt: at,
    });
  }
  // Batch insert in one transaction for fast test setup.
  env.db.transaction((tx) => {
    for (let i = 0; i < rows.length; i += 500) {
      tx.insert(heartbeats)
        .values(rows.slice(i, i + 500))
        .run();
    }
  });

  const t0 = performance.now();
  const holder = await pendantHolder(env.db, allPaired, NOW);
  const elapsedMs = performance.now() - t0;
  expect(holder?.clientId).toBe("phone-a");
  expect(elapsedMs).toBeLessThan(1000);
});
