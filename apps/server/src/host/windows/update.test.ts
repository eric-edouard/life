import { expect, spyOn, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex, sha256Of } from "../../core/hash";
import type { FeedAsset } from "./feed-asset";
import {
  applyUpdate,
  checkForUpdate,
  downloadUpdate,
  HANDOFF_GRACE_MS,
  isFreeCost,
  isNewerVersion,
  isSafeVersion,
  newestUpdateOf,
  readFeed,
  releaseNotesOf,
  UPDATE_DOWNLOAD_ERROR,
  UPDATE_MINUTES,
  UPDATE_VERIFY_ERROR,
  updateLoopOf,
  velopackRoot,
} from "./update";

/** One asset of the feed, as `vpk` writes it. */
const asset = (over: Partial<FeedAsset> = {}): FeedAsset => ({
  FileName: "LifeApp-0.2.0-full.nupkg",
  PackageId: "LifeApp",
  SHA256: "",
  Size: 0,
  Type: "Full",
  Version: "0.2.0",
  ...over,
});

test("a version is higher part by part, never the same one", () => {
  expect(isNewerVersion("0.2.0", "0.1.0")).toBe(true);
  expect(isNewerVersion("0.1.10", "0.1.9")).toBe(true);
  expect(isNewerVersion("1.0", "0.9.9")).toBe(true);
  expect(isNewerVersion("0.1.0", "0.1.0")).toBe(false);
  expect(isNewerVersion("0.1.0", "0.2.0")).toBe(false);
  // Velopack's feed may carry a fourth part (the build).
  expect(isNewerVersion("0.2.0.1", "0.2.0")).toBe(true);
});

test("the update is the newest safe Full package above this one, a Delta or unsafe version never", () => {
  const assets = [
    asset({ Version: "0.1.0" }),
    asset({
      FileName: "LifeApp-0.3.0-delta.nupkg",
      Type: "Delta",
      Version: "0.3.0",
    }),
    asset({
      FileName: "LifeApp-9.9.9-full.nupkg",
      Version: "9.9.9; calc",
    }),
    asset({ FileName: "LifeApp-0.2.0-full.nupkg", Version: "0.2.0" }),
    asset({ FileName: "LifeApp-0.2.5-full.nupkg", Version: "0.2.5" }),
  ];
  expect(newestUpdateOf("0.1.0", assets)?.Version).toBe("0.2.5");
  expect(isSafeVersion("0.2.5")).toBe(true);
  expect(isSafeVersion("0.2.5.1")).toBe(true);
  expect(isSafeVersion("9.9.9; calc")).toBe(false);
  expect(isSafeVersion("v0.2.5")).toBe(false);
  expect(isSafeVersion("1.2.3.4.5")).toBe(false);
  expect(isSafeVersion("")).toBe(false);
  // Nothing newer: no update.
  expect(newestUpdateOf("0.3.0", assets)).toBeUndefined();
  expect(newestUpdateOf("0.1.0", [])).toBeUndefined();
});

test("releaseNotesOf bounds and cleans untrusted plain text without interpreting shell characters", () => {
  expect(releaseNotesOf(undefined)).toBeUndefined();
  expect(releaseNotesOf(null)).toBeUndefined();
  expect(releaseNotesOf(42)).toBeUndefined();
  expect(releaseNotesOf({ text: "nope" })).toBeUndefined();
  expect(releaseNotesOf("   \r\n\t  ")).toBeUndefined();

  const dirty =
    '  First\u0000 line\r\n\u001B[31mSecond\tline  \r\n\r\n\r\nThird $(calc) `whoami` "quoted"  ';
  expect(releaseNotesOf(dirty)).toBe(
    'First line\n[31mSecond  line\n\nThird $(calc) `whoami` "quoted"'
  );

  const manyLines = Array.from({ length: 60 }, (_, i) => `Line ${i + 1}`).join(
    "\n"
  );
  const cappedLines = releaseNotesOf(manyLines);
  expect(cappedLines?.split("\n")).toHaveLength(40);
  expect(cappedLines?.endsWith("…")).toBe(true);

  const longEmoji = "😀".repeat(1500);
  const cappedChars = releaseNotesOf(longEmoji);
  expect(cappedChars?.length).toBeLessThanOrEqual(2000);
  expect(cappedChars?.endsWith("…")).toBe(true);
  expect(cappedChars?.isWellFormed()).toBe(true);

  // Multi-line notes exceeding 2000 chars cut cleanly at a whole line boundary, never mid-sentence.
  const multiLine = Array.from(
    { length: 30 },
    (_, i) => `- Bullet ${i + 1}: ${"word ".repeat(18).trim()}`
  ).join("\n");
  expect(multiLine.length).toBeGreaterThan(2000);
  const preview = releaseNotesOf(multiLine);
  expect(preview).toBeDefined();
  expect(preview?.length).toBeLessThanOrEqual(2000);
  expect(preview?.endsWith("word")).toBe(true);
  expect(preview?.endsWith("…")).toBe(false);
});

