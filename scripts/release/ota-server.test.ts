import { describe, expect, it } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { z } from "zod";

import { otaLandingHtml, versionInPage } from "./ota-page";
import type { OtaBuild, OtaEvent } from "./ota-server";
import { otaHandlerOf, statusOf } from "./ota-server";

const MINUTE_MS = 60_000;
const SECOND_MS = 1000;
const ASKING_S = 20;
const CANCELLED_S = 60;
const HOUR_MINUTES = 60;
const STALE_MINUTES = 10;
const HALF_MINUTE = 0.5;
const SAMPLE_SENT = 5;
const SAMPLE_TOTAL = 10;
const SAMPLE_BYTES = 42;
const IPA_BYTES = 1000;
const HTTP_NOT_FOUND = 404;

const sampleBuild = (build: string, at: string): OtaBuild => ({
  build,
  builtAt: at,
  bytes: SAMPLE_BYTES,
  changes: [],
  commit: "abc",
  installUrl: "itms-services://example",
});

const setupHandlerFixture = async (): Promise<{
  dir: string;
  eventsPath: string;
  req: (path: string, init?: RequestInit) => Promise<Response>;
}> => {
  const root = await mkdtemp(join(tmpdir(), "ota-server-"));
  const dir = join(root, "public");
  await Promise.all([
    Bun.write(
      join(dir, "manifest.plist"),
      "<string>https://my-mac.tailnet.ts.net:8445/Life-1.2.ipa</string>"
    ),
    Bun.write(join(dir, "Life-1.2.ipa"), "x".repeat(IPA_BYTES)),
    Bun.write(
      join(dir, "build.json"),
      JSON.stringify({ build: "1.2", commit: "abc" })
    ),
  ]);
  const eventsPath = join(dir, "events.jsonl");
  const handle = otaHandlerOf({
    eventsPath,
    ipaPrefix: "Life",
    port: 0,
    publicDir: dir,
    title: "Life",
  });
  return {
    dir: root,
    eventsPath,
    req: (path: string, init?: RequestInit): Promise<Response> =>
      Promise.resolve(handle(new Request(`http://127.0.0.1${path}`, init))),
  };
};

describe("ota-server html and status", (): void => {
  it("otaLandingHtml reads status.json on every show and writes only text", (): void => {
    const html = otaLandingHtml({ title: 'Life "phone\'s"' });
    expect(html).toContain('content="Life &quot;phone&#x27;s&quot; Updates"');
    expect(html).toContain('fetch("/status.json"');
    expect(html).toContain("visibilitychange");
    expect(html).not.toContain("innerHTML");
    expect(html).not.toContain("googleapis");
  });

  it("statusOf records active progress and clears on build mismatch or staleness", (): void => {
    const now = Date.parse("2026-12-06T10:00:00Z");
    const at = (min: number): string =>
      new Date(now - min * MINUTE_MS).toISOString();
    const latest = sampleBuild("2", at(0));
    const events: OtaEvent[] = [
      { at: at(HOUR_MINUTES), build: "1", commit: "a", kind: "downloaded" },
      { at: at(1), build: "2", kind: "asked" },
      { at: at(HALF_MINUTE), build: "2", kind: "downloading" },
    ];
    const sending = { sent: SAMPLE_SENT, total: SAMPLE_TOTAL };
    expect(
      statusOf({ ...latest, build: "3" }, events, now, sending).progress
    ).toBeNull();
    expect(statusOf(latest, events, now, sending)).toStrictEqual({
      lastDownload: { at: at(HOUR_MINUTES), build: "1", commit: "a" },
      latest,
      progress: {
        at: at(HALF_MINUTE),
        kind: "downloading",
        sent: SAMPLE_SENT,
        total: SAMPLE_TOTAL,
      },
    });
    expect(
      statusOf(latest, events, now + STALE_MINUTES * MINUTE_MS, undefined)
        .progress
    ).toBeNull();
  });

  it("ota-install-never-stuck: a cancelled alert or a restart never leaves the page without its button", (): void => {
    // regression case: ota-install-never-stuck
    const now = Date.parse("2026-12-06T10:00:00Z");
    const at = (seconds: number): string =>
      new Date(now - seconds * SECOND_MS).toISOString();
    const latest = sampleBuild("2", at(0));
    const asked = (seconds: number): OtaEvent[] => [
      { at: at(seconds), build: "2", kind: "asked" },
    ];
    expect(
      statusOf(latest, asked(ASKING_S), now, undefined).progress
    ).toStrictEqual({
      at: at(ASKING_S),
      kind: "asked",
    });
    expect(
      statusOf(latest, asked(CANCELLED_S), now, undefined).progress
    ).toBeNull();
    const restarted: OtaEvent[] = [
      { at: at(ASKING_S), build: "2", kind: "downloading" },
    ];
    expect(statusOf(latest, restarted, now, undefined).progress).toBeNull();
    const cut: OtaEvent[] = [{ at: at(CANCELLED_S), build: "2", kind: "cut" }];
    expect(statusOf(latest, cut, now, undefined).progress?.kind).toBe("cut");
  });

  it("statusOf clears progress on completion and handles empty builds", (): void => {
    const now = Date.parse("2026-12-06T10:00:00Z");
    const at = new Date(now).toISOString();
    const latest = sampleBuild("2", at);
    const status = statusOf(
      latest,
      [{ at, build: "2", kind: "downloaded" }],
      now,
      undefined
    );
    expect(status.lastDownload?.build).toBe("2");
    expect(status.progress).toBeNull();
    expect(statusOf(null, [], now, undefined)).toStrictEqual({
      lastDownload: null,
      latest: null,
      progress: null,
    });
  });
});

