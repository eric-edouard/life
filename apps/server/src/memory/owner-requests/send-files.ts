import { randomUUID } from "node:crypto";
import { constants, readdirSync, rmSync, statSync } from "node:fs";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";

import { clock, DAY } from "../../core/clock";
import { isThere } from "../../core/files";
import { sha256Of } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { notSent, Refused } from "../../core/refused";
import type { StoredDraft } from "../asks/draft";

// A send's files: each cloned into a private folder of its send, and the clone checked against what he saw, so what goes
// is exactly that, however long it takes and whatever happens to his file meanwhile, and never held in memory.

/** Where each running send keeps its files: `<process id>-<uuid>/<n>/<name>`, removed as it ends. */
export const SEND_FILES_DIR = join(LIFE_STATE_DIR, "send-files");
/** Longer than any send: a folder this old outlived it, whoever has its process id now. */
const LONGEST_SEND = 7 * DAY;

/** A send's own folder, made with its first file. */
export const newSendFolder = () =>
  join(SEND_FILES_DIR, `${process.pid}-${randomUUID()}`);

/** Removes a send's folder. A failure never changes what the send says: `sweepSendFiles` removes it later. */
export const removeSendFolder = (folder: string) =>
  rm(folder, { force: true, recursive: true }).catch((e: unknown) => {
    log("run.error", { ...errorOf(e), step: "draft.send-files" });
  });

/** A `not sent:` his next tap would meet again. */
const never = (why: string) => notSent(why, { canRetry: false });

/** `file` cloned into `folder` (a copy where the disk can't clone), the clone checked against the card's digest: its path. Throws `not sent:`, never saying a file is gone unless it is. */
export async function cloneToSend(
  file: NonNullable<StoredDraft["files"]>[number],
  folder: string
) {
  if (!isAbsolute(file.path)) {
    throw never("the file is gone");
  }
  const path = join(folder, basename(file.name));
  try {
    await mkdir(dirname(folder), { mode: 0o700, recursive: true });
    await mkdir(folder, { mode: 0o700, recursive: true });
    await copyFile(file.path, path, constants.COPYFILE_FICLONE);
    if ((await sha256Of(path)) !== file.sha256) {
      throw never("the file changed since the card was asked");
    }
  } catch (error) {
    if (error instanceof Refused) {
      throw error;
    }
    const code =
      error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "ENOENT" && !isThere(file.path)) {
      throw never("the file is gone");
    }
    throw notSent(
      code === "ENOSPC"
        ? "this computer's disk is full"
        : `the file couldn't be read (${typeof code === "string" ? code : "unknown error"})`
    );
  }
  return path;
}

/** Whether the process that made a send's folder still runs. */
const isMakerRunning = (folder: string) => {
  try {
    process.kill(Number.parseInt(folder, 10), 0);
    return true;
  } catch {
    return false;
  }
};

/** Removes the folders of sends that never ended (Life stopped or crashed). The watcher's, hourly. Returns how many. */
export function sweepSendFiles() {
  if (!isThere(SEND_FILES_DIR)) {
    return 0;
  }
  const before = clock().getTime() - LONGEST_SEND;
  const left = readdirSync(SEND_FILES_DIR).filter((folder) => {
    const at = statSync(join(SEND_FILES_DIR, folder), {
      throwIfNoEntry: false,
    });
    return at !== undefined && (at.mtimeMs < before || !isMakerRunning(folder));
  });
  for (const folder of left) {
    rmSync(join(SEND_FILES_DIR, folder), { force: true, recursive: true });
  }
  return left.length;
}