test("the feed and its package are read from a local folder, preserving ReleaseNotes and checking sha256 and size", async () => {
  const feed = mkdtempSync(join(tmpdir(), "life-feed-"));
  const packages = join(feed, "packages");
  const bytes = "a package, made up";
  const file = join(feed, "LifeApp-0.2.0-full.nupkg");
  try {
    writeFileSync(file, bytes);
    const sum = await sha256Of(file);
    const good = asset({
      ReleaseNotes: "Faster startup\nSafer prompts",
      SHA256: sum,
      Size: statSync(file).size,
    });
    writeFileSync(
      join(feed, "releases.win.json"),
      JSON.stringify({ Assets: [good, asset({ PackageId: "Other" })] })
    );
    // Another package id is not Life's.
    expect(await readFeed(feed)).toEqual([good]);
    const offered = newestUpdateOf("0.1.0", await readFeed(feed));
    expect(offered?.FileName).toBe(good.FileName);
    expect(offered?.ReleaseNotes).toBe("Faster startup\nSafer prompts");
    // Copied from the folder, into Velopack's own packages.
    expect(await downloadUpdate(good, feed, packages)).toBe(
      join(packages, good.FileName)
    );
    expect(statSync(join(packages, good.FileName)).size).toBe(good.Size);
    // A package that is not the file the feed names is removed and refused.
    const wrong = { ...good, SHA256: "0".repeat(64) };
    await expect(
      downloadUpdate(wrong, feed, join(feed, "refused"))
    ).rejects.toThrow("is not the file the feed names");
    expect(
      statSync(join(feed, "refused", good.FileName), { throwIfNoEntry: false })
    ).toBeUndefined();
    // Its size too.
    const small = { ...good, Size: good.Size + 1 };
    await expect(
      downloadUpdate(small, feed, join(feed, "refused"))
    ).rejects.toThrow("is not the file the feed names");
  } finally {
    rmSync(feed, { force: true, recursive: true });
  }
});

