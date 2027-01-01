import { mkdtemp, realpath, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HOUR } from "@life/server/src/core/clock";
import { execOk } from "@life/server/src/core/proc";

import { withScratchDir } from "../shared/script-cli";
import { detachDmg, verifyDmgVolumeLayout } from "./dmg-layout";
import { finderLayout, stageFinderArt } from "./finder-layout";

const image = (...args: string[]) =>
  execOk(["hdiutil", ...args], { timeout: HOUR });

export async function createMacDmg(stage: string, dmg: string) {
  await stageFinderArt(stage);
  await withScratchDir("life-image-", async (dir) => {
    const writable = join(dir, "layout.dmg");
    await image(
      "create",
      "-volname",
      "Life",
      "-fs",
      "HFS+",
      "-srcfolder",
      stage,
      "-format",
      "UDRW",
      writable
    );
    for (const mode of ["write", "check"] as const) {
      // Never recursively clean a mount if even forced detach fails.
      const mount = await mkdtemp(
        join(await realpath(tmpdir()), "life-volume-")
      );
      const writing = mode === "write";
      try {
        await image(
          "attach",
          "-nobrowse",
          "-noautoopen",
          "-mountpoint",
          mount,
          writing ? "-readwrite" : "-readonly",
          writing ? writable : dmg
        );
        try {
          verifyDmgVolumeLayout(mount);
          await finderLayout(mode, mount);
        } finally {
          await detachDmg(mount);
        }
      } finally {
        await rmdir(mount);
      }
      if (writing) {
        await image("convert", writable, "-format", "ULMO", "-o", dmg);
      }
    }
  });
}

/**
 * Makes the DMG unless `macOnly` (`LIFE_MAC_ONLY`) is exactly "true". The owner's own Mac takes the zip, and nobody gets
 * that build's DMG: eight minutes of his wait, mostly Apple's.
 */
export async function makeDmgUnlessMacOnly(
  macOnly: string | undefined,
  make: () => Promise<void>
): Promise<boolean> {
  if (macOnly === "true") {
    return false;
  }
  await make();
  return true;
}
