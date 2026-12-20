import { expect, test } from "bun:test";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { execOk } from "@life/server/src/core/proc";

import { withScratchDir } from "../shared/script-cli";
import {
  detachDmg,
  parseHdiutilMountPoint,
  verifyDmgVolumeLayout,
} from "./check-mac-dmg";

test("parseHdiutilMountPoint extracts mount-point from hdiutil plist and rejects missing entries", () => {
  const sample = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>system-entities</key>
  <array>
    <dict>
      <key>dev-entry</key>
      <string>/dev/disk9s1</string>
      <key>mount-point</key>
      <string>/Volumes/Life 0.15.0</string>
    </dict>
  </array>
</dict>
</plist>`;
  expect(parseHdiutilMountPoint(sample)).toBe("/Volumes/Life 0.15.0");
  expect(() => parseHdiutilMountPoint("<plist><dict/></plist>")).toThrow(
    /no mount-point/u
  );
});

test("verifyDmgVolumeLayout checks Life.app and /Applications symlink target", async () => {
  await withScratchDir("dmg-layout-test-", (dir) => {
    expect(() => verifyDmgVolumeLayout(dir)).toThrow(/no Life\.app/u);

    mkdirSync(join(dir, "Life.app"));
    expect(() => verifyDmgVolumeLayout(dir)).toThrow(
      /no Applications symlink/u
    );

    symlinkSync("/tmp", join(dir, "Applications"));
    expect(() => verifyDmgVolumeLayout(dir)).toThrow(
      /expected \/Applications/u
    );
  });

  await withScratchDir("dmg-layout-valid-", (dir) => {
    mkdirSync(join(dir, "Life.app"));
    symlinkSync("/Applications", join(dir, "Applications"));
    const result = verifyDmgVolumeLayout(dir);
    expect(result.applicationsTarget).toBe("/Applications");
    expect(result.appPath).toBe(join(dir, "Life.app"));
  });
});

if (process.platform === "darwin") {
  test("real synthetic macOS DMG mounts read-only, validates layout, and detaches cleanly", async () => {
    await withScratchDir("dmg-roundtrip-", async (dir) => {
      const stage = join(dir, "stage");
      mkdirSync(join(stage, "Life.app"), { recursive: true });
      symlinkSync("/Applications", join(stage, "Applications"));
      const dmg = join(dir, "SyntheticLife.dmg");

      await execOk([
        "hdiutil",
        "create",
        "-volname",
        "SyntheticLife",
        "-srcfolder",
        stage,
        "-ov",
        "-format",
        "UDZO",
        dmg,
      ]);

      const plist = await execOk([
        "hdiutil",
        "attach",
        "-nobrowse",
        "-readonly",
        "-plist",
        dmg,
      ]);
      const mount = parseHdiutilMountPoint(plist);
      try {
        const layout = verifyDmgVolumeLayout(mount);
        expect(layout.applicationsTarget).toBe("/Applications");
        expect(existsSync(layout.appPath)).toBe(true);
      } finally {
        await detachDmg(mount);
      }
      expect(existsSync(mount)).toBe(false);
    });
  }, 30_000);
}