test("Velopack installed Life only where its Update.exe sits two folders above the exe", () => {
  const root = mkdtempSync(join(tmpdir(), "life-velopack-"));
  const exe = join(root, "current", "life.exe");
  try {
    mkdirSync(join(root, "current"), { recursive: true });
    expect(velopackRoot(exe)).toBeUndefined();
    writeFileSync(join(root, "Update.exe"), "");
    expect(velopackRoot(exe)).toBe(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("checkForUpdate respects opt-out and installed-only gates without reading the feed", async () => {
  let readCalls = 0;
  const read = () => {
    readCalls += 1;
    return Promise.resolve([asset({ Version: "0.2.0" })]);
  };
  expect(
    await checkForUpdate({
      current: "0.1.0",
      read,
      root: "C:\\LifeApp",
      source: "C:\\feed",
      updateChecks: false,
    })
  ).toBeUndefined();
  expect(
    await checkForUpdate({
      current: "0.1.0",
      read,
      root: undefined,
      source: "C:\\feed",
      updateChecks: true,
    })
  ).toBeUndefined();
  expect(
    await checkForUpdate({
      current: "0.1.0",
      read,
      root: "C:\\LifeApp",
      source: undefined,
      updateChecks: true,
    })
  ).toBeUndefined();
  expect(readCalls).toBe(0);

  const found = await checkForUpdate({
    current: "0.1.0",
    read,
    root: "C:\\LifeApp",
    source: "C:\\feed",
    updateChecks: true,
  });
  expect(found?.Version).toBe("0.2.0");
  expect(readCalls).toBe(1);
});

test("no package downloads or installs until accepted for that exact version, then lands only at an idle minute", async () => {
  let isIdle = false;
  const handoffs: (() => Promise<void>)[] = [];
  const applied: string[] = [];
  const downloaded: string[] = [];
  const changes: (string | undefined)[] = [];
  const packageFile = "C:\\packages\\LifeApp-0.2.0-full.nupkg";
  const offered = asset({
    ReleaseNotes: "What's new\nBetter updates",
    Version: "0.2.0",
  });
  const loop = updateLoopOf(
    {
      isIdle: () => isIdle,
      onChange: () => {
        const u = loop.trayUpdate();
        changes.push(u ? `${u.version}:${u.state}:${u.prompt}` : undefined);
      },
      quit: (handoff) => {
        handoffs.push(handoff);
      },
    },
    {
      check: () => Promise.resolve(offered),
      download: (a) => {
        downloaded.push(a.Version);
        return Promise.resolve(packageFile);
      },
      handoffOf: (file) => () => {
        applied.push(file);
        return Promise.resolve();
      },
    }
  );
  // Start check: offers 0.2.0 with release notes, downloads nothing.
  await loop.look();
  expect(downloaded).toEqual([]);
  expect(loop.trayUpdate()).toEqual({
    notes: "What's new\nBetter updates",
    prompt: 1,
    state: "available",
    version: "0.2.0",
  });
  // Even when idle, ticks never download or quit without acceptance.
  isIdle = true;
  loop.tick();
  loop.tick();
  expect(downloaded).toEqual([]);
  expect(handoffs).toHaveLength(0);
  // Accepting the wrong version is ignored.
  await loop.accept("0.1.9");
  expect(downloaded).toEqual([]);
  expect(handoffs).toHaveLength(0);
  // Accepting while busy downloads and verifies, then waits for idle.
  isIdle = false;
  await loop.accept("0.2.0");
  expect(downloaded).toEqual(["0.2.0"]);
  expect(handoffs).toHaveLength(0);
  expect(loop.trayUpdate()?.state).toBe("waiting_idle");
  loop.tick();
  expect(handoffs).toHaveLength(0);
  // Idle: the supervisor quits, and Update.exe gets the package only when Quit runs the hand-off.
  isIdle = true;
  loop.tick();
  expect([handoffs.length, applied]).toEqual([1, []]);
  expect(loop.trayUpdate()).toBeUndefined();
  await handoffs[0]?.();
  expect(applied).toEqual([packageFile]);
  // Handed off once: nothing left to land.
  loop.tick();
  expect(handoffs).toHaveLength(1);
  expect(changes).toEqual([
    "0.2.0:available:1",
    "0.2.0:downloading:1",
    "0.2.0:waiting_idle:1",
  ]);
});

test("accepting while already idle applies immediately once download and verification succeed", async () => {
  const handoffs: (() => Promise<void>)[] = [];
  const loop = updateLoopOf(
    {
      isIdle: () => true,
      quit: (handoff) => {
        handoffs.push(handoff);
      },
    },
    {
      check: () => Promise.resolve(asset({ Version: "0.2.0" })),
      download: () => Promise.resolve("C:\\packages\\LifeApp-0.2.0-full.nupkg"),
      handoffOf: () => () => Promise.resolve(),
    }
  );
  await loop.look();
  await loop.accept("0.2.0");
  expect(handoffs).toHaveLength(1);
  expect(loop.trayUpdate()).toBeUndefined();
});

test("Later keeps tray reentry without prompting every minute, reminds on the next scheduled check, and a newer release supersedes stale offers", async () => {
  let feedAsset: FeedAsset | undefined = asset({
    ReleaseNotes: "First notes",
    Version: "0.2.0",
  });
  let downloaded = 0;
  const loop = updateLoopOf(
    {
      isIdle: () => true,
      quit: () => undefined,
    },
    {
      check: () => Promise.resolve(feedAsset),
      download: () => {
        downloaded += 1;
        return Promise.resolve("C:\\packages\\pkg.nupkg");
      },
      handoffOf: () => () => Promise.resolve(),
    }
  );

  await loop.look();
  expect(loop.trayUpdate()).toEqual({
    notes: "First notes",
    prompt: 1,
    state: "available",
    version: "0.2.0",
  });

  // Wrong version Later does not change anything; matching Later defers without bumping prompt.
  loop.later("0.1.9");
  loop.later("0.2.0");
  expect(loop.trayUpdate()?.prompt).toBe(1);
  expect(loop.trayUpdate()?.version).toBe("0.2.0");

  // Regular minute ticks before the 6-hour check do not re-prompt or download.
  for (let i = 0; i < UPDATE_MINUTES - 1; i += 1) {
    loop.tick();
  }
  expect(loop.trayUpdate()?.prompt).toBe(1);
  expect(downloaded).toBe(0);

  // At the 6-hour scheduled tick, same deferred release triggers a later reminder.
  loop.tick();
  await Bun.sleep(0);
  expect(loop.trayUpdate()?.prompt).toBe(2);
  expect(loop.trayUpdate()?.version).toBe("0.2.0");

  // Defer again, then a newer release publishes and supersedes the stale 0.2.0 offer immediately on look().
  loop.later("0.2.0");
  feedAsset = asset({
    FileName: "LifeApp-0.3.0-full.nupkg",
    ReleaseNotes: "Newer release notes",
    Version: "0.3.0",
  });
  await loop.look();
  expect(loop.trayUpdate()).toEqual({
    notes: "Newer release notes",
    prompt: 3,
    state: "available",
    version: "0.3.0",
  });
  // A stale accept for 0.2.0 after 0.3.0 superseded it is refused.
  await loop.accept("0.2.0");
  expect(downloaded).toBe(0);
});

test("feed errors preserve existing offers, verification and download errors surface cleanly and recover on retry or newer release", async () => {
  let checkShouldFail = false;
  let feedAsset: FeedAsset | undefined = asset({ Version: "0.2.0" });
  let downloadMode: "verify_fail" | "net_fail" | "ok" = "verify_fail";
  const errors: unknown[] = [];
  const handoffs: (() => Promise<void>)[] = [];
  const loop = updateLoopOf(
    {
      isIdle: () => true,
      onError: (err) => {
        errors.push(err);
      },
      quit: (handoff) => {
        handoffs.push(handoff);
      },
    },
    {
      check: () =>
        checkShouldFail
          ? Promise.reject(new Error("feed offline"))
          : Promise.resolve(feedAsset),
      download: () => {
        if (downloadMode === "verify_fail") {
          return Promise.reject(
            new Error("LifeApp-0.2.0-full.nupkg is not the file the feed names")
          );
        }
        if (downloadMode === "net_fail") {
          return Promise.reject(new Error("503"));
        }
        return Promise.resolve("C:\\packages\\LifeApp-0.2.0-full.nupkg");
      },
      handoffOf: () => () => Promise.resolve(),
    }
  );

  await loop.look();
  expect(loop.trayUpdate()?.version).toBe("0.2.0");

  // Transient feed check failure keeps existing offer intact and logs error.
  checkShouldFail = true;
  await loop.look();
  expect(loop.trayUpdate()?.version).toBe("0.2.0");
  expect(errors).toHaveLength(1);
  checkShouldFail = false;

  // Accept with bad hash/size -> verification error shown, nothing installed.
  await loop.accept("0.2.0");
  expect(handoffs).toHaveLength(0);
  expect(loop.trayUpdate()).toEqual({
    error: UPDATE_VERIFY_ERROR,
    prompt: 2,
    state: "error",
    version: "0.2.0",
  });

  // Accept with transient network failure -> download error shown.
  downloadMode = "net_fail";
  await loop.accept("0.2.0");
  expect(handoffs).toHaveLength(0);
  expect(loop.trayUpdate()).toEqual({
    error: UPDATE_DOWNLOAD_ERROR,
    prompt: 3,
    state: "error",
    version: "0.2.0",
  });

  // Later clears the error back to available while keeping tray reentry.
  loop.later("0.2.0");
  expect(loop.trayUpdate()).toEqual({
    prompt: 3,
    state: "available",
    version: "0.2.0",
  });

  // Opt-out / no newer release clears an unaccepted offer.
  feedAsset = undefined;
  await loop.look();
  expect(loop.trayUpdate()).toBeUndefined();

  // Recovery when feed offers 0.2.0 again and download succeeds.
  feedAsset = asset({ Version: "0.2.0" });
  downloadMode = "ok";
  await loop.look();
  await loop.accept("0.2.0");
  expect(handoffs).toHaveLength(1);
});

test("applyUpdate asks Update.exe to wait on its parent (--wait, never --waitPid) and unrefs it", () => {
  const spawned: string[][] = [];
  let unrefed = 0;
  applyUpdate(
    "C:\\LifeApp\\packages\\LifeApp-0.2.0-full.nupkg",
    "C:\\LifeApp",
    (cmd) => {
      spawned.push(cmd);
      return {
        unref: () => {
          unrefed += 1;
        },
      };
    }
  );
  expect(spawned).toEqual([
    [
      join("C:\\LifeApp", "Update.exe"),
      "apply",
      "--wait",
      "--package",
      "C:\\LifeApp\\packages\\LifeApp-0.2.0-full.nupkg",
    ],
  ]);
  expect(spawned[0]).not.toContain("--waitPid");
  expect(unrefed).toBe(1);
});

test("the supervisor outlives a slow Update.exe start, and exits before Update.exe or the recovery script stops waiting", () => {
  // A busy Windows runner took ~17 s from hand-off to Update.exe opening its parent; both waits on the supervisor end at 60 s.
  expect(HANDOFF_GRACE_MS).toBeGreaterThan(17_000);
  expect(HANDOFF_GRACE_MS).toBeLessThan(30_000);
});

test("where Velopack did not install Life, an idle minute keeps the package and Life running", async () => {
  let quits = 0;
  const loop = updateLoopOf(
    {
      isIdle: () => true,
      quit: () => {
        quits += 1;
      },
    },
    {
      check: () => Promise.resolve(asset({ Version: "0.2.0" })),
      download: () => Promise.resolve("C:\\packages\\LifeApp-0.2.0-full.nupkg"),
      handoffOf: () => undefined,
    }
  );
  await loop.look();
  await loop.accept("0.2.0");
  loop.tick();
  expect(quits).toBe(0);
});

test("readFeed checks res.ok and both readFeed and downloadUpdate pass an AbortSignal timeout", async () => {
  const seenSignals: (AbortSignal | null | undefined)[] = [];
  const bytes = new TextEncoder().encode("remote package bytes");
  const tmp = mkdtempSync(join(tmpdir(), "life-update-http-"));
  const tmpFile = join(tmp, "probe.bin");
  writeFileSync(tmpFile, bytes);
  const sum = await sha256Of(tmpFile);
  const good = asset({ SHA256: sum, Size: bytes.length });
  const mockFetch = (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1]
  ): Promise<Response> => {
    seenSignals.push(init?.signal);
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url.endsWith("bad/releases.win.json")) {
      return Promise.resolve(new Response("nope", { status: 503 }));
    }
    if (url.endsWith("releases.win.json")) {
      return Promise.resolve(
        Response.json({ Assets: [good] }, { status: 200 })
      );
    }
    return Promise.resolve(new Response(bytes, { status: 200 }));
  };
  using fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(mockFetch, { preconnect: fetch.preconnect })
  );
  try {
    await expect(readFeed("https://updates.example.test/bad/")).rejects.toThrow(
      "503"
    );
    expect(await readFeed("https://updates.example.test/good/")).toEqual([
      good,
    ]);
    await downloadUpdate(
      good,
      "https://updates.example.test/good/",
      join(tmp, "packages")
    );
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(seenSignals.every((s) => s instanceof AbortSignal)).toBe(true);
  } finally {
    rmSync(tmp, { force: true, recursive: true });
  }
});

/** A server sending `chunks` pieces, one every `everyMs`, and then either ending or going quiet. */
const slowServer = (chunks: number, everyMs: number, isEnding: boolean) =>
  Bun.serve({
    fetch: () =>
      new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            for (let i = 0; i < chunks; i += 1) {
              controller.enqueue(new Uint8Array(1024).fill(i));
              await Bun.sleep(everyMs);
            }
            if (isEnding) {
              controller.close();
            }
          },
        })
      ),
    hostname: "127.0.0.1",
    idleTimeout: 0,
    port: 0,
  });

