import { closeSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Every folder of his home Life reads that only Full Disk Access opens (Mail and its accounts, the phone's calls,
 * Biome, the other apps' group containers, Messages): without it a touch of one (a stat, a listing, an open) fails,
 * or stops the process on the system's prompt. Not AddressBook, which Contacts' own permission opens. The real
 * home's, never `HOME`: a test's made-up home is not guarded.
 */
const GUARDED_FOLDERS = [
  "Accounts",
  "Application Support/CallHistoryDB",
  "Biome",
  "Group Containers",
  "Mail",
  "Messages",
].map((folder) => join(homedir(), "Library", folder));

/** `why`, unless this process can open `path` (macOS refuses a protected file without Full Disk Access). */
export function unreadable(
  path: string,
  why: string,
  absent = why
): string | undefined {
  try {
    closeSync(openSync(path, "r"));
  } catch (error) {
    return typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
      ? absent
      : why;
  }
  return undefined;
}

/** True only when opening `path` fails specifically with `ENOENT` (distinguishes absent store from FDA refusal). */
export function isFileAbsent(path: string): boolean {
  try {
    closeSync(openSync(path, "r"));
    return false;
  } catch (error) {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    );
  }
}
export const FULL_DISK = "Full Disk Access for Life";

/** A file only Full Disk Access opens: the system's privacy database, on every Mac (the user's own is gone on macOS 27). */
export const TCC_DB = "/Library/Application Support/com.apple.TCC/TCC.db";

/** The error of a read Full Disk Access would open, naming `what` it could not read. */
export const fullDiskErrorOf = (what: string): Error =>
  new Error(`${what} is not readable: Life needs Full Disk Access`);

/** False means permission denied. A failed check gives no advice and never opens a guarded store. */
export function readFullDiskGrant(
  probe: () => void = () => closeSync(openSync(TCC_DB, "r"))
): boolean | null {
  try {
    probe();
    return true;
  } catch (error) {
    // Only permission errors establish a refusal. A missing probe or an I/O failure proves nothing.
    return typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error.code === "EACCES" || error.code === "EPERM")
      ? false
      : null;
  }
}

/** Only protected folders require this grant. */
export function readFullDiskAccessFor(
  path: string,
  guarded: readonly string[] = GUARDED_FOLDERS,
  probe = TCC_DB
): boolean | null {
  if (!guarded.some((g) => path === g || path.startsWith(`${g}/`))) return true;
  return readFullDiskGrant(() => closeSync(openSync(probe, "r")));
}

/** A store can be touched only after a positive check. */
export const hasFullDiskAccessFor = (
  path: string,
  guarded?: readonly string[],
  probe?: string
): boolean => readFullDiskAccessFor(path, guarded, probe) === true;
