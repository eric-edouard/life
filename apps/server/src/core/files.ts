import { randomBytes } from "node:crypto";
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdir, mkdtempDisposable, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import { z } from "zod";

/** Each import owns its staging directory on the destination filesystem, including on failure. */
export async function stageBeside(path: string) {
  const parent = dirname(path);
  await mkdir(parent, { recursive: true });
  return await mkdtempDisposable(join(parent, ".importing-"));
}

/** Publishes through a sibling temp, removed on failure; copies use a unique name. */
function publishViaTemp(
  path: string,
  write: (temp: string) => void,
  unique = false
) {
  const temp = unique
    ? `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
    : `${path}.${process.pid}.tmp`;
  try {
    write(temp);
    whileBusy(() => renameSync(temp, path));
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

export function writeWhole(path: string, data: string | Uint8Array) {
  publishViaTemp(path, (temp) => writeFileSync(temp, data));
}

export const isWindowsRenameBusy = (error: unknown): boolean =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "EPERM" || error.code === "EBUSY" || error.code === "EACCES");

/** Runs `act` again for a moment while Windows refuses it because another process still has the file open. */
export function whileBusy(act: () => void): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      act();
      return;
    } catch (error) {
      if (attempt >= 5 || !isWindowsRenameBusy(error)) {
        throw error;
      }
      Bun.sleepSync(20 * (attempt + 1));
    }
  }
}

/** `whileBusy` for a program that is still ending: Windows holds its files until it is gone, which takes seconds on a busy PC. */
export async function onceReleased(
  act: () => void,
  ms = 15_000
): Promise<void> {
  const end = performance.now() + ms;
  for (;;) {
    try {
      act();
      return;
    } catch (error) {
      if (performance.now() >= end || !isWindowsRenameBusy(error)) {
        throw error;
      }
    }
    await Bun.sleep(100);
  }
}

/** Atomic copy, using clone-on-write when supported; interruption leaves the previous destination. */
export function cloneFileAtomically(from: string, to: string) {
  mkdirSync(dirname(to), { recursive: true });
  publishViaTemp(
    to,
    (temp) => copyFileSync(from, temp, constants.COPYFILE_FICLONE),
    true
  );
}

/** Writes a small JSON state file (the schedule's), its folder made if missing: whole or not at all (a sibling, renamed). */
export function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeWhole(path, `${JSON.stringify(value)}\n`);
}
/** Whether `path` exists: false only when it doesn't; throws when it can't be told (access denied), unlike `existsSync`. */
export const isThere = (path: string) =>
  statSync(path, { throwIfNoEntry: false }) !== undefined;

/** A small JSON state file, or undefined when it is missing or unreadable. */
export function readJson<T>(path: string): T | undefined {
  try {
    return readJsonIfThere<T>(path);
  } catch {
    return undefined;
  }
}
/** The same where "never written" and "can't be read" must differ: undefined only when it is missing, else it throws. */
export function readJsonIfThere<T>(path: string): T | undefined {
  if (!isThere(path)) {
    return undefined;
  }
  const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
  return z.custom<T>().parse(parsed);
}
/** When a file under `dir` last changed, entries named in `skip` aside (ms; 0: no file). */
export const newestIn = (dir: string, skip: string[] = []): number =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((e) => !skip.includes(e.name))
        .reduce((m, e) => {
          const p = join(dir, e.name);
          return Math.max(
            m,
            e.isDirectory()
              ? newestIn(p, skip)
              : // Gone since the listing (an atomic write's rename): it no longer counts.
                (statSync(p, { throwIfNoEntry: false })?.mtimeMs ?? 0)
          );
        }, 0)
    : 0;
/** The files of a folder with that extension, by name (observations/: one `.jsonl` per month). */
export const filesIn = async (dir: string, ext = ".jsonl") =>
  (await readdir(dir).catch(() => [] as string[]))
    .filter((n) => n.endsWith(ext))
    .sort();
/** Removes the `.json` files of `dir` whose path is not in `keep` (a rebuilt-whole folder: git keeps them); how many. */
export async function removeAllBut(dir: string, keep: ReadonlySet<string>) {
  const gone = (await filesIn(dir, ".json"))
    .map((f) => join(dir, f))
    .filter((path) => !keep.has(path));
  await Promise.all(gone.map((path) => rm(path)));
  return gone.length;
}