test("windows-update-slow-download: a slow but steady download finishes, however long the whole takes", async () => {
  const packages = mkdtempSync(join(tmpdir(), "life-update-slow-"));
  using server = slowServer(10, 300, true);
  const bytes = Buffer.concat(
    Array.from({ length: 10 }, (_, i) => new Uint8Array(1024).fill(i))
  );
  const good = asset({
    SHA256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
    Size: bytes.length,
  });
  try {
    // 3 seconds in all, over the 2 allowed without a byte: a busy computer has room between two pieces.
    const file = await downloadUpdate(
      good,
      server.url.href,
      packages,
      undefined,
      2000
    );
    expect(readFileSync(file)).toEqual(bytes);
  } finally {
    rmSync(packages, { force: true, recursive: true });
  }
});

test("windows-update-slow-download: one that goes quiet fails, says so, and leaves no file", async () => {
  const packages = mkdtempSync(join(tmpdir(), "life-update-quiet-"));
  using midway = slowServer(2, 1, false);
  // Quiet from the start: not even an answer.
  using mute = Bun.serve({
    fetch: () => Promise.withResolvers<Response>().promise,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    port: 0,
  });
  const large = asset({ SHA256: "0".repeat(64), Size: 1024 * 1024 });
  try {
    for (const server of [midway, mute]) {
      const errors: unknown[] = [];
      const loop = updateLoopOf(
        {
          isIdle: () => true,
          onError: (error) => {
            errors.push(error);
          },
          quit: () => {
            throw new Error("nothing to install");
          },
        },
        {
          check: () => Promise.resolve(large),
          download: (wanted) =>
            downloadUpdate(wanted, server.url.href, packages, undefined, 200),
          handoffOf: () => undefined,
        }
      );
      await loop.look();
      await loop.accept(large.Version);
      expect(String(errors[0])).toContain("nothing arrived for 200 ms");
      expect(loop.trayUpdate()).toMatchObject({
        error: UPDATE_DOWNLOAD_ERROR,
        state: "error",
      });
      expect(readdirSync(packages)).toEqual([]);
    }
  } finally {
    rmSync(packages, { force: true, recursive: true });
  }
});

