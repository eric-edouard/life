import { closeSync, openSync } from "node:fs";

/** `why`, unless this process can open `path` (macOS refuses a protected file without Full Disk Access). */
export function unreadable(path: string, why: string) {
  try {
    closeSync(openSync(path, "r"));
  } catch {
    return why;
  }
}
export const FULL_DISK = "Full Disk Access for Life";
