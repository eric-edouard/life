import { existsSync, readFileSync } from "node:fs";

import { isOn } from "../../core/outputs";
import { SECRETS } from "../../core/secret";
import { expand, settings } from "../../core/settings";
import { hostPlatform } from "./host-platform";

/**
 * Life's `backup` setting as voice needs it, its password read the way restic reads it: from Life's key file for a
 * setting made since (`passwordOf`), else from the command an older one stored (`sh` prints it, so the Mac only). None
 * when no backup is set, or when the password can't be read.
 */
export async function readBackupTarget() {
  const { password: command, repository } = settings().backup ?? {};
  return repository !== undefined && isOn("backup")
    ? await readBackupPassword(command).then((password) =>
        password !== undefined && password !== ""
          ? { password, repository: expand(repository) }
          : undefined
      )
    : undefined;
}

/** The password itself: the key's file (none where it isn't there), or the stored command's output (none where there is no `sh`). */
async function readBackupPassword(
  command?: string
): Promise<string | undefined> {
  if (!(typeof command === "string" && command.length > 0)) {
    if (!existsSync(SECRETS.backupKey)) {
      return undefined;
    }
    const key = readFileSync(SECRETS.backupKey, { encoding: "utf8" });
    return key.trim() || undefined;
  }
  return await hostPlatform.readBackupPassword(command);
}
