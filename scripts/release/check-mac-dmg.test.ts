import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { execOk } from "@life/server/src/core/proc";

import { macBundleEnvOf } from "../e2e/packaged-onboarding";
import { withScratchDir } from "../shared/script-cli";
import {
  checkAppLaunchAlive,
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

  test("macBundleEnvOf enforces Contents/Resources/life, prepends bundled tools, and rejects broken bundled git", async () => {
    await withScratchDir("mac-bundle-env-", (dir) => {
      const app = join(dir, "Life.app");
      const helpers = join(app, "Contents", "Helpers");
      const toolsBin = join(helpers, "tools", "bin");
      const resources = join(app, "Contents", "Resources");
      const resourcesLife = join(resources, "life");
      mkdirSync(toolsBin, { recursive: true });
      mkdirSync(resourcesLife, { recursive: true });

      const helperBin = join(helpers, "life");
      writeFileSync(helperBin, "#!/bin/sh\nexit 0\n");
      writeFileSync(join(toolsBin, "gog"), "#!/bin/sh\nexit 0\n");
      writeFileSync(join(helpers, "uv"), "#!/bin/sh\nexit 0\n");
      writeFileSync(join(helpers, "restic"), "#!/bin/sh\nexit 0\n");

      // Wrong LIFE_CODE_DIR (`Contents/Resources` instead of `Contents/Resources/life`) must fail.
      expect(() =>
        macBundleEnvOf([helperBin], "/usr/bin:/bin", resources)
      ).toThrow(/Contents\/Resources\/life/u);

      // Missing bundled git must fail rather than silently falling back to `/usr/bin/git`.
      expect(() =>
        macBundleEnvOf([helperBin], "/usr/bin:/bin", resourcesLife)
      ).toThrow(/missing required entry/u);

      // Broken bundled git must fail.
      const gitBin = join(toolsBin, "git");
      writeFileSync(gitBin, "#!/bin/sh\necho broken >&2\nexit 127\n");
      chmodSync(gitBin, 0o755);
      expect(() =>
        macBundleEnvOf([helperBin], "/usr/bin:/bin", resourcesLife)
      ).toThrow(/bundled git.*failed/u);

      // Working bundled git succeeds and matches Helper.swift environment layout.
      writeFileSync(gitBin, "#!/bin/sh\necho 'git version 2.56.1'\n");
      chmodSync(gitBin, 0o755);
      const env = macBundleEnvOf([helperBin], "/usr/bin:/bin", resourcesLife);
      expect(env.LIFE_CODE_DIR).toBe(resourcesLife);
      expect(env.GIT_TEMPLATE_DIR).toBe("");
      expect(env.PATH?.startsWith(`${toolsBin}:${helpers}:`)).toBe(true);
    });
  });

  test("checkAppLaunchAlive terminates descendants holding stderr on both normal finish and early exit", async () => {
    const isPidAlive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };

    // Case 1: app stays alive for the smoke window while spawning a TERM-ignoring descendant holding stderr open.
    await withScratchDir("dmg-launch-alive-", async (dir) => {
      const app = join(dir, "Life.app");
      const bin = join(app, "Contents", "MacOS", "Life");
      const pidFile = join(dir, "child.pid");
      mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
      mkdirSync(join(app, "Contents", "Resources", "life"), {
        recursive: true,
      });
      writeFileSync(
        bin,
        `#!/bin/sh\n(trap '' TERM; sleep 60) &\necho $! > "${pidFile}"\nsleep 60\n`
      );
      chmodSync(bin, 0o755);

      await checkAppLaunchAlive(app, 1);
      const childPid = Number.parseInt(
        readFileSync(pidFile, "utf-8").trim(),
        10
      );
      expect(Number.isFinite(childPid)).toBe(true);
      expect(isPidAlive(childPid)).toBe(false);
    });

    // Case 2: app exits early while a descendant still holds stderr open — must fail fast and kill the descendant.
    await withScratchDir("dmg-launch-early-", async (dir) => {
      const app = join(dir, "Life.app");
      const bin = join(app, "Contents", "MacOS", "Life");
      const pidFile = join(dir, "child.pid");
      mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
      mkdirSync(join(app, "Contents", "Resources", "life"), {
        recursive: true,
      });
      writeFileSync(
        bin,
        `#!/bin/sh\n(trap '' TERM; sleep 60) &\necho $! > "${pidFile}"\necho "fatal boot error" >&2\nexit 2\n`
      );
      chmodSync(bin, 0o755);

      let caughtMessage = "";
      try {
        await checkAppLaunchAlive(app, 5);
      } catch (error) {
        caughtMessage = error instanceof Error ? error.message : String(error);
      }
      expect(caughtMessage).toMatch(/exited early.*code 2/u);
      const childPid = Number.parseInt(
        readFileSync(pidFile, "utf-8").trim(),
        10
      );
      expect(Number.isFinite(childPid)).toBe(true);
      expect(isPidAlive(childPid)).toBe(false);
    });
  }, 30_000);
}
