import { join } from "node:path";

import { HOUR } from "../../core/clock";
import { readJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";

// How the last backup went (`../backups/backup.ts` writes it), and what is wrong with one that is on: the one rule every
// screen reads (the overview, the setup steps, the computer's own step).

export const BACKUP_STATUS = join(LIFE_STATE_DIR, "backup.json");

/** The last good snapshot (when, its size, its id) and what went wrong in the last run. */
export interface BackupStatus {
  bytes?: number;
  error?: string;
  okAt?: string;
  /** A project's files the last staging left out (the manifest's `projectFilesLeftOut`): a warning, never a failure. */
  projectFilesLeftOut?: string[];
  snapshot?: string;
  verifiedAt?: string;
  /** Stable host id (`readOrCreateHostId`) of the computer that verified `verifiedSnapshot`. */
  verifiedHostId?: string;
  verifiedSnapshot?: string;
  verifyError?: string;
}

export const readBackup = (read: typeof readJson = readJson) =>
  read<BackupStatus>(BACKUP_STATUS);

/** One runs each night: a last copy older than this is late. */
const LATE_MS = 48 * HOUR;
const FULL = /no space left|disk is full|disk full|enospc/i;
const GONE =
  /no such file|not mounted|does not exist|unable to open config|enoent|can't be reached/i;

/** How `runBackup` words a failed check in the run's error. It comes last, so an error that starts so has nothing else. */
const CHECK = "restic check ";

/** `unfinished`: another failure, or one before the copy reached the backup's disk (`withStagedBackup`), of which it says nothing. */
export type BackupProblem =
  | "full"
  | "gone"
  | "late"
  | "unchecked"
  | "unfinished";

/** Undefined: nothing wrong is known. Pure. */
export function backupProblemOf(
  last: { error?: string; okAt?: string; verifyError?: string },
  now: Date
): BackupProblem | undefined {
  const { error, okAt, verifyError } = last;
  if (error !== undefined) {
    if (error.startsWith("staging: ")) {
      return "unfinished";
    }
    if (error.startsWith(CHECK)) {
      return "unchecked";
    }
    return FULL.test(error) ? "full" : GONE.test(error) ? "gone" : "unfinished";
  }
  if (okAt === undefined) {
    return undefined;
  }
  if (now.getTime() - Date.parse(okAt) > LATE_MS) {
    return "late";
  }
  return verifyError === undefined ? undefined : "unchecked";
}
