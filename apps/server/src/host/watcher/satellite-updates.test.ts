import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";
import { z } from "zod";

import type { Admitted } from "../http/auth";
import { satelliteRoutes } from "../http/satellite-routes";
import {
  detectSatelliteMissingPermissions,
  flushScreenSpoolOnce,
  runSatelliteLoop,
  satelliteUpdateTo,
  sendSatelliteHeartbeat,
} from "./satellite-runner";
import {
  appendScreenSpool,
  purgeSatelliteAuthAndSpool,
  purgeScreenSpool,
  readHostVersion,
  readPendingScreenBatch,
  readScreenSpool,
  writeHelperUpdateState,
  writeHostVersion,
  writeSatelliteConfig,
  writeSatelliteToken,
} from "./satellite-store";

const ORIGIN = "https://host.example.com";
const NOW = new Date("2026-12-28T12:00:00.000Z");
const now = () => NOW;
const minutesAgo = (n: number) =>
  new Date(NOW.getTime() - n * 60_000).toISOString();

let root = "";
const versionBefore = process.env.LIFE_VERSION;

const pair = (clientId: string) =>
  writeSatelliteToken(
    {
      accessToken: "tok",
      clientId,
      expiresAt: NOW.getTime() + 3_600_000,
      refreshToken: "ref",
      status: "ok",
    },
    root
  );
const capture = (title: string) =>
  appendScreenSpool(
    {
      app: "com.example.notes",
      appName: "Notes",
      at: minutesAgo(1),
      lines: [title],
      title,
    },
    root
  );
const titles = () => readScreenSpool(root).map((i) => i.title);
const bodyOf = (init?: RequestInit): unknown =>
  JSON.parse(typeof init?.body === "string" ? init.body : "{}");
const Batch = z.object({ items: z.array(z.object({ title: z.string() })) });
const flush = (answer: (titles: string[]) => Response) =>
  flushScreenSpoolOnce({
    fetchFn: (_url, init) =>
      Promise.resolve(
        answer(Batch.parse(bodyOf(init)).items.map((i) => i.title))
      ),
    now,
    root,
  });

beforeEach(() => {
  process.env.LIFE_VERSION = "1.6.0";
  root = mkdtempSync(join(tmpdir(), "sat-updates-"));
  writeSatelliteConfig(
    { collectors: { photos: false, screenWords: true }, origin: ORIGIN },
    root
  );
  pair("c1");
});
afterEach(() => {
  rmSync(root, { force: true, recursive: true });
  if (versionBefore === undefined) {
    delete process.env.LIFE_VERSION;
  } else {
    process.env.LIFE_VERSION = versionBefore;
  }
  delete process.env.LIFE_PUBLIC_MAC_VERSION;
});

test("satellite-rejected-capture-kept: a refusal that may be a version difference never deletes a capture", async () => {
  const refusals = [
    () =>
      Response.json(
        { error: "invalid_payload", version: "1.5.0" },
        { status: 400 }
      ),
    () => Response.json({ error: "invalid_payload" }, { status: 400 }),
    () => new Response("<html>bad gateway</html>", { status: 400 }),
    () => new Response("too big", { status: 413 }),
  ];
  for (const refusal of refusals) {
    capture("refused");
    expect(await flush(refusal)).toBe("transient");
    expect(readPendingScreenBatch(root)).toBeUndefined();
    expect(titles()).toEqual(["refused"]);
    // What comes later passes, then the refused one is accepted once the host can read it.
    capture("later");
    const seen: string[] = [];
    const picky = (sent: string[]) => {
      if (sent.includes("refused")) {
        return refusal();
      }
      seen.push(...sent);
      return Response.json({ kept: sent.length });
    };
    // Split, refused one last, split again, then the later one alone.
    await flush(picky);
    await flush(picky);
    await flush(picky);
    await flush(picky);
    expect(seen).toEqual(["later"]);
    expect(titles()).toEqual(["refused"]);
    expect(await flush(() => Response.json({ kept: 1 }))).toBe("flushed");
    expect(titles()).toEqual([]);
  }
});