describe("ota-server routes", (): void => {
  it("otaHandlerOf rejects unknown routes and skips probe and HEAD events", async (): Promise<void> => {
    const { eventsPath, req } = await setupHandlerFixture();
    expect((await req("/build.json")).status).toBe(HTTP_NOT_FOUND);
    expect((await req("/Other-1.2.ipa")).status).toBe(HTTP_NOT_FOUND);
    expect((await req("/../secret")).status).toBe(HTTP_NOT_FOUND);
    await req("/manifest.plist", { headers: { "X-Life-OTA-Probe": "1" } });
    await req("/manifest.plist", { method: "HEAD" });
    await req("/Life-1.2.ipa", { method: "HEAD" });
    expect(await Bun.file(eventsPath).exists()).toBe(false);
  });

  it("otaHandlerOf logs a full download and exposes lastDownload in status.json", async (): Promise<void> => {
    const { eventsPath, req } = await setupHandlerFixture();
    await (await req("/manifest.plist")).text();
    expect(await (await req("/Life-1.2.ipa")).text()).toHaveLength(IPA_BYTES);
    const kinds = (await Bun.file(eventsPath).text())
      .trim()
      .split("\n")
      .map(
        (line: string): string =>
          z.object({ kind: z.string() }).parse(JSON.parse(line)).kind
      );
    expect(kinds).toStrictEqual(["asked", "downloading", "downloaded"]);
    const status = z
      .object({
        lastDownload: z.object({ build: z.string() }),
        progress: z.unknown(),
      })
      .parse(await (await req("/status.json")).json());
    expect(status.lastDownload.build).toBe("1.2");
    expect(status.progress).toBeNull();
  });
});

describe("ota-server and the build being made", (): void => {
  it("status.json names the served page and the build being made, while its job lives", async (): Promise<void> => {
    const { dir, req } = await setupHandlerFixture();
    const StatusSchema = z
      .object({
        making: z.object({ isRunning: z.boolean() }).loose().optional(),
        page: z.string().optional(),
      })
      .loose();
    const read = async () =>
      StatusSchema.parse(await (await req("/status.json")).json());
    expect(await read()).not.toHaveProperty("making");
    const step = {
      startedAt: new Date().toISOString(),
      step: "sign",
      stepAt: "b",
    };
    const making = join(dir, "making.json");
    await Bun.write(making, JSON.stringify({ ...step, pid: process.pid }));
    expect((await read()).making).toMatchObject({ ...step, isRunning: true });
    const old = new Date("2000-01-01T00:00:00Z");
    await Bun.write(
      making,
      JSON.stringify({
        ...step,
        pid: process.pid,
        startedAt: old.toISOString(),
      })
    );
    expect((await read()).making?.isRunning).toBe(false);
    const ended = Bun.spawn(["true"]);
    await ended.exited;
    await Bun.write(making, JSON.stringify({ ...step, pid: ended.pid }));
    expect((await read()).making?.isRunning).toBe(false);
    const html = await (await req("/")).text();
    expect((await read()).page).toBe(versionInPage(html));
  });
});

