import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";
import { z } from "zod";

import type { Admitted } from "../http/auth";
import { satelliteRoutes } from "../http/satellite-routes";
import * as macAccess from "../platform/mac-access";
import { lookAfterLifeApp } from "./satellite-follow";
import {
  detectSatelliteMissingPermissions,
  flushScreenSpoolOnce,
  runSatelliteLoop,
  satelliteHostVersion,
  satelliteUpdateTo,
  sendSatelliteHeartbeat,
} from "./satellite-runner";
import {
  appendScreenSpool,
  purgeSatelliteAuthAndSpool,
  purgeScreenSpool,
  readHelperFollow,
  readHostVersion,
  readPendingScreenBatch,
  readScreenSpool,
  writeHelperFollow,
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

test("helper-menu-never-passes-host: his own check looks for the host's version, also when none is due", () => {
  const said = {
    at: minutesAgo(1),
    clientId: "c1",
    updates: true,
    version: "1.6.0",
  };
  for (const known of [
    said,
    { ...said, version: "1.5.9" },
    { ...said, at: minutesAgo(600), version: "1.7.0" },
    { ...said, updates: false, version: "1.7.0" },
  ]) {
    writeHostVersion(known, root);
    expect(satelliteUpdateTo({ now, root })).toBeUndefined();
    expect(satelliteHostVersion(root)).toBe(known.version);
  }
  writeHostVersion({ ...said, version: "1.7.0" }, root);
  writeSatelliteToken(
    {
      accessToken: "tok",
      clientId: "c1",
      expiresAt: 0,
      refreshToken: "ref",
      status: "reauth_required",
    },
    root
  );
  expect(satelliteUpdateTo({ now, root })).toBeUndefined();
  expect(satelliteHostVersion(root)).toBe("1.7.0");
  writeHostVersion({ ...said, clientId: "c0" }, root);
  expect(satelliteHostVersion(root)).toBeUndefined();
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
    writeHelperUpdateState(
      { at, clientId: "c1", state, target: "1.7.0" },
      root
    );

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

const MINUTES = 60_000;

/** A Mac whose clock, Life and reports the test moves; one look a minute, as the collector does. */
const helperMac = () => {
  let at = NOW.getTime();
  const atNow = () => new Date(at);
  const mac = {
    isRunning: true,
    opened: 0,
    asleep: (minutes: number) => {
      at += minutes * MINUTES;
    },
    awake: async (
      minutes: number,
      target = "1.7.0",
      eachMinute?: () => void
    ) => {
      for (let m = 0; m < minutes; m += 1) {
        at += MINUTES;
        eachMinute?.();
        await lookAfterLifeApp({
          app: {
            isRunning: () => Promise.resolve(mac.isRunning),
            open: () => {
              mac.opened += 1;
              return Promise.resolve();
            },
          },
          now: atNow,
          readTarget: () => target,
          root,
        });
      }
    },
    isStuck: () => readHelperFollow(root)?.isStuck,
    say: (
      state: "available" | "updating" = "available",
      clientId = "c1",
      target = "1.7.0"
    ) =>
      writeHelperUpdateState(
        { at: new Date(at).toISOString(), clientId, state, target },
        root
      ),
  };
  return mac;
};

test("helper-app-looked-after: a Life that is gone is opened for a due update, three times, then asks for a click", async () => {
  const mac = helperMac();
  mac.isRunning = false;
  await mac.awake(30);
  expect(mac.opened).toBe(0);
  await mac.awake(1);
  expect(mac.opened).toBe(1);
  // A collector restart keeps the count: all of it is on disk.
  await mac.awake(29);
  expect(mac.opened).toBe(1);
  await mac.awake(31);
  expect(mac.opened).toBe(3);
  expect(mac.isStuck()).toBe(false);
  await mac.awake(30);
  expect(mac.opened).toBe(3);
  expect(mac.isStuck()).toBe(true);
  // A word from Life clears it; a newer version starts over.
  mac.say();
  await mac.awake(1);
  expect(mac.isStuck()).toBe(false);
  await mac.awake(31, "1.8.0");
  expect(mac.opened).toBe(4);
});

test("helper-app-never-quit: a silent Life that runs is left alone and asks for a click", async () => {
  const mac = helperMac();
  await mac.awake(30);
  expect(mac.isStuck()).toBe(false);
  await mac.awake(1);
  expect(mac.isStuck()).toBe(true);
  expect(mac.opened).toBe(0);

  // The phone hears it, over an older word from Life.
  writeHostVersion(
    { at: minutesAgo(1), clientId: "c1", updates: true, version: "1.7.0" },
    root
  );
  writeHelperUpdateState(
    { at: minutesAgo(50), clientId: "c1", state: "available", target: "1.7.0" },
    root
  );
  let sent: unknown;
  await sendSatelliteHeartbeat("awake", {
    fetchFn: (_url, init) => {
      sent = bodyOf(init);
      return Promise.resolve(Response.json({ ok: true }));
    },
    hostComputer: { shape: "laptop" },
    missingPermissions: [],
    name: "Laptop",
    now,
    root,
  });
  expect(Beat.parse(sent).updateState).toBe("needsClick");
});

test("helper-app-at-work: retries, a long download and a night asleep are never taken for silence", async () => {
  const mac = helperMac();
  let minute = 0;
  await mac.awake(120, "1.7.0", () => {
    minute += 1;
    if (minute % 15 === 0) {
      mac.say();
    }
  });
  minute = 0;
  await mac.awake(45, "1.7.0", () => {
    minute += 1;
    if (minute % 5 === 0) {
      mac.say("updating");
    }
  });
  mac.asleep(600);
  await mac.awake(29);
  expect([mac.opened, mac.isStuck()]).toEqual([0, false]);
  // The download stalled for good, or the installation was cut off.
  await mac.awake(2);
  expect(mac.isStuck()).toBe(true);
});

test("helper-app-old-pairing: what Life said to an earlier host hides nothing", async () => {
  const mac = helperMac();
  mac.isRunning = false;
  await mac.awake(31);
  expect(mac.opened).toBe(1);
  pair("c2");
  await mac.awake(30, "1.7.0", () => mac.say("available", "c1"));
  expect(mac.opened).toBe(1);
  await mac.awake(1, "1.7.0", () => mac.say("available", "c1"));
  expect(mac.opened).toBe(2);
  expect(readHelperFollow(root)?.opens).toBe(1);
});

const PAUSED = Symbol("paused");

test("helper-app-changed-meanwhile: a pause, a report or a new host during the look for Life opens nothing", async () => {
  const look = async (
    meanwhile: () => void,
    after: string | typeof PAUSED = "1.7.0"
  ) => {
    pair("c1");
    rmSync(join(root, "update-state.json"), { force: true });
    writeHelperFollow(
      {
        clientId: "c1",
        isStuck: false,
        lookedAt: minutesAgo(1),
        opens: 0,
        since: minutesAgo(31),
        target: "1.7.0",
      },
      root
    );
    let target: string | undefined = "1.7.0";
    let opened = 0;
    let waited = 0;
    await lookAfterLifeApp({
      app: {
        isRunning: () => {
          waited = 20;
          meanwhile();
          target = after === PAUSED ? undefined : after;
          return Promise.resolve(false);
        },
        open: () => {
          opened += 1;
          return Promise.resolve();
        },
      },
      now: () => new Date(NOW.getTime() + waited),
      readTarget: () => target,
      root,
    });
    return opened;
  };
  const nothing = () => {};
  const spoke = () =>
    writeHelperUpdateState(
      {
        at: new Date(NOW.getTime() + 10).toISOString(),
        clientId: "c1",
        state: "updating",
        target: "1.7.0",
      },
      root
    );
  expect(await look(nothing)).toBe(1);
  expect(await look(spoke)).toBe(0);
  expect(await look(() => pair("c2"))).toBe(0);
  expect(await look(() => purgeSatelliteAuthAndSpool(root))).toBe(0);
  expect(await look(nothing, "1.8.0")).toBe(0);
  expect(await look(nothing, PAUSED)).toBe(0);
});

test("helper-app-unknown: when it can't tell whether Life runs, it opens nothing and asks for a click", async () => {
  let opened = 0;
  const app = {
    isRunning: () => Promise.reject(new Error("pgrep ended with 3")),
    open: () => {
      opened += 1;
      return Promise.resolve();
    },
  };
  const readTarget = () => "1.7.0";
  for (let minute = 0; minute <= 31; minute += 1) {
    const now = new Date(NOW.getTime() + minute * MINUTES);
    await lookAfterLifeApp({ app, now: () => now, readTarget, root });
  }
  expect(opened).toBe(0);
  expect(readHelperFollow(root)?.isStuck).toBe(true);
});

test("the collector looks after Life while an update is due, and not while paused", async () => {
  const look = async (paused: boolean) => {
    rmSync(join(root, "helper-follow.json"), { force: true });
    writeSatelliteConfig(
      {
        collectors: { photos: false, screenWords: false },
        origin: ORIGIN,
        paused,
      },
      root
    );
    writeHostVersion(
      { at: minutesAgo(1), clientId: "c1", updates: true, version: "1.7.0" },
      root
    );
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 600);
    await runSatelliteLoop(stop.signal, {
      app: {
        isRunning: () => Promise.resolve(true),
        open: () => Promise.resolve(),
      },
      fetchFn: () => Promise.resolve(new Response(null, { status: 503 })),
      now,
      root,
    });
    return readHelperFollow(root)?.target;
  };
  expect(await look(true)).toBeUndefined();
  expect(await look(false)).toBe("1.7.0");
}, 30_000);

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

test("helper-follows-host-version: the host strips fields a newer helper adds, still refuses bad known ones, and names the version it runs", async () => {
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
  // regression case: helper-follows-host-version
  // A promoted version is named too: a helper always matches its host (the owner, 29 Dec 2026).
  process.env.LIFE_VERSION = "1.7.1";
  expect(await named()).toEqual({ ok: true, updates: false, version: "1.7.1" });
  expect((await post("collect", { later: 1 })).status).toBe(200);
  expect((await post("collect", { paused: "yes" })).status).toBe(400);
});

test("a satellite reports only a confirmed disk permission failure", async () => {
  const missing = () =>
    detectSatelliteMissingPermissions({
      files: true,
      photos: false,
      screenWords: false,
    });
  using access = spyOn(macAccess, "readFullDiskAccess");
  access.mockReturnValue(undefined);
  expect(await missing()).toEqual([]);
  access.mockReturnValue("missing");
  expect(await missing()).toEqual(
    process.platform === "win32" ? [] : ["full_disk_access"]
  );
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
