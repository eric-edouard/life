import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { isOn } from "../../core/outputs";
import { MACHINE_DIR } from "../../core/platform";
import { SECRETS } from "../../core/secret";
import { expand, settings } from "../../core/settings";
import { hostPlatform } from "./host-platform";

/** There from the moment a key is minted until he says he saved it (`saidKeySaved`). On this computer only: no export or
 * restore carries it, and a backup made before it, or a key he typed back in, never asks. */
export const KEY_UNSAVED = join(MACHINE_DIR, "backup-key-unsaved");

/** Whether the recovery key was minted here and nobody has said it is kept elsewhere, with or without a backup. */
export const isRecoveryKeyUnconfirmed = (): boolean =>
  existsSync(KEY_UNSAVED) && existsSync(SECRETS.backupKey);

/** Whether setup must show that key again: only a backup needs it kept before he goes on. */
export const isBackupKeyUnsaved = (): boolean =>
  settings().backup?.repository !== undefined && isRecoveryKeyUnconfirmed();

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