describe("ota-server and his iPhones", (): void => {
  it("status.json lists each phone the voice server names, dropping one without a build", async (): Promise<void> => {
    const root = await mkdtemp(join(tmpdir(), "ota-phones-"));
    const secretsPath = join(root, "secrets.json");
    await Bun.write(secretsPath, JSON.stringify({ lifeToken: "t" }));
    const phones = [
      { build: "1.2", model: "iPhone19,4", seenAt: "2026-12-16T11:00:00Z" },
      {
        build: "1.1",
        model: "iPhone18,3",
        runningSince: "2026-12-01T09:00:00Z",
        seenAt: "2026-12-02T09:00:00Z",
      },
      { model: "iPhone17,1", seenAt: "2026-12-02T09:00:00Z" },
    ];
    // 1.1 went to TestFlight; the other never did. Damaged receipts beside it never take the page down.
    await Bun.write(
      join(root, ".git/life-release/testflight.json"),
      JSON.stringify({ attempt: { buildNumber: "1.1" }, confirmed: [null] })
    );
    const voice = Bun.serve({
      fetch: (req: Request): Response =>
        req.headers.get("authorization") === "Bearer t"
          ? Response.json({ phones })
          : new Response("no", { status: 401 }),
      port: 0,
    });
    try {
      const handle = otaHandlerOf({
        eventsPath: join(root, "events.jsonl"),
        host: { infoPlistPath: join(root, "Info.plist"), repoDir: root },
        ipaPrefix: "Life",
        port: 0,
        publicDir: root,
        title: "Life",
        voice: { secretsPath, url: `http://127.0.0.1:${voice.port}` },
      });
      const status = z
        .object({
          phones: z.array(
            z.object({
              build: z.string(),
              isTestFlight: z.literal(true).optional(),
              model: z.string(),
              runningSince: z.string(),
              seenAt: z.string(),
            })
          ),
        })
        .parse(
          await (
            await handle(new Request("http://127.0.0.1/status.json"))
          ).json()
        );
      expect(status.phones).toStrictEqual([
        {
          build: "1.2",
          model: "iPhone19,4",
          runningSince: "2026-12-16T11:00:00Z",
          seenAt: "2026-12-16T11:00:00Z",
        },
        {
          build: "1.1",
          isTestFlight: true,
          model: "iPhone18,3",
          runningSince: "2026-12-01T09:00:00Z",
          seenAt: "2026-12-02T09:00:00Z",
        },
      ]);

      // POST /installing validates model and tags the ensuing download in status.json.
      expect(
        (
          await handle(
            new Request("http://127.0.0.1/installing", {
              body: JSON.stringify({ model: "bad model!" }),
              method: "POST",
            })
          )
        ).status
      ).toBe(400);
      expect(
        (
          await handle(
            new Request("http://127.0.0.1/installing", {
              body: JSON.stringify({ model: "iPhone19,4" }),
              method: "POST",
            })
          )
        ).status
      ).toBe(200);
      await Bun.write(
        join(root, "build.json"),
        JSON.stringify({
          build: "20261220.1100",
          builtAt: "2026-12-20T11:00:00Z",
          bytes: 4,
          changes: [],
          commit: "abc1234",
          installUrl: "itms-services://test",
        })
      );
      await Bun.write(join(root, "Life-20261220.1100.ipa"), "test");
      await (
        await handle(new Request("http://127.0.0.1/Life-20261220.1100.ipa"))
      ).text();
      const after = z
        .object({
          lastDownload: z.object({ model: z.string().optional() }).optional(),
        })
        .parse(
          await (
            await handle(new Request("http://127.0.0.1/status.json"))
          ).json()
        );
      expect(after.lastDownload?.model).toBe("iPhone19,4");

      // Interleaved taps from two phones leave attribution unknown rather than naming the wrong phone.
      await handle(
        new Request("http://127.0.0.1/installing", {
          body: JSON.stringify({ model: "iPhone19,4" }),
          method: "POST",
        })
      );
      await handle(
        new Request("http://127.0.0.1/installing", {
          body: JSON.stringify({ model: "iPhone18,3" }),
          method: "POST",
        })
      );
      await (
        await handle(new Request("http://127.0.0.1/Life-20261220.1100.ipa"))
      ).text();
      const ambiguous = z
        .object({
          lastDownload: z.object({ model: z.string().optional() }).optional(),
        })
        .parse(
          await (
            await handle(new Request("http://127.0.0.1/status.json"))
          ).json()
        );
      expect(ambiguous.lastDownload?.model).toBeUndefined();
    } finally {
      await voice.stop(true);
    }
  });

  it("exposes host compatibility in status.json and reflects host changes without rebuilding", async (): Promise<void> => {
    const root = await mkdtemp(join(tmpdir(), "ota-host-status-"));
    const publicDir = join(root, "public");
    const requiredHostCommit = "3df04a29fdf28f6a3f7d0de024adda85594e1de9";
    await Bun.write(
      join(publicDir, "build.json"),
      JSON.stringify({
        build: "20261228.1400",
        builtAt: "2026-12-28T14:00:00Z",
        bytes: 42,
        changes: [],
        commit: "abc1234",
        installUrl: "itms-services://test",
        requiredHostCommit,
      })
    );
    let currentState: "compatible" | "too_old" | "unknown" = "too_old";
    const handle = otaHandlerOf(
      {
        eventsPath: join(root, "events.jsonl"),
        ipaPrefix: "Life",
        port: 0,
        publicDir,
        title: "Life",
      },
      undefined,
      () => Promise.resolve([]),
      (commit) => {
        expect(commit).toBe(requiredHostCommit);
        return Promise.resolve(
          currentState === "too_old"
            ? {
                currentVersion: "1.5.0",
                neededVersion: "1.6.0",
                state: "too_old",
              }
            : currentState === "unknown"
              ? { state: "unknown" }
              : { currentVersion: "1.6.0", state: "compatible" }
        );
      }
    );
    const first: unknown = await (
      await handle(new Request("http://127.0.0.1/status.json"))
    ).json();
    expect(first).toMatchObject({
      host: {
        currentVersion: "1.5.0",
        neededVersion: "1.6.0",
        state: "too_old",
      },
    });

    // When a new server instance reads status after the host catches up (no build.json rebuild), it reports compatible.
    currentState = "compatible";
    const refreshedHandle = otaHandlerOf(
      {
        eventsPath: join(root, "events.jsonl"),
        ipaPrefix: "Life",
        port: 0,
        publicDir,
        title: "Life",
      },
      undefined,
      () => Promise.resolve([]),
      () => Promise.resolve({ currentVersion: "1.6.0", state: "compatible" })
    );
    const second: unknown = await (
      await refreshedHandle(new Request("http://127.0.0.1/status.json"))
    ).json();
    expect(second).toMatchObject({
      host: {
        currentVersion: "1.6.0",
        state: "compatible",
      },
    });
  });

  it("serves the Mac's own feed folder and nothing else of it", async (): Promise<void> => {
    const { dir, req } = await setupHandlerFixture();
    await Bun.write(join(dir, "mac", "appcast.xml"), "<rss/>");
    await Bun.write(join(dir, "mac", "appcast-1.6.1.xml"), "<rss>1.6.1</rss>");
    await Bun.write(join(dir, "mac", "appcast-old.xml"), "<rss/>");
    await Bun.write(join(dir, "mac", "Life-1.6.1.zip"), "zip");
    await Bun.write(join(dir, "mac", "asked.json"), "{}");
    expect(await (await req("/mac/appcast.xml")).text()).toBe("<rss/>");
    expect(await (await req("/mac/appcast-1.6.1.xml")).text()).toBe(
      "<rss>1.6.1</rss>"
    );
    expect(await (await req("/mac/Life-1.6.1.zip")).text()).toBe("zip");
    for (const path of [
      "/mac/asked.json",
      "/mac/appcast-old.xml",
      "/mac/Life-9.9.9.zip",
      "/mac/%2e%2e/config.json",
      "/mac/",
    ]) {
      expect((await req(path)).status).toBe(HTTP_NOT_FOUND);
    }
  });
});
