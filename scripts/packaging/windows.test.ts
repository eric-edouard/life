import { expect, test } from "bun:test";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resticBinaryPath } from "@life/server/src/core/platform";
import { renameRestic, vpkArgs } from "./windows";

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

// restic's zip unpacks restic_<version>_windows_amd64.exe; the code runs `restic` off tools\bin.
test("restic's unpacked exe becomes restic.exe, whatever its version", async () => {
  const dir = await mkdtemp(join(tmpdir(), "life-windows-"));
  await writeFile(join(dir, "restic_0.19.1_windows_amd64.exe"), "");
  await renameRestic(dir);
  expect(await readdir(dir)).toEqual(["restic.exe"]);
});

test("restic's rename fails loudly when the zip gave none or several exes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "life-windows-"));
  await expect(renameRestic(dir)).rejects.toThrow("expected one restic_*.exe");
  await writeFile(join(dir, "restic_1_windows_amd64.exe"), "");
  await writeFile(join(dir, "restic_2_windows_amd64.exe"), "");
  await expect(renameRestic(dir)).rejects.toThrow("expected one restic_*.exe");
});

test("resticBinaryPath matches packaging layout on Windows and macOS", () => {
  expect(resticBinaryPath("/pkg/app", "win32")).toBe(
    join("/pkg/app", "tools", "bin", "restic.exe")
  );
  expect(resticBinaryPath("/pkg/Helpers", "darwin")).toBe(
    join("/pkg/Helpers", "restic")
  );
});
