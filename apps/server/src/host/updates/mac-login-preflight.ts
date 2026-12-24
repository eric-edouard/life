import { existsSync } from "node:fs";

import { exec } from "../../core/proc";

// The macOS authorization database survives an app replacement. Check it before
// the update crosses the rollback boundary, including when files are missing.
export async function checkMacLoginMigration(
  readRight = async () => {
    const result = await exec(
      [
        "/usr/bin/security",
        "authorizationdb",
        "read",
        "system.login.screensaver",
      ],
      { timeout: 5000 }
    );
    return result.code === 0 ? result.stdout : null;
  },
  exists: (file: string) => boolean = existsSync
) {
  const right = await readRight();
  if (right === null || !right.includes("<dict>")) {
    throw new Error(
      "Life couldn’t verify the Mac lock screen. Try the update again."
    );
  }
  if (
    right.includes("<string>app.life.unlock</string>") ||
    [
      "/Library/Security/SecurityAgentPlugins/LifeUnlock.bundle",
      "/Library/PrivilegedHelperTools/app.life.unlock",
      "/etc/sudoers.d/life-unlock",
      "/var/db/LifeUnlock",
    ].some(exists)
  ) {
    throw new Error(
      "Your Mac’s lock screen needs attention before updating. Keep this Mac secure and contact Life support. Don’t delete system files."
    );
  }
}
