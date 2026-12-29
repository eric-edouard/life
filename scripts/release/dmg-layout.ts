import { existsSync, lstatSync, readlinkSync } from "node:fs";
import { join } from "node:path";

import { execOk } from "@life/server/src/core/proc";

export function verifyDmgVolumeLayout(mountDir: string): {
  appPath: string;
  applicationsTarget: string;
} {
  const appPath = join(mountDir, "Life.app");
  if (!existsSync(appPath)) {
    throw new Error(`mounted DMG at ${mountDir} has no Life.app`);
  }
  const appsLink = join(mountDir, "Applications");
  if (!existsSync(appsLink) && !lstatSafe(appsLink)) {
    throw new Error(`mounted DMG at ${mountDir} has no Applications symlink`);
  }
  const stat = lstatSync(appsLink);
  if (!stat.isSymbolicLink()) {
    throw new Error(`mounted DMG Applications entry is not a symlink`);
  }
  const target = readlinkSync(appsLink);
  if (target !== "/Applications") {
    throw new Error(
      `mounted DMG Applications symlink points to ${target}, expected /Applications`
    );
  }
  return { appPath, applicationsTarget: target };
}

function lstatSafe(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Detaches a mounted DMG volume cleanly, falling back to `-force` if Finder/Spotlight briefly holds it. */
export async function detachDmg(mountDir: string): Promise<void> {
  try {
    await execOk(["hdiutil", "detach", mountDir]);
  } catch {
    await execOk(["hdiutil", "detach", "-force", mountDir]);
  }
}