test("satellite-refusal-read-late: words purged while a refusal was read never come back", async () => {
  const collect = (screenWords: boolean) =>
    writeSatelliteConfig(
      { collectors: { photos: false, screenWords }, origin: ORIGIN },
      root
    );
  const changes: [
    () => void,
    Awaited<ReturnType<typeof flushScreenSpoolOnce>>,
  ][] = [
    [
      () => {
        collect(false);
        purgeScreenSpool(root);
      },
      "disabled",
    ],
    [
      () => {
        collect(false);
        purgeScreenSpool(root);
        collect(true);
      },
      "transient",
    ],
    [() => purgeSatelliteAuthAndSpool(root), "reauth_required"],
    [
      () => {
        purgeSatelliteAuthAndSpool(root);
        collect(true);
        pair("c2");
      },
      "reauth_required",
    ],
  ];
  for (const [change, outcome] of changes) {
    for (const version of ["1.5.0", "1.6.0"]) {
      collect(true);
      pair("c1");
      capture("private");
      const stalled = new ReadableStream(
        {
          pull(controller) {
            change();
            controller.enqueue(
              new TextEncoder().encode(
                JSON.stringify({ error: "invalid_payload", version })
              )
            );
            controller.close();
          },
        },
        { highWaterMark: 0 }
      );
      expect(await flush(() => new Response(stalled, { status: 400 }))).toBe(
        outcome
      );
      expect(titles()).toEqual([]);
      expect(readPendingScreenBatch(root)).toBeUndefined();
    }
  }
});

test("a capture the host proves bad is dropped", async () => {
  for (const body of [
    { error: "invalid_timestamp" },
    { error: "invalid_payload", version: "1.6.0" },
  ]) {
    capture("bad");
    expect(await flush(() => Response.json(body, { status: 400 }))).toBe(
      "flushed"
    );
    expect(titles()).toEqual([]);
  }
});

test("satellite-follows-host: only a fresh, newer version from this pairing's host is a target", () => {
  const said = {
    at: minutesAgo(5),
    clientId: "c1",
    updates: true,
    version: "1.10.0",
  };
  writeHostVersion(said, root);
  expect(satelliteUpdateTo({ now, root })).toBe("1.10.0");
  for (const refused of [
    { ...said, version: "1.6.0" },
    { ...said, version: "1.5.9" },
    { ...said, version: "1.7.0/../x" },
    { ...said, at: minutesAgo(15) },
    { ...said, at: minutesAgo(-1) },
    { ...said, updates: false },
    { ...said, clientId: "c0" },
  ]) {
    writeHostVersion(refused, root);
    expect(satelliteUpdateTo({ now, root })).toBeUndefined();
  }
  writeHostVersion(said, root);
  delete process.env.LIFE_VERSION;
  expect(satelliteUpdateTo({ now, root })).toBeUndefined();
});

const Beat = z.object({
  availableVersion: z.string().optional(),
  updateState: z.string().optional(),
});

test("the heartbeat learns the host's version and says how the update really goes", async () => {
  let last: (string | undefined)[] = [];
  const beat = async (
    version: string,
    updates = true,
    onAnswer?: () => void
  ) => {
    await sendSatelliteHeartbeat("awake", {
      fetchFn: (_url, init) => {
        const { availableVersion, updateState } = Beat.parse(bodyOf(init));
        last = [updateState, availableVersion];
        const body = new ReadableStream(
          {
            pull(controller) {
              onAnswer?.();
              controller.enqueue(
                new TextEncoder().encode(
                  JSON.stringify({ ok: true, updates, version })
                )
              );
              controller.close();
            },
          },
          { highWaterMark: 0 }
        );
        return Promise.resolve(new Response(body));
      },
      hostComputer: { shape: "laptop" },
      missingPermissions: [],
      name: "Laptop",
      now,
      root,
    });
  };
  const say = (state: "needsClick" | "updating", at: string) =>
    writeHelperUpdateState({ at, state, target: "1.7.0" }, root);

  await beat("1.7.0");
  expect(last).toEqual([undefined, undefined]);
  await beat("1.7.0");
  expect(last).toEqual(["available", "1.7.0"]);
  say("updating", minutesAgo(5));
  await beat("1.7.0");
  expect(last).toEqual(["updating", "1.7.0"]);
  say("updating", minutesAgo(31));
  await beat("1.7.0");
  expect(last).toEqual(["available", "1.7.0"]);
  say("needsClick", minutesAgo(600));
  await beat("1.8.0");
  expect(last).toEqual(["needsClick", "1.7.0"]);
  await beat("1.6.0");
  // A newer target starts afresh: what was said was about 1.7.0.
  expect(last).toEqual(["available", "1.8.0"]);
  await beat("1.5.0");
  expect(last).toEqual(["current", undefined]);
  await beat("1.7.0", false);
  expect(last).toEqual([undefined, undefined]);
  await beat("1.7.0");
  expect(last).toEqual([undefined, undefined]);

  // Paired again while the answer was being read: it says nothing about the new host.
  await beat("1.9.0", true, () => pair("c2"));
  expect(readHostVersion(root)?.version).toBe("1.7.0");
  expect(satelliteUpdateTo({ now, root })).toBeUndefined();
});

