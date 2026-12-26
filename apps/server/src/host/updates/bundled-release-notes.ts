import { closeSync, openSync, readSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// Pure, side-effect-free reader for the newly running app's bundled untruncated `release-notes.md`.
// Never touches network; caps read bytes so a corrupt or oversized file can never blow context.

/** Maximum bytes read from a bundled `release-notes.md` (64 KiB). */
export const MAX_BUNDLED_RELEASE_NOTES_BYTES = 64 * 1024;

export interface ReadBundledReleaseNotesOptions {
  /** Override explicit path (defaults to `process.env.LIFE_RELEASE_NOTES_PATH`). */
  envPath?: string;
  /** Override executable path for candidate resolution (defaults to `process.execPath`). */
  execPath?: string;
  /** Override byte cap (defaults to 64 KiB). */
  maxBytes?: number;
}

/**
 * Candidate paths for the running app's bundled `release-notes.md`, in priority order:
 * 1. Explicit `LIFE_RELEASE_NOTES_PATH` (tests / dev)
 * 2. macOS `<app-bundle>/Contents/Resources/release-notes.md` resolved from `execPath`
 * 3. Windows `<app-dir>/release-notes.md` (beside `execPath` or one level up)
 */
export function bundledReleaseNotesCandidates(
  options: Pick<ReadBundledReleaseNotesOptions, "envPath" | "execPath"> = {}
): string[] {
  const candidates: string[] = [];
  const envPath = (
    options.envPath ?? process.env.LIFE_RELEASE_NOTES_PATH
  )?.trim();
  if (envPath !== undefined && envPath.length > 0) {
    candidates.push(envPath);
  }
  const execPath = options.execPath ?? process.execPath;
  if (execPath.length > 0) {
    const execDir = dirname(resolve(execPath));
    // Walk up if execPath is inside a macOS `.app/Contents/...` bundle.
    let cur = execDir;
    for (let depth = 0; depth < 6; depth += 1) {
      if (cur.endsWith(".app/Contents") || cur.endsWith(".app\\Contents")) {
        candidates.push(join(cur, "Resources", "release-notes.md"));
        break;
      }
      const parent = dirname(cur);
      if (parent === cur) {
        break;
      }
      cur = parent;
    }
    // macOS fallback relative to `<bundle>/Contents/MacOS/<bin>`, plus Windows `<app-dir>/resources/release-notes.md` & `<app-dir>/release-notes.md`
    candidates.push(
      join(execDir, "..", "Resources", "release-notes.md"),
      join(execDir, "resources", "release-notes.md"),
      join(execDir, "..", "resources", "release-notes.md"),
      join(execDir, "release-notes.md"),
      join(execDir, "..", "release-notes.md")
    );
  }
  return [...new Set(candidates)];
}

/** Reads at most `maxBytes` UTF-8 bytes from `filePath`; returns undefined if missing, unreadable, or empty. */
function readBoundedFile(
  filePath: string,
  maxBytes: number
): string | undefined {
  let fd: number | undefined;
  try {
    const stat = statSync(filePath, { throwIfNoEntry: false });
    if (stat?.isFile() !== true || stat.size === 0) {
      return undefined;
    }
    const toRead = Math.min(stat.size, maxBytes);
    fd = openSync(filePath, "r");
    const buf = Buffer.allocUnsafe(toRead);
    const bytesRead = readSync(fd, buf, 0, toRead, 0);
    if (bytesRead <= 0) {
      return undefined;
    }
    const text = buf.subarray(0, bytesRead).toString("utf8").trim();
    return text.length > 0 ? text : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors on read-only fd.
      }
    }
  }
}

/**
 * Reads the newly running app's bundled `release-notes.md` untruncated (up to 64 KiB).
 * Returns `undefined` cleanly if absent, unreadable, or empty.
 */
export function readBundledReleaseNotes(
  options: ReadBundledReleaseNotesOptions = {}
): string | undefined {
  const maxBytes = options.maxBytes ?? MAX_BUNDLED_RELEASE_NOTES_BYTES;
  for (const candidate of bundledReleaseNotesCandidates(options)) {
    const text = readBoundedFile(candidate, maxBytes);
    if (text !== undefined) {
      return text;
    }
  }
  return undefined;
}
