import { expect, test } from "bun:test";
import { vpkArgs } from "./windows";

const args = {
  icon: "/b/life.ico",
  outDir: "/b/releases",
  packDir: "/b/app",
  version: "1.2.3",
};

const packed = [
  "pack",
  "--packId",
  "LifeApp",
  "--packVersion",
  "1.2.3",
  "--packDir",
  "/b/app",
  "--mainExe",
  "life.exe",
  "--packTitle",
  "Life",
  "--icon",
  "/b/life.ico",
  "--outputDir",
  "/b/releases",
  "--channel",
  "win",
  "--skipVeloAppCheck",
  "--shortcuts",
  "StartMenuRoot",
];

test("vpk packs the app under Velopack's package id, into the win channel's feed", () => {
  const packedOnWindows = vpkArgs({ ...args, platform: "win32" });
  expect(packedOnWindows).toEqual(packed);
  // Never the id `Life`: Velopack's uninstall deletes `%LOCALAPPDATA%\<id>`, which holds his data.
  expect(packedOnWindows[packedOnWindows.indexOf("--packId") + 1]).toBe(
    "LifeApp"
  );
});

// vpk packs for its own host unless told otherwise: on the Mac it would pack macOS.
test("vpk packs for Windows when the build runs on another system", () => {
  expect(vpkArgs({ ...args, platform: "darwin" })).toEqual([
    "[win]",
    ...packed,
  ]);
});
