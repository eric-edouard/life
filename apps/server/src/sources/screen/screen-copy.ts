import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readSync,
} from "node:fs";
import { join } from "node:path";

import { clock } from "../../core/clock";
import { fullDiskErrorOf } from "../../core/file-access";
import { readJson, writeJson } from "../../core/files";
import { withScreenArchive } from "../archive/archive-store";
import { ARCHIVE, archiveCheckpointPath, archiveDb } from "../archive/archived";
import type { Field } from "../formats/protobuf";
import { fieldsOf } from "../formats/protobuf";
import { fromAppleS } from "../shared/normalize";
import type { ScreenRecord, Stream } from "./screen-biome";
import { BIOME, readPeers } from "./screen-biome";
import { countOf, parseSegb, readHeadCount } from "./screen-segb";

const text = (f: Field | undefined) =>
  f instanceof Uint8Array ? new TextDecoder().decode(f) : "";
const num = (f: Field | undefined) => (typeof f === "number" ? f : 0);

/** An instant in Apple's seconds since 2001 as milliseconds; 0 for none. */
const appleMs = (s: number) => (s > 0 ? fromAppleS(s).getTime() : 0);

/** A record from its fields, or nothing when it lacks its app or time. */
const recordFrom = (
  at: number,
  bundle: string,
  starting: boolean,
  web?: { domain: string; visit: string }
): ScreenRecord[] =>
  at && bundle
    ? [
        {
          at: new Date(at).toISOString(),
          bundle,
          domain: web?.domain ?? "",
          starting: Number(starting),
          visit: web?.visit ?? "",
        },
      ]
    : [];

/**
 * The Biome streams read, with their fields as macOS 27 and iOS 27 write them. The Mac's app time is Screen Time's own
 * (`ScreenTime.AppUsage`, which leaves idle time out); an iOS device syncs only which app is in front (`App.InFocus`,
 * `remote/<device>`); websites are Safari's on the Mac.
 */
const FEEDS = [
  {
    folder: "ScreenTime.AppUsage/local",
    record: (f: Map<number, Field>) =>
      recordFrom(num(f.get(2)) * 1000, text(f.get(3)), num(f.get(1)) === 1),
    stream: "app",
  },
  {
    folder: "App.InFocus/remote",
    record: (f: Map<number, Field>) =>
      recordFrom(appleMs(num(f.get(4))), text(f.get(6)), num(f.get(3)) === 1),
    stream: "app",
  },
  {
    folder: "App.WebUsage/local",
    record: (f: Map<number, Field>) =>
      recordFrom(appleMs(num(f.get(2))), text(f.get(6)), num(f.get(3)) === 3, {
        domain: text(f.get(5)),
        visit: text(f.get(1)),
      }),
    stream: "web",
  },
] as const satisfies {
  folder: string;
  record: (f: Map<number, Field>) => ScreenRecord[];
  stream: Stream;
}[];
type Feed = (typeof FEEDS)[number];

/** Each file of a feed with the device it is from: this Mac's (a `local` folder) or a synced one's (`remote/<id>`). */
function filesOf(biome: string, feed: Feed, mac: string) {
  const root = join(biome, "streams/restricted", feed.folder);
  const files = (dir: string, device: string) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((f) =>
      f.isFile() ? [{ device, feed, path: join(dir, f.name) }] : []
    );
  if (!existsSync(root)) {
    return [];
  }
  return root.endsWith("remote")
    ? readdirSync(root).flatMap((id) => files(join(root, id), id))
    : files(root, mac);
}

// Persisted per-file SEGB record counts (`LIFE_STATE_DIR` via `archiveCheckpointPath`): a file is parsed again only
// when its record count moves (and only from its previous count forward), surviving restarts cleanly.
// Not its size or time: Biome writes records into a file made at full size, leaving both unchanged.
const seenByDir = new Map<string, Map<string, number>>();