test("windows-update-slow-download: one larger than the feed says stops there and is refused", async () => {
  const packages = mkdtempSync(join(tmpdir(), "life-update-large-"));
  using server = slowServer(3, 1, false);
  try {
    await expect(
      downloadUpdate(
        asset({ SHA256: "0".repeat(64), Size: 1500 }),
        server.url.href,
        packages,
        undefined,
        5000
      )
    ).rejects.toThrow("is not the file the feed names");
    expect(readdirSync(packages)).toEqual([]);
  } finally {
    rmSync(packages, { force: true, recursive: true });
  }
});

/** A feed whose first download goes quiet after one piece, and whose later ones bring all of `bytes`. */
const quietOnceServer = (bytes: string) => {
  let asked = 0;
  return Bun.serve({
    fetch: () => {
      asked += 1;
      return asked > 1
        ? new Response(bytes)
        : new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new Uint8Array(4));
              },
            })
          );
    },
    hostname: "127.0.0.1",
    idleTimeout: 0,
    port: 0,
  });
};

test("windows-update-one-download: checks turned off end the download, and Update again never shares its file", async () => {
  const packages = mkdtempSync(join(tmpdir(), "life-update-again-"));
  const bytes = "a package, made up";
  using server = quietOnceServer(bytes);
  const good = asset({ SHA256: sha256Hex(bytes), Size: bytes.length });
  const partial = join(packages, "download.partial");
  let isOn = true;
  let running = 0;
  let most = 0;
  const ended: string[] = [];
  const errors: unknown[] = [];
  const loop = updateLoopOf(
    {
      isIdle: () => false,
      onError: (error) => {
        errors.push(error);
      },
      quit: () => undefined,
    },
    {
      check: () => Promise.resolve(good),
      download: async (wanted, cancelled) => {
        running += 1;
        most = Math.max(most, running);
        try {
          const file = await downloadUpdate(
            wanted,
            server.url.href,
            packages,
            cancelled
          );
          ended.push("ready");
          return file;
        } catch (error) {
          ended.push("cancelled");
          throw error;
        } finally {
          running -= 1;
        }
      },
      handoffOf: () => undefined,
      phone: {
        arm: () => Promise.resolve(() => false),
        eligible: () => false,
        enabled: () => isOn,
        publish: () => undefined,
        refused: () => undefined,
        result: () => undefined,
        take: () => undefined,
      },
    }
  );
  try {
    await loop.look();
    const first = loop.accept(good.Version);
    while ((statSync(partial, { throwIfNoEntry: false })?.size ?? 0) === 0) {
      await Bun.sleep(5);
    }
    isOn = false;
    loop.heartbeat();
    expect(loop.trayUpdate()).toBeUndefined();
    isOn = true;
    await loop.look();
    // At once, before the first has ended.
    await loop.accept(good.Version);
    await first;
    expect(ended).toEqual(["cancelled", "ready"]);
    expect(most).toBe(1);
    expect(loop.trayUpdate()?.state).toBe("waiting_idle");
    expect(readdirSync(packages)).toEqual([good.FileName]);
    expect(readFileSync(join(packages, good.FileName), "utf-8")).toBe(bytes);
    // He turned checks off: nothing failed.
    expect(errors).toEqual([]);
  } finally {
    rmSync(packages, { force: true, recursive: true });
  }
});

