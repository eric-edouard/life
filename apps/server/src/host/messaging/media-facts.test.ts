import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseMediaFacts, readMediaFacts } from "./media-facts";

// What a media file says of itself (host/messaging/media-facts.ts), from ffmpeg's report on made-up files.

const report = (duration: string, stream: string, after = "") =>
  `Input #0, mov,mp4,m4a, from 'x.mp4':\n  Duration: ${duration}, start: 0.000000, bitrate: 17 kb/s\n  Stream #0:0[0x1](und): ${stream}\n${after}`;

test("a phone's portrait video is stored on its side: its size is as shown", () => {
  const stream =
    "Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 1920x1080 [SAR 1:1 DAR 16:9], 30 fps (default)";
  expect(parseMediaFacts(report("00:01:02.50", stream))).toEqual({
    durationMs: 62_500,
    height: 1080,
    width: 1920,
  });
  expect(
    parseMediaFacts(
      report(
        "00:01:02.50",
        stream,
        "      Display Matrix: rotation of -90.00 degrees"
      )
    )
  ).toEqual({ durationMs: 62_500, height: 1920, width: 1080 });
});

test("a voice note has a length and no size; a file with no known length has none", () => {
  expect(
    parseMediaFacts(
      report("00:00:07.25", "Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz")
    )
  ).toEqual({ durationMs: 7250 });
  expect(parseMediaFacts(report("N/A", "Audio: opus, 48000 Hz"))).toEqual({});
});

test("a document, a file not on this Mac and one that is no media have no facts", async () => {
  expect(
    await readMediaFacts({ mime: "application/pdf", path: import.meta.path })
  ).toEqual({});
  expect(
    await readMediaFacts({ mime: "video/mp4", path: "/made/up/gone.mp4" })
  ).toEqual({});
  expect(await readMediaFacts({ mime: "audio/ogg" })).toEqual({});
  expect(
    await readMediaFacts({ mime: "image/png", path: import.meta.path })
  ).toEqual({});
});

test("media-probe-once-and-bounded: a file that never answers is tried once, and four files at most are read at once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "media-facts-"));
  const fake = (name: string, body: string) => {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
    return path;
  };
  const file = (name: string) => {
    const path = join(dir, name);
    writeFileSync(path, name);
    return { mime: "video/mp4", path };
  };
  const tries = join(dir, "tries");
  const hangs = fake("hangs", `echo x >> ${tries}\nexec sleep 30`);
  const bad = file("bad.mp4");
  // Two pages at once, then one more.
  expect(
    await Promise.all([
      readMediaFacts(bad, hangs, 1500),
      readMediaFacts(bad, hangs, 1500),
    ])
  ).toEqual([{}, {}]);
  expect(await readMediaFacts(bad, hangs, 1500)).toEqual({});
  expect(readFileSync(tries, "utf8")).toBe("x\n");

  const log = join(dir, "log");
  const slow = fake("slow", `echo + >> ${log}; sleep 0.1; echo - >> ${log}`);
  await Promise.all(
    Array.from({ length: 12 }, (_, i) => readMediaFacts(file(`${i}.mp4`), slow))
  );
  expect(existsSync(log)).toBe(true);
  let running = 0;
  let most = 0;
  for (const mark of readFileSync(log, "utf8").trim().split("\n")) {
    running += mark === "+" ? 1 : -1;
    most = Math.max(most, running);
  }
  expect(most).toBeLessThanOrEqual(4);
  expect(most).toBeGreaterThan(1);
});

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEvgAAAABJRU5ErkJggg==",
  "base64"
);
/** A 256x100 HEIC turned a quarter via `irot`, as an iPhone stores a portrait photo (same fixture as made-pictures.test.ts). */
const TURNED_HEIC = Buffer.from(
  "AAAAJGZ0eXBoZWljAAAAAG1pZjFNaVBybWlhZk1pSEJoZWljAAABwm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAADnBpdG0AAAAAAAEAAAA4aWluZgAAAAAAAgAAABVpbmZlAgAAAAABAABodmMxAAAAABVpbmZlAgAAAQACAABFeGlmAAAAABppcmVmAAAAAAAAAA5jZHNjAAIAAQABAAAA5WlwcnAAAADEaXBjbwAAABNjb2xybmNseAACAAIABoAAAAAMY2xsaQDLAEAAAAAUaXNwZQAAAAAAAAEAAAAAZAAAAAlpcm90AwAAABBwaXhpAAAAAAMICAgAAABwaHZjQwEDcAAAALAAAAAAAB7wAPz9+PgAAAsDoAABABdAAQwB//8DcAAAAwCwAAADAAADAB5wJKEAAQAiQgEBA3AAAAMAsAAAAwAAAwAeoAgIHHz4h7kWVTcCAgYAgKIAAQAJRAHAYXLIRFNkAAAAGWlwbWEAAAAAAAAAAQABBoECAwWGhAAAACxpbG9jAAAAAEQAAAIAAQAAAAEAAAIaAAAATwACAAAAAQAAAfYAAAAkAAAAAW1kYXQAAAAAAAAAgwAAAAZFeGlmAABNTQAqAAAACAABARIAAwAAAAEABgAAAAAAAAAAAEsoAa+Q0RRMRoF8//xkh//4jvsvx3fPsW/Z5gF//8dx8j5VJL/daHC+J0k+bcX85zat/K/kECKxYiR3c+eAGIAKuxbZHebKfgAACZg=",
  "base64"
);

test("heic-rotation-not-misreported: a turned HEIC reports no size instead of a sideways tile, while a PNG keeps its dimensions", async () => {
  const dir = mkdtempSync(join(tmpdir(), "media-facts-heic-"));
  const heicPath = join(dir, "turned.heic");
  const pngPath = join(dir, "dot.png");
  writeFileSync(heicPath, TURNED_HEIC);
  writeFileSync(pngPath, TINY_PNG);
  expect(await readMediaFacts({ mime: "image/heic", path: heicPath })).toEqual(
    {}
  );
  expect(await readMediaFacts({ mime: "image/png", path: pngPath })).toEqual({
    height: 1,
    width: 1,
  });
});
