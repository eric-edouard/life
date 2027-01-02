import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { basename, join } from "node:path";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LOGS, MACHINE_DIR } from "../../core/platform";
import { hostPlatform } from "../platform/host-platform";

const LOG_END = /\.log$/;
/** The process logs past this size are rotated (`rotateProcessLogs`). */
const LOG_CAP = 10_000_000;
/** Life's process logs: Life.app's helpers and the launchd jobs (voice's among them); never a `.old.log`. */
const PROCESS_LOG = /^(?:life-|com\.ericedouard\.life\.).*(?<!\.old)\.log$/;
/** Embedded T3 server log outside `LOGS` (kept separate from `agent-service/` to preserve one-way imports). */
const DEFAULT_EXTRA_LOGS = () => [join(MACHINE_DIR, "t3", "server.log")];

/**
 * The one rotation rule for every process log (`LOGS`) and `extraPaths` (`t3/server.log`): past `LOG_CAP`, copied to
 * `<name>.old.log` (the one kept) and emptied in place, so its writers (who append: launchd, `O_APPEND` in Life's
 * supervisors and T3 launcher) go on writing into it. Regular files only (never through a link), each on its own: one
 * that fails is logged and the rest still rotate. Run by his own Life's watcher alone (a demo's would fight over his
 * logs). Returns the names rotated.
 * ponytail: a line written between the copy and the truncate is lost (logrotate's copytruncate); a child's output
 * can't be reopened without restarting it.
 */
const errorCodeOf = (error: unknown): string | undefined =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string"
    ? error.code
    : undefined;

export function rotateProcessLogs(
  dir = LOGS,
  extraPaths: readonly string[] = dir === LOGS ? DEFAULT_EXTRA_LOGS() : []
) {
  const rotated: string[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => PROCESS_LOG.test(n));
  } catch (e) {
    // No folder yet means no log yet: nothing to rotate, and not an error.
    if (errorCodeOf(e) !== "ENOENT") {
      log("run.error", { ...errorOf(e), step: "watch.logs" });
    }
  }
  for (const n of names) {
    try {
      if (rotateLog(join(dir, n))) {
        rotated.push(n);
      }
    } catch (e) {
      log("run.error", { ...errorOf(e), file: n, step: "watch.logs" });
    }
  }
  for (const p of extraPaths) {
    try {
      if (rotateLog(p)) {
        rotated.push(basename(p));
      }
    } catch (e) {
      log("run.error", {
        ...errorOf(e),
        file: basename(p),
        step: "watch.logs",
      });
    }
  }
  return rotated;
}

/**
 * One log, through one descriptor from its check to its truncate, so a file put in its place meanwhile is never
 * emptied; the backup is written beside it first and replaces the kept one only once whole.
 */
function rotateLog(path: string) {
  let fd: number;
  try {
    fd = openSync(
      path,
      hostPlatform.hasPosixFilesystem
        ? constants.O_RDWR + constants.O_NOFOLLOW
        : constants.O_RDWR
    );
  } catch (e) {
    // Gone since the listing, or a link.
    if (["ELOOP", "ENOENT"].includes(errorCodeOf(e) ?? "")) {
      return false;
    }
    throw e;
  }
  try {
    const at = fstatSync(fd);
    // Mostly holes: a writer that doesn't append wrote on past an earlier truncate (an app not rebuilt since); its
    // own restart rotates it. Windows fstatSync can report blocks=0 for normal files, so skip the hole check there.
    if (
      !at.isFile() ||
      at.size <= LOG_CAP ||
      (hostPlatform.keepsVoice === "launchd" && at.blocks * 512 < at.size / 2)
    ) {
      return false;
    }
    const next = `${path}.rotating`;
    rmSync(next, { force: true });
    copyFrom(fd, next);
    renameSync(next, path.replace(LOG_END, ".old.log"));
    ftruncateSync(fd, 0);
    return true;
  } finally {
    closeSync(fd);
  }
}

/** A whole file, read through its descriptor, into a new file at `to` (`copyFileSync` takes no descriptor). */
function copyFrom(fd: number, to: string) {
  // Owner-only, as his logs are.
  const out = openSync(to, "wx", 0o600);
  try {
    const chunk = Buffer.allocUnsafe(1_048_576);
    let at = 0;
    let read = readSync(fd, chunk, 0, chunk.length, at);
    while (read > 0) {
      let written = 0;
      while (written < read) {
        written += writeSync(out, chunk, written, read - written);
      }
      at += read;
      read = readSync(fd, chunk, 0, chunk.length, at);
    }
  } finally {
    closeSync(out);
  }
}
