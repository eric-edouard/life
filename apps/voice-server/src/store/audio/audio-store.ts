// The audio of every transcription job, kept on this machine's disk (AUDIO_DIR). A key names one audio, so storing it twice is a no-op. Services
// inject it like the other outside systems (services.ts): the server needs one to boot
// (index.ts); tests keep it in memory.
import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";

import { sha256Hex, sha256Of } from "@life/server/src/core/hash";
import type { BunFile } from "bun";

import { inHolding } from "../jobs/held-keys";

export interface AudioStore {
  // Removes the object; none is no error. The backup's retention of old snapshots, a withdrawn
  // job (jobs.ts `withdraw`) and fragments once joined or withdrawn (cutter.ts) call it.
  delete: (key: string) => Promise<void>;
  // The object's bytes, or null when there is none.
  get: (key: string) => Promise<Uint8Array | null>;
  // Verify in the store so backup callers never receive the raw contents.
  matches: (
    key: string,
    sha256: string,
    isInventory?: boolean
  ) => Promise<boolean>;
  // Ordinary puts never overwrite. A verified retry may repair a corrupt object atomically.
  put: (
    key: string,
    bytes: Uint8Array | BunFile,
    verifiedSha?: string
  ) => Promise<void>;
}

// An upload from before blocks, by its hash; a block, by its source and first page.
export const audioKey = (audioSha256: string): string =>
  `jobs/${audioSha256}.ogg`;
const BLOCKS = "blocks/";
export const blockKey = (sourceId: string, firstPage: number, sha: string) =>
  `${BLOCKS}${sourceId}/${firstPage}-${sha}.ogg`;
// A block's audio, checked against the quiet ranges; an old job's may hold dictation from
// before the Mac kept them. The cutter stores each job it joins from fragments as a block.
export const isBlockKey = (key: string): boolean =>
  key.startsWith(BLOCKS) || key.startsWith(inHolding(BLOCKS));
// A speech fragment, by its source, first page and audio, until its block closes (cutter.ts).
export const fragmentKey = (sourceId: string, firstPage: number, sha: string) =>
  `fragments/${sourceId}/${firstPage}-${sha}.ogg`;

// A batch of a thin phone's raw pages, by its source, first page and bytes (pages.ts).
export const pagesKey = (sourceId: string, firstPage: number, sha: string) =>
  `pages/${sourceId}/${firstPage}-${sha}.bin`;

// Durable local audio; hosted-era S3 storage is retired.
export function audioStore(config: { AUDIO_DIR?: string }): AudioStore {
  if (config.AUDIO_DIR === undefined || config.AUDIO_DIR === "") {
    throw new Error("Set AUDIO_DIR: every job's audio is kept");
  }
  return diskAudioStore(config.AUDIO_DIR);
}

// An audio key's file under `dir`. Refused when absolute or with `..` between either separator (Windows reads `\` as
// one too).
const SEPARATOR = /[\\/]/;
export function keyPath(dir: string, key: string) {
  if (isAbsolute(key) || key.split(SEPARATOR).includes("..")) {
    throw new Error(`not an audio key: ${key}`);
  }
  return join(dir, key);
}

// SQLite FULL and audio use ordinary fsync (not macOS F_FULLFSYNC). Windows flushes file
// contents; its filesystem journals directory changes and Node cannot fsync a directory.
async function flushParents(folder: string) {
  if (process.platform === "win32") {
    return;
  }
  for (let path = folder; ; path = dirname(path)) {
    const handle = await open(path, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (dirname(path) === path) {
      return;
    }
  }
}

// One archive owner, before ingest starts: interrupted writes never enter backup/export.
export async function clearAudioParts(dir: string) {
  const files = await readdir(dir, { recursive: true }).catch(
    (error: unknown) => {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return [];
      }
      throw error;
    }
  );
  for (const file of files) {
    if (file.endsWith(".part")) {
      await rm(join(dir, file), { force: true });
    }
  }
}

