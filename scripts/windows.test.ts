import { expect, test } from "bun:test";
import { vpkArgs } from "./windows";

test("vpk packs the app under Velopack's package id, into the win channel's feed", () => {
  const args = vpkArgs({
    icon: "/b/life.ico",
    outDir: "/b/releases",
    packDir: "/b/app",
    version: "1.2.3",
  });
  expect(args).toEqual([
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
  ]);
  // Never the id `Life`: Velopack's uninstall deletes `%LOCALAPPDATA%\<id>`, which holds his data.
  expect(args[args.indexOf("--packId") + 1]).toBe("LifeApp");
});