test("a host back after a restart is asked its version at once, not at the next heartbeat", async () => {
  // 10 times faster than real: even its time limit stays within one heartbeat period.
  const started = performance.now();
  const fast = () =>
    new Date(NOW.getTime() + (performance.now() - started) * 10);
  const seen: string[] = [];
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 28_000);
  let configs = 0;
  await runSatelliteLoop(stop.signal, {
    fetchFn: (input) => {
      const { url } = new Request(input);
      if (url.endsWith("/satellite/heartbeat")) {
        seen.push("heartbeat");
        if (seen.includes("down")) {
          stop.abort();
        }
        return Promise.resolve(
          Response.json({ ok: true, updates: true, version: "1.7.0" })
        );
      }
      configs += 1;
      const isDown = configs === 3;
      seen.push(isDown ? "down" : "config");
      return Promise.resolve(
        isDown
          ? new Response(null, { status: 503 })
          : Response.json({
              photos: { enabled: false },
              screen: { enabled: false, excludedApps: [] },
            })
      );
    },
    now: fast,
    root,
  });
  clearTimeout(timer);
  expect(seen.slice(0, 6)).toEqual([
    "config",
    "heartbeat",
    "config",
    "down",
    "config",
    "heartbeat",
  ]);
  expect(readHostVersion(root)?.version).toBe("1.7.0");
}, 40_000);

test("helper-follows-public-version: the host strips fields a newer helper adds, still refuses bad known ones, and names the public version", async () => {
  const app = new Hono<Admitted>()
    .use("*", async (c, next) => {
      c.set("auth", { clientId: "c1", scopes: [], token: "tok" });
      return await next();
    })
    .route(
      "/",
      satelliteRoutes({
        now,
        statusFile: join(root, "status.json"),
        updatesAllowed: () => false,
      })
    );
  const post = (path: string, body: unknown) =>
    app.request(`http://localhost/satellite/${path}`, {
      body: JSON.stringify(body),
      method: "POST",
    });
  const named = async () => {
    const beat = await post("heartbeat", {
      collectors: { photos: true, screenWords: true },
      missingPermissions: [],
      name: "Laptop",
      paused: false,
      state: "awake",
    });
    const said: unknown = await beat.json();
    return said;
  };
  process.env.LIFE_VERSION = "1.7.0";
  expect(await named()).toEqual({ ok: true, updates: false, version: "1.7.0" });
  // regression case: helper-follows-public-version
  // A promoted version the host alone takes, after a public 1.7.0 that still carried the Mac app 1.6.0.
  process.env.LIFE_VERSION = "1.7.1";
  process.env.LIFE_PUBLIC_MAC_VERSION = "1.6.0";
  expect(await named()).toEqual({ ok: true, updates: false, version: "1.6.0" });
  expect((await post("collect", { later: 1 })).status).toBe(200);
  expect((await post("collect", { paused: "yes" })).status).toBe(400);
});

// 29 Dec 2026: the probe left out `status`, the helper refused it, and words stopped for days with no reason shown.
test.skipIf(process.platform !== "darwin")(
  "a satellite says when Screen Recording is off",
  async () => {
    const helperBefore = process.env.LIFE_EVENTKIT;
    const helper = join(root, "life-eventkit");
    const answers = (screen: string) =>
      writeFileSync(
        helper,
        `#!/bin/sh
[ "$*" = "access status" ] || exit 1
echo '{"screen_recording":"${screen}"}'
`,
        { mode: 0o755 }
      );
    const missing = () =>
      detectSatelliteMissingPermissions({
        files: false,
        photos: false,
        screenWords: true,
      });
    process.env.LIFE_EVENTKIT = helper;
    try {
      answers("missing");
      expect(await missing()).toEqual(["screen_recording"]);
      answers("done");
      expect(await missing()).toEqual([]);
    } finally {
      if (helperBefore === undefined) {
        delete process.env.LIFE_EVENTKIT;
      } else {
        process.env.LIFE_EVENTKIT = helperBefore;
      }
    }
  }
);
