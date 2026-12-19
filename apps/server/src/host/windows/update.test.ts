import { expect, spyOn, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Of } from "../../core/hash";
import type { FeedAsset } from "./update";
import {
  applyUpdate,
  downloadUpdate,
  isNewerVersion,
  newestUpdateOf,
  readFeed,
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

test("the update is the newest Full package above this one, a Delta never", () => {
  const assets = [
    asset({ Version: "0.1.0" }),
    asset({
      FileName: "LifeApp-0.3.0-delta.nupkg",
      Type: "Delta",
      Version: "0.3.0",
    }),
    asset({ FileName: "LifeApp-0.2.0-full.nupkg", Version: "0.2.0" }),
    asset({ FileName: "LifeApp-0.2.5-full.nupkg", Version: "0.2.5" }),
  ];
  expect(newestUpdateOf("0.1.0", assets)?.Version).toBe("0.2.5");
  // Nothing newer: no update.
  expect(newestUpdateOf("0.3.0", assets)).toBeUndefined();
  expect(newestUpdateOf("0.1.0", [])).toBeUndefined();
});

test("the feed and its package are read from a local folder, the sha256 and size checked", async () => {
  const feed = mkdtempSync(join(tmpdir(), "life-feed-"));
  const packages = join(feed, "packages");
  const bytes = "a package, made up";
  const file = join(feed, "LifeApp-0.2.0-full.nupkg");
  try {
    writeFileSync(file, bytes);
    const sum = await sha256Of(file);
    const good = asset({ SHA256: sum, Size: statSync(file).size });
    writeFileSync(
      join(feed, "releases.win.json"),
      JSON.stringify({ Assets: [good, asset({ PackageId: "Other" })] })
    );
    // Another package id is not Life's.
    expect(await readFeed(feed)).toEqual([good]);
    expect(newestUpdateOf("0.1.0", await readFeed(feed))?.FileName).toBe(
      good.FileName
    );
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

test("an update lands only at an idle minute, handed to Quit to run once the children stop", async () => {
  let isIdle = false;
  const handoffs: (() => Promise<void>)[] = [];
  const applied: string[] = [];
  const packageFile = "C:\\packages\\LifeApp-0.2.0-full.nupkg";
  const loop = updateLoopOf(
    {
      isIdle: () => isIdle,
      quit: (handoff) => {
        handoffs.push(handoff);
      },
    },
    {
      handoffOf: (file) => () => {
        applied.push(file);
        return Promise.resolve();
      },
      look: () => Promise.resolve(packageFile),
    }
  );
  // The start's own look: a package waits.
  await loop.look();
  // Setup not done or a nightly running: a tick neither hands off nor quits.
  loop.tick();
  loop.tick();
  expect(handoffs).toHaveLength(0);
  // Idle: the supervisor quits, and Update.exe gets the package only when Quit runs the hand-off.
  isIdle = true;
  loop.tick();
  expect([handoffs.length, applied]).toEqual([1, []]);
  await handoffs[0]?.();
  expect(applied).toEqual([packageFile]);
  // Handed off once: nothing left to land.
  loop.tick();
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
      handoffOf: () => undefined,
      look: () => Promise.resolve("C:\\packages\\LifeApp-0.2.0-full.nupkg"),
    }
  );
  await loop.look();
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
        new Response(JSON.stringify({ Assets: [good] }), { status: 200 })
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
  let lookCalls = 0;
  let release = () => undefined;
  const loop = updateLoopOf(
    {
      isIdle: () => false,
      quit: () => undefined,
    },
    {
      handoffOf: () => undefined,
      look: () => {
        lookCalls += 1;
        return new Promise<string | undefined>((resolve) => {
          release = () => {
            resolve(undefined);
            return undefined;
          };
        });
      },
    }
  );
  const first = loop.look();
  const second = loop.look();
  expect(lookCalls).toBe(1);
  release();
  await Promise.all([first, second]);
  // After an empty check completes, a later look runs again.
  const third = loop.look();
  expect(lookCalls).toBe(2);
  release();
  await third;
});
