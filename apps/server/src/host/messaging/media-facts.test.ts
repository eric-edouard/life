import { expect, test } from "bun:test";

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