test("windows-update-one-download: only a checked package takes the final name, over an older one and past a crash's partial", async () => {
  const feed = mkdtempSync(join(tmpdir(), "life-update-final-"));
  const packages = join(feed, "packages");
  const bytes = "a package, made up";
  const good = asset({ SHA256: sha256Hex(bytes), Size: bytes.length });
  const final = join(packages, good.FileName);
  try {
    mkdirSync(packages);
    writeFileSync(join(feed, good.FileName), bytes);
    writeFileSync(final, "ready before");
    writeFileSync(join(packages, "download.partial"), "cut short by a crash");
    // Neither a wrong file nor a cancelled download touches what is there.
    await expect(
      downloadUpdate({ ...good, SHA256: "0".repeat(64) }, feed, packages)
    ).rejects.toThrow("is not the file the feed names");
    await expect(
      downloadUpdate(good, feed, packages, AbortSignal.abort())
    ).rejects.toThrow();
    expect(readFileSync(final, "utf-8")).toBe("ready before");
    expect(readdirSync(packages)).toEqual([good.FileName]);
    writeFileSync(join(packages, "download.partial"), "cut short by a crash");
    expect(await downloadUpdate(good, feed, packages)).toBe(final);
    expect(readFileSync(final, "utf-8")).toBe(bytes);
    expect(readdirSync(packages)).toEqual([good.FileName]);
  } finally {
    rmSync(feed, { force: true, recursive: true });
  }
});

