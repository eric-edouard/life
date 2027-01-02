// Files of the holding store no row names: a write that failed halfway, a deletion another program stopped (Windows), what
// another archive's store left. A start deletes them, and what stays is tried again until none is left, whatever is chosen
// now. Nothing is scheduled while there is none.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { join, relative, sep } from "node:path";

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";

import type { AudioStore } from "../audio/audio-store";
import { reportError } from "../housekeeping/error-reporting";
import { HELD, heldRawKeys, heldSpeechKeys } from "./held-keys";
import {
  audioOf,
  besideArchive,
  folderOf,
  heldRecordings,
  keyOf,
  makeHolding,
} from "./held-recordings";

const AGAIN_MS = 600_000;
const planned = new WeakSet<Db>();

/** The store's files, by key. */
export function heldFiles(db: Db) {
  mkdirSync(folderOf(db), { recursive: true });
  return readdirSync(folderOf(db), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      relative(besideArchive(db, ""), join(entry.parentPath, entry.name))
        .split(sep)
        .join("/")
    );
}

/** Deletes the files no row names. One just written may be named in a moment, except at a start. No wait in here, so none can be. */
export function sweepHolding(db: Db, { isStart = false } = {}) {
  const named = new Set([
    ...heldRecordings(db).map(({ id }) => keyOf(id)),
    ...heldRawKeys(db),
    ...heldSpeechKeys(db),
  ]);
  for (const key of heldFiles(db).filter((file) => !named.has(file))) {
    const path = besideArchive(db, key);
    try {
      if (isStart || clock().getTime() - statSync(path).mtimeMs >= AGAIN_MS) {
        rmSync(path, { force: true });
      } else {
        sweepLater(db);
      }
    } catch (error) {
      reportError(db, "holding sweep", error);
      sweepLater(db);
    }
  }
}

/** Sweeps in a while: something could not be deleted now. */
export function sweepLater(db: Db) {
  if (planned.has(db)) {
    return;
  }
  planned.add(db);
  setTimeout(() => {
    planned.delete(db);
    try {
      sweepHolding(db);
    } catch (error) {
      reportError(db, "holding sweep", error);
      sweepLater(db);
    }
  }, AGAIN_MS).unref();
}

// The audio store as whatever reads or keeps audio sees it: a key under `holding/` is a file of the holding store, any other `audio`'s.
export function withHeldAudio(db: Db, audio: AudioStore): AudioStore {
  const storeOf = (key: string) =>
    key.startsWith(`${HELD}/`) ? audioOf(db) : audio;
  return {
    delete: async (key) => {
      try {
        await storeOf(key).delete(key);
      } catch (error) {
        // Its row may be gone already: the sweep tries again, whoever asked.
        if (key.startsWith(`${HELD}/`)) {
          sweepLater(db);
        }
        throw error;
      }
    },
    get: (key) => storeOf(key).get(key),
    matches: (key, ...rest) => storeOf(key).matches(key, ...rest),
    put: (key, ...rest) => {
      if (key.startsWith(`${HELD}/`)) {
        makeHolding(db);
        // One already there was written long ago, and counts as just written for the sweep.
        const path = besideArchive(db, key);
        if (existsSync(path)) {
          utimesSync(path, clock(), clock());
        }
      }
      return storeOf(key).put(key, ...rest);
    },
  };
}
