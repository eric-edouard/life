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
import { readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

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
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

export function writeWhole(path: string, data: string | Uint8Array) {
  publishViaTemp(path, (temp) => writeFileSync(temp, data));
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
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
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
/** Whether `e` is a file or folder that is not there. */
export const isMissing = (e: unknown): boolean =>
  (e as { code?: string }).code === "ENOENT";

/** The first file under `dir` matching `pattern`, as a path; none when nothing does or `dir` is not there. */
export function firstFileOf(pattern: string, dir: string): string | undefined {
  try {
    const name = new Bun.Glob(pattern).scanSync(dir).next().value;
    return name ? join(dir, name) : undefined;
  } catch (error) {
    if (!isMissing(error)) {
      throw error;
    }
  }
  return undefined;
}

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
