import { test, expect } from "bun:test";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { withScratchDir } from "../shared/script-cli";
import { createMacDmg } from "./create-mac-dmg";
import { finderLayout } from "./finder-layout";

test.skipIf(process.platform !== "darwin")(
  "Finder guide survives image conversion and rejects missing artwork",
  async () => {
    await withScratchDir("life-guide-", async (dir) => {
      const stage = join(dir, "stage");
      await mkdir(join(stage, "Life.app"), { recursive: true });
      await symlink("/Applications", join(stage, "Applications"));
      await createMacDmg(stage, join(dir, "test.dmg"));
      await writeFile(join(stage, ".background", "installer.tiff"), "broken");
      await expect(finderLayout("check", stage)).rejects.toThrow(
        "Unexpected installer artwork"
      );
    });
  },
  120000
);