test("downloadUpdate refuses unsafe package file names before reading or writing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-update-unsafe-"));
  try {
    for (const badName of [
      "",
      ".",
      "..",
      "../escape.nupkg",
      "a..b.nupkg",
      "sub/LifeApp.nupkg",
      "sub\\LifeApp.nupkg",
      "C:LifeApp.nupkg",
    ]) {
      await expect(
        downloadUpdate(asset({ FileName: badName }), dir, join(dir, "packages"))
      ).rejects.toThrow("unsafe package file name");
    }
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("updateLoopOf deduplicates overlapping look() calls while a check is in flight", async () => {
  let checkCalls = 0;
  let release = () => undefined;
  const loop = updateLoopOf(
    {
      isIdle: () => false,
      quit: () => undefined,
    },
    {
      check: () => {
        checkCalls += 1;
        return new Promise<FeedAsset | undefined>((resolve) => {
          release = () => {
            resolve(undefined);
            return undefined;
          };
        });
      },
      download: () => Promise.resolve("C:\\packages\\unused.nupkg"),
      handoffOf: () => undefined,
    }
  );
  const first = loop.look();
  const second = loop.look();
  expect(checkCalls).toBe(1);
  release();
  await Promise.all([first, second]);
  // After an empty check completes, a later look runs again.
  const third = loop.look();
  expect(checkCalls).toBe(2);
  release();
  await third;
});

test("pr1-case-17-distinct-failed-download-attemptIds: two failed downloads of the same target keep distinct attemptIds", async () => {
  const pkg = asset({ Version: "1.4.0" });
  const published: { attemptId?: string; phase?: string; reason?: string }[] =
    [];
  const recorded: { attemptId: string; phase: string; target?: string }[] = [];
  const loop = updateLoopOf(
    {
      isIdle: () => true,
      onError: () => undefined,
      quit: () => undefined,
    },
    {
      check: () => Promise.resolve(pkg),
      download: () => Promise.reject(new Error("network reset")),
      handoffOf: () => undefined,
      phone: {
        arm: () => Promise.resolve(() => true),
        eligible: () => true,
        enabled: () => true,
        publish: (s: {
          attemptId?: string;
          phase?: string;
          reason?: string;
        }) => {
          published.push(s);
        },
        recordFailure: (r) => {
          recorded.push({
            attemptId: r.attemptId,
            phase: r.phase,
            target: r.target,
          });
        },
        refused: () => undefined,
        result: () => undefined,
        take: () => undefined,
      },
    }
  );
  await loop.look();
  await loop.accept(pkg.Version);
  loop.heartbeat();
  const firstFailed = published.at(-1);
  expect(firstFailed?.phase).toBe("failed");
  const firstId = firstFailed?.attemptId;
  expect(typeof firstId).toBe("string");

  await loop.accept(pkg.Version);
  loop.heartbeat();
  const secondFailed = published.at(-1);
  expect(secondFailed?.phase).toBe("failed");
  const secondId = secondFailed?.attemptId;
  expect(typeof secondId).toBe("string");
  expect(secondId).not.toBe(firstId);
  expect(recorded.map((r) => r.attemptId)).toEqual([
    firstId ?? "",
    secondId ?? "",
  ]);
});

test("pr1-windows-older-updated-preserves-newer-failure: heartbeat passes result.at to clearLastFailure", () => {
  const clearedCalls: (number | undefined)[] = [];
  const olderAt = 1_700_000_000_000;
  const loop = updateLoopOf(
    {
      isIdle: () => true,
      quit: () => undefined,
    },
    {
      check: () => Promise.resolve(undefined),
      download: () => Promise.reject(new Error("unused")),
      handoffOf: () => undefined,
      phone: {
        arm: () => Promise.resolve(() => true),
        clearLastFailure: (_dir, updatedAt) => {
          clearedCalls.push(updatedAt);
        },
        eligible: () => true,
        enabled: () => true,
        publish: () => undefined,
        refused: () => undefined,
        result: () => ({
          at: olderAt,
          attemptId: crypto.randomUUID(),
          dataState: "verified",
          phase: "updated",
          target: "1.3.0",
        }),
        take: () => undefined,
      },
    }
  );
  loop.heartbeat();
  expect(clearedCalls).toEqual([olderAt]);
});

test("once the new version serves, the phone hears updated while the watch goes on, and a check stays unread", () => {
  const published: object[] = [];
  let checksTaken = 0;
  let isServing = false;
  let phase: "checking" | "rolledBack" = "checking";
  const loop = updateLoopOf(
    { isIdle: () => true, quit: () => undefined },
    {
      check: () => Promise.resolve(undefined),
      download: () => Promise.reject(new Error("unused")),
      handoffOf: () => undefined,
      phone: {
        arm: () => Promise.resolve(() => true),
        eligible: () => true,
        enabled: () => true,
        isServing: () => isServing,
        publish: (status) => {
          published.push(status);
        },
        refused: () => undefined,
        result: () => ({
          attemptId: crypto.randomUUID(),
          phase,
          target: "1.3.0",
        }),
        take: () => undefined,
      },
      takeCheck: () => {
        checksTaken += 1;
        return true;
      },
    }
  );
  loop.heartbeat();
  expect(published.at(-1)).toMatchObject({ phase: "checking" });
  isServing = true;
  loop.heartbeat();
  expect(published.at(-1)).toMatchObject({
    capabilities: [],
    phase: "updated",
  });
  expect(checksTaken).toBe(0);
  phase = "rolledBack";
  loop.heartbeat();
  expect(published.at(-1)).toMatchObject({ phase: "rolledBack" });
});

/** A loop with his `updateDownloads` switch, and a package that arrives when the test says. */
const aheadLoop = () => {
  const now = {
    isAheadOn: true,
    isFree: true as boolean | Promise<boolean>,
    offered: asset(),
  };
  const seen = {
    downloads: [] as string[],
    handedOver: [] as string[],
    published: [] as object[],
    removed: [] as string[],
  };
  let arrive = Promise.withResolvers<string>();
  const loop = updateLoopOf(
    {
      isIdle: () => true,
      quit: (handoff) => {
        handoff().catch(() => undefined);
      },
    },
    {
      ahead: {
        enabled: () => now.isAheadOn,
        isFreeNetwork: async () => await now.isFree,
        remove: (file) => {
          seen.removed.push(file);
          return Promise.resolve();
        },
      },
      check: () => Promise.resolve(now.offered),
      download: (a, cancelled) => {
        seen.downloads.push(a.Version);
        arrive = Promise.withResolvers<string>();
        cancelled.addEventListener("abort", () =>
          arrive.reject(new Error("cancelled"))
        );
        return arrive.promise;
      },
      handoffOf: (file) => () => {
        seen.handedOver.push(file);
        return Promise.resolve();
      },
      phone: {
        arm: () => Promise.resolve(() => true),
        eligible: () => true,
        enabled: () => true,
        publish: (status) => {
          seen.published.push(status);
        },
        refused: () => undefined,
        result: () => undefined,
        take: () => undefined,
      },
    }
  );
  return {
    ...loop,
    fail: () => arrive.reject(new Error("no connection")),
    land: (file: string) => arrive.resolve(file),
    now,
    seen,
  };
};

test("windows-update-ahead: the switch downloads the offer once, says so, and installs only on his choice", async () => {
  const loop = aheadLoop();
  loop.now.isAheadOn = false;
  await loop.look();
  loop.heartbeat();
  await Bun.sleep(5);
  expect(loop.seen.downloads).toEqual([]);

  loop.now.isAheadOn = true;
  loop.heartbeat();
  loop.heartbeat();
  await Bun.sleep(5);
  expect(loop.seen.downloads).toEqual(["0.2.0"]);
  expect(loop.trayUpdate()?.state).toBe("available");
  expect(loop.isActive()).toBe(false);
  expect(loop.seen.published.at(-1)).not.toHaveProperty("downloaded");

  loop.land("LifeApp-0.2.0-full.nupkg");
  await Bun.sleep(5);
  loop.heartbeat();
  loop.tick();
  expect(loop.seen.published.at(-1)).toMatchObject({
    downloaded: true,
    phase: "available",
  });
  expect(loop.seen.handedOver).toEqual([]);

  // The accept goes through the same check of the file, then on to the installer.
  const accepted = loop.accept("0.2.0");
  await Bun.sleep(5);
  expect(loop.seen.downloads).toEqual(["0.2.0", "0.2.0"]);
  loop.land("LifeApp-0.2.0-full.nupkg");
  await accepted;
  await Bun.sleep(5);
  expect(loop.seen.handedOver).toEqual(["LifeApp-0.2.0-full.nupkg"]);
});

test("windows-update-ahead: an accept while it still downloads waits for it, and a failure rests an hour", async () => {
  const loop = aheadLoop();
  await loop.look();
  await Bun.sleep(5);
  const accepted = loop.accept("0.2.0");
  await Bun.sleep(5);
  expect(loop.seen.downloads).toEqual(["0.2.0"]);
  loop.land("one.nupkg");
  await Bun.sleep(5);
  expect(loop.seen.downloads).toEqual(["0.2.0", "0.2.0"]);
  loop.land("one.nupkg");
  await accepted;

  const failing = aheadLoop();
  await failing.look();
  await Bun.sleep(5);
  failing.fail();
  await Bun.sleep(5);
  failing.heartbeat();
  await Bun.sleep(5);
  expect(failing.seen.downloads).toEqual(["0.2.0"]);
  expect(failing.trayUpdate()?.state).toBe("available");
});

test("windows-update-ahead: an accept never waits for Windows to say what the network costs", async () => {
  const loop = aheadLoop();
  const cost = Promise.withResolvers<boolean>();
  loop.now.isFree = cost.promise;
  await loop.look();
  const accepted = loop.accept("0.2.0");
  await Bun.sleep(5);
  expect(loop.seen.downloads).toEqual(["0.2.0"]);
  cost.resolve(true);
  await Bun.sleep(5);
  expect(loop.seen.downloads).toEqual(["0.2.0"]);
  loop.land("one.nupkg");
  await accepted;
  await Bun.sleep(5);
  expect(loop.seen.handedOver).toEqual(["one.nupkg"]);
});

test("windows-update-ahead: a late word on the network starts nothing once his own try ended", async () => {
  const loop = aheadLoop();
  const cost = Promise.withResolvers<boolean>();
  loop.now.isFree = cost.promise;
  await loop.look();
  const accepted = loop.accept("0.2.0");
  await Bun.sleep(5);
  loop.fail();
  await accepted;
  expect(loop.trayUpdate()?.state).toBe("error");
  cost.resolve(true);
  await Bun.sleep(5);
  expect(loop.seen.downloads).toEqual(["0.2.0"]);
});

test("windows-update-ahead: a late word on the network starts nothing once the switch is off", async () => {
  const loop = aheadLoop();
  const cost = Promise.withResolvers<boolean>();
  loop.now.isFree = cost.promise;
  await loop.look();
  loop.now.isAheadOn = false;
  cost.resolve(true);
  await Bun.sleep(5);
  expect(loop.seen.downloads).toEqual([]);
});

test("windows-update-ahead: only a limited plan, roaming or no answer counts as a limited network", () => {
  for (const answer of ["Unrestricted False\r\n", "Unknown False\r\n"]) {
    expect(isFreeCost(answer)).toBe(true);
  }
  for (const answer of [
    "Fixed False",
    "Variable False",
    "Unrestricted True",
    "Unknown True",
    " ",
    "",
  ]) {
    expect(isFreeCost(answer)).toBe(false);
  }
});

test("windows-update-ahead: a limited network waits, and switching off or a newer release removes the package", async () => {
  const limited = aheadLoop();
  limited.now.isFree = false;
  await limited.look();
  await Bun.sleep(5);
  expect(limited.seen.downloads).toEqual([]);

  const loop = aheadLoop();
  await loop.look();
  await Bun.sleep(5);
  loop.land("old.nupkg");
  await Bun.sleep(5);
  loop.now.offered = asset({
    FileName: "LifeApp-0.3.0-full.nupkg",
    SHA256: "b".repeat(64),
    Version: "0.3.0",
  });
  await loop.look();
  await Bun.sleep(5);
  expect(loop.seen.removed).toEqual(["old.nupkg"]);
  expect(loop.seen.downloads).toEqual(["0.2.0", "0.3.0"]);
  loop.land("new.nupkg");
  await Bun.sleep(5);
  loop.now.isAheadOn = false;
  loop.heartbeat();
  expect(loop.seen.removed).toEqual(["old.nupkg", "new.nupkg"]);
  loop.heartbeat();
  expect(loop.seen.published.at(-1)).not.toHaveProperty("downloaded");
});

test("windows-update-ahead: a package already there is checked again, and only the right one saves a download", async () => {
  const feed = mkdtempSync(join(tmpdir(), "life-update-there-"));
  const packages = join(feed, "packages");
  const bytes = "a package, made up";
  const good = asset({ SHA256: sha256Hex(bytes), Size: bytes.length });
  try {
    mkdirSync(packages);
    // Nothing to copy from the feed: the package there is all there is.
    writeFileSync(join(packages, good.FileName), bytes);
    expect(await downloadUpdate(good, feed, packages)).toBe(
      join(packages, good.FileName)
    );
    writeFileSync(join(packages, good.FileName), "b package, made up");
    await expect(downloadUpdate(good, feed, packages)).rejects.toThrow();
  } finally {
    rmSync(feed, { force: true, recursive: true });
  }
});