// The phone lists the whole library on each backup round. Reuse a digest only for the same
// unchanged file in this process. Receipts, retries and exports always read the actual bytes.
const inventoryStamp = async (path: string): Promise<string> => {
  const file = await stat(path, { bigint: true });
  return [file.dev, file.ino, file.size, file.ctimeNs, file.mtimeNs].join("/");
};
const isVerifiedInventoryFile = async (
  verified: Map<string, string>,
  file: string,
  sha: string
): Promise<boolean> => {
  const stamp = await inventoryStamp(file);
  const entry = `${stamp}/${sha}`;
  if (verified.get(file) === entry) {
    return true;
  }
  if (
    (await sha256Of(file)) !== sha ||
    (await inventoryStamp(file)) !== stamp
  ) {
    return false;
  }
  verified.set(file, entry);
  return true;
};
// Publish only flushed contents, then flush every ancestor, including newly-created folders.
// A retry flushes an existing publication too: its first writer may have stopped after rename.
export function diskAudioStore(dir: string): AudioStore {
  const path = (key: string) => keyPath(dir, key);
  const verified = new Map<string, string>();
  return {
    delete: (key) => {
      verified.delete(path(key));
      return rm(path(key), { force: true });
    },
    get: async (key) => {
      const file = Bun.file(path(key));
      return (await file.exists()) ? await file.bytes() : null;
    },
    matches: async (key, sha, isInventory): Promise<boolean> => {
      const file = path(key);
      if (!(await Bun.file(file).exists())) {
        return false;
      }
      if (isInventory !== true) {
        return (await sha256Of(file)) === sha;
      }
      return await isVerifiedInventoryFile(verified, file, sha);
    },
    put: async (key, bytes, verifiedSha) => {
      const to = path(key);
      await mkdir(dirname(to), { recursive: true });
      if (
        (await Bun.file(to).exists()) &&
        (verifiedSha === undefined || (await sha256Of(to)) === verifiedSha)
      ) {
        const kept = await open(to, "r+");
        try {
          await kept.sync();
        } finally {
          await kept.close();
        }
        await flushParents(dirname(to));
        return;
      }
      const part = `${to}.${randomUUID()}.part`;
      try {
        const file = await open(part, "wx");
        try {
          await file.writeFile(
            bytes instanceof Uint8Array ? bytes : bytes.stream()
          );
          await file.sync();
        } finally {
          await file.close();
        }
        await rename(part, to);
        await flushParents(dirname(to));
      } finally {
        await rm(part, { force: true });
      }
    },
  };
}

const BYTE_RANGE = /^bytes=(\d+)-(\d*)$/;

// The bytes of an HTTP `Range: bytes=a-b` or `bytes=a-` header (inclusive), or null to send the whole.
export function byteRange(header: string | undefined, length: number) {
  const asked = BYTE_RANGE.exec(header ?? "");
  const start = Number(asked?.[1]);
  const end = Math.min(
    asked?.[2] !== undefined && asked[2] !== "" ? Number(asked[2]) : length,
    length - 1
  );
  return asked && start <= end ? { end, start } : null;
}

// Stores an upload under `key`; false when the audio store failed, and the caller admits nothing.
export async function storeAudio(
  store: AudioStore,
  key: string,
  bytes: Uint8Array | BunFile,
  verifiedSha?: string
) {
  try {
    await store.put(key, bytes, verifiedSha);
    return verifiedSha === undefined || (await store.matches(key, verifiedSha));
  } catch (error) {
    process.stderr.write(`storing audio ${key}: ${String(error)}\n`);
    return false;
  }
}

// The audio store in memory, for tests and the OpenAPI script. `down` makes every
// call throw, as an unreachable audio store does; `writes` counts the objects actually written.
export function memoryAudioStore() {
  const objects = new Map<string, Uint8Array>();
  const reach = () => {
    if (audio.down) {
      throw new Error("audio store unreachable");
    }
  };
  const audio: AudioStore & {
    down: boolean;
    objects: typeof objects;
    writes: number;
  } = {
    delete: (key) => {
      reach();
      objects.delete(key);
      return Promise.resolve();
    },
    down: false,
    get: (key) => {
      reach();
      return Promise.resolve(objects.get(key) ?? null);
    },
    matches: (key, sha): Promise<boolean> => {
      reach();
      const kept = objects.get(key);
      return Promise.resolve(kept !== undefined && sha256Hex(kept) === sha);
    },
    objects,
    put: async (key, bytes, verifiedSha) => {
      reach();
      const kept = objects.get(key);
      if (
        !kept ||
        (verifiedSha !== undefined && sha256Hex(kept) !== verifiedSha)
      ) {
        objects.set(
          key,
          bytes instanceof Uint8Array ? bytes : await bytes.bytes()
        );
        audio.writes += 1;
      }
    },
    writes: 0,
  };
  return audio;
}