function readSeenCounts(dir: string, checkpointPath: string) {
  if (!existsSync(archiveDb("screen", dir))) {
    const fresh = new Map<string, number>();
    seenByDir.set(checkpointPath, fresh);
    return fresh;
  }
  const cached = seenByDir.get(checkpointPath);
  if (cached) {
    return cached;
  }
  const stored = readJson<Record<string, number>>(checkpointPath) ?? {};
  const counts = new Map<string, number>(
    Object.entries(stored).filter(([, n]) => typeof n === "number" && n >= 0)
  );
  seenByDir.set(checkpointPath, counts);
  return counts;
}

/** Biome records read per pass across its files (F6); a file's index moves only as far as was read. */
const SCREEN_SLICE = 5000;
/** Maximum bytes of one SEGB file, including a growth probe before decoding. */
const SCREEN_FILE_BYTES = 33_554_432;

const readScreenBytes = (fd: number, expected: number): Buffer => {
  const bytes = Buffer.alloc(expected + 1);
  let size = 0;
  while (size < bytes.length) {
    const read = readSync(fd, bytes, size, bytes.length - size, size);
    if (read === 0) {
      return bytes.subarray(0, size);
    }
    size += read;
  }
  throw new Error("file grew while reading; retry on the next pass");
};

const readScreenFile = (path: string): Buffer => {
  const fd = openSync(path, "r");
  try {
    const expected = fstatSync(fd).size;
    if (expected > SCREEN_FILE_BYTES) {
      throw new Error(`file exceeds ${SCREEN_FILE_BYTES} bytes`);
    }
    return readScreenBytes(fd, expected);
  } finally {
    closeSync(fd);
  }
};

/**
 * The new kept records of the Biome files into the archive, at most `slice` a pass, each file from its persisted index.
 * A record already there is skipped by its key, so one an iPhone syncs late, older than the newest copied, still lands.
 * A file that fails is tried again next pass, after the others are copied. How many were new.
 */
export function copyScreen(
  biome = BIOME,
  dir = ARCHIVE,
  checkpointPath = archiveCheckpointPath("screen", dir),
  slice = SCREEN_SLICE
) {
  if (!existsSync(join(biome, "sync/sync.db"))) {
    throw fullDiskErrorOf("Biome");
  }
  const mac = readPeers(biome).find((p) => p.me)?.id;
  if (mac === undefined || mac === "") {
    throw new Error("Biome names no device of this Mac's own");
  }
  const seen = readSeenCounts(dir, checkpointPath);
  const allFiles = FEEDS.flatMap((feed) => filesOf(biome, feed, mac));
  const changed = allFiles.filter((f) => {
    const count = readHeadCount(f.path);
    return count === undefined || seen.get(f.path) !== count;
  });
  if (changed.length === 0) {
    return 0;
  }
  const seenAt = clock().toISOString();
  const failed: string[] = [];
  let copied = 0;
  let budget = slice;
  const isDirty = withScreenArchive(dir, (archive) => {
    let dirty = false;
    for (const f of changed) {
      if (budget === 0) {
        break;
      }
      try {
        const bytes = readScreenFile(f.path);
        const prev = seen.get(f.path) ?? 0;
        const total = countOf(bytes);
        const through = Math.min(total, prev > total ? budget : prev + budget);
        copied += archive.appendEvents(
          parseSegb(bytes, prev, through).flatMap((r) =>
            f.feed.record(fieldsOf(r)).map((x) => ({
              at: x.at,
              bundle: x.bundle,
              device: f.device,
              domain: x.domain,
              seenAt,
              starting: x.starting,
              stream: f.feed.stream,
              visit: x.visit,
            }))
          )
        );
        budget -= Math.max(0, through - (prev > total ? 0 : prev));
        seen.set(f.path, through);
        dirty = true;
      } catch (e) {
        failed.push(`${f.path}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return dirty;
  });
  if (isDirty) {
    const active = new Set(allFiles.map((f) => f.path));
    for (const path of seen.keys()) {
      if (!active.has(path)) {
        seen.delete(path);
      }
    }
    writeJson(checkpointPath, Object.fromEntries(seen));
  }
  if (failed.length > 0) {
    throw new Error(`Screen Time: ${failed.join("; ")}`);
  }
  return copied;
}

export { SCREEN_FILE_BYTES, SCREEN_SLICE };
