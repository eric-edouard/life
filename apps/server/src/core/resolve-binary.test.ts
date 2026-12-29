import { expect, test } from "bun:test";

import { resolveBinary } from "./proc";

test("resolveBinary finds tools in bundled tools/bin and OS fallback dirs when PATH is bare", () => {
  expect(
    resolveBinary("ffmpeg", {
      configured: "/custom/ffmpeg",
      which: () => null,
    })
  ).toBe("/custom/ffmpeg");

  expect(
    resolveBinary("ffmpeg", {
      env: { PATH: "/usr/bin:/bin" },
      execPath: "/Applications/Life.app/Contents/Helpers/life",
      exists: (p) => p === "/opt/homebrew/bin/ffmpeg",
      which: () => null,
      windows: false,
    })
  ).toBe("/opt/homebrew/bin/ffmpeg");

  expect(
    resolveBinary("ffmpeg", {
      env: { PATH: "" },
      execPath: "C:\\Program Files\\Life\\life.exe",
      exists: (p) => p.replaceAll("\\", "/").endsWith("/tools/bin/ffmpeg.exe"),
      which: () => null,
      windows: true,
    })
  ).toEndWith("ffmpeg.exe");

  expect(
    resolveBinary("pdftotext", {
      env: { PATH: "" },
      execPath: "/Applications/Life.app/Contents/Helpers/life",
      exists: () => false,
      which: () => null,
      windows: false,
    })
  ).toBeNull();
});
