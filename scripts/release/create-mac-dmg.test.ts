import { expect, test } from "bun:test";
import { mkdir, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { MIN } from "@life/server/src/core/clock";
import { execOk } from "@life/server/src/core/proc";

import { withScratchDir } from "../shared/script-cli";
import { detachDmg, parseHdiutilMountPoint } from "./check-mac-dmg";
import { createMacDmg } from "./create-mac-dmg";
import { finderLayout } from "./finder-layout";

test.skipIf(process.platform !== "darwin")(
  "Finder guide survives conversion and rejects a moved icon or missing art",
  async () => {
    await withScratchDir("life-guide-", async (dir) => {
      const stage = join(dir, "stage");
      const dmg = join(dir, "test.dmg");
      await mkdir(join(stage, "Life.app"), { recursive: true });
      await symlink("/Applications", join(stage, "Applications"));
      await createMacDmg(stage, dmg);
      const mount = parseHdiutilMountPoint(
        await execOk(
          [
            "hdiutil",
            "attach",
            "-nobrowse",
            "-noautoopen",
            "-plist",
            "-shadow",
            join(dir, "changes.shadow"),
            dmg,
          ],
          { timeout: MIN }
        )
      );
      try {
        const store = join(mount, ".DS_Store");
        const bytes = await readFile(store);
        // Finder encodes Iloc as two big-endian coordinates followed by padding.
        const offset = bytes.indexOf(
          Buffer.from("000000aa000000feffffffffffff0000", "hex")
        );
        expect(offset).toBeGreaterThan(0);
        bytes.writeUInt32BE(510, offset);
        await writeFile(store, bytes);
        await expect(finderLayout("check", mount)).rejects.toThrow(
          "Wrong Finder position for Life.app"
        );
        const art = join(mount, ".background", "installer.tiff");
        await writeFile(art, "broken");
        await expect(finderLayout("check", mount)).rejects.toThrow(
          "Unexpected installer artwork"
        );
        await unlink(art);
        await expect(finderLayout("check", mount)).rejects.toThrow(
          "FileNotFoundError"
        );
      } finally {
        await detachDmg(mount);
      }
    });
  },
  2 * MIN
);
