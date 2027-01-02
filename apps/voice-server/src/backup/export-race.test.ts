// An export while the server works (export.ts): a block that closes between the archive's snapshot
// and the audio copy, and audio the archive refers to that is lost for good.

import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { speechFragments, transcriptionJobs } from "@voice/db/schema";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";

import { seedTranscript, testDb } from "../../test-support/testing";
import { readReferencedAudioKeys } from "../store/index";
import { ARCHIVE_COPY_WORKER_URL } from "../worker-urls";
import { exportArchive } from "./export";

type Db = ReturnType<typeof testDb>["db"];

const SHA_HEX = 64;
const AT = Date.parse("2026-10-01T02:00:00Z");
const SPAN_MS = 10_000;
const SOURCE = "made-up-pendant";
const FRAGMENT_KEY = `fragments/${SOURCE}/1-${"a".repeat(SHA_HEX)}.ogg`;
const BLOCK_KEY = `blocks/${SOURCE}/1-${"b".repeat(SHA_HEX)}.ogg`;
const LOST_KEY = `fragments/${SOURCE}/9-${"c".repeat(SHA_HEX)}.ogg`;
const SEGMENTS: [number, number][] = [[AT, AT + SPAN_MS]];

// A speech fragment waiting for its block, its audio at `key`.
const addFragment = (db: Db, key: string): string => {
  const id = randomUUID();
  db.insert(speechFragments)
    .values({
      audioSha256: randomUUID(),
      captureEnd: new Date(AT + SPAN_MS),
      captureStart: new Date(AT),
      id,
      map: { segments: SEGMENTS, separatorMs: 400 },
      objectKey: key,
      pages: [[1, 2]],
      sourceId: SOURCE,
    })
    .run();
  return id;
};

// What the cutter's close does (cutter.ts): the block's audio, its job, then the fragment's audio gone.
const closeBlock = async (
  db: Db,
  audio: string,
  fragmentId: string
): Promise<void> => {
  await writeFile(join(audio, BLOCK_KEY), "block speech");
  const jobId = seedTranscript(db, []);
  db.update(transcriptionJobs)
    .set({ objectKey: BLOCK_KEY, sourceId: SOURCE, state: "queued" })
    .where(eq(transcriptionJobs.id, jobId))
    .run();
  // The cutter clears the fragment's audio key once its block holds the speech.
  db.update(speechFragments)
    .set({ jobId, objectKey: sql`null` })
    .where(eq(speechFragments.id, fragmentId))
    .run();
  await rm(join(audio, FRAGMENT_KEY));
};

const isThere = async (file: string): Promise<boolean> =>
  await Bun.file(file).exists();

// A fresh archive with its audio folder, removed after `run`.
const withArchive = async (
  run: (db: Db, dir: string, audio: string) => Promise<void>
): Promise<void> => {
  const env = testDb();
  const dir = await mkdtemp(join(tmpdir(), "voice-export-race-"));
  const audio = join(dir, "audio");
  await mkdir(join(audio, "fragments", SOURCE), { recursive: true });
  await mkdir(join(audio, "blocks", SOURCE), { recursive: true });
  try {
    await run(env.db, dir, audio);
  } finally {
    env.drop();
    await rm(dir, { force: true, recursive: true });
  }
};

describe("an export beside a working server", () => {
  test("voice-export-block-closed-meanwhile: the export holds every file its archive refers to", async () => {
    await withArchive(async (db, dir, audio) => {
      const fragmentId = addFragment(db, FRAGMENT_KEY);
      await writeFile(join(audio, FRAGMENT_KEY), "fragment speech");
      const folder = join(dir, "export");
      let snapshots = 0;
      const result = await exportArchive(
        db,
        audio,
        folder,
        ARCHIVE_COPY_WORKER_URL,
        undefined,
        false,
        async () => {
          snapshots += 1;
          if (snapshots === 1) {
            await closeBlock(db, audio, fragmentId);
          }
        }
      );
      // The first snapshot referred to the fragment, gone by the copy: a second one refers to the block.
      expect(snapshots).toBe(2);
      expect(result.missingAudio).toBe(0);
      const referenced = [
        ...readReferencedAudioKeys(join(folder, "archive.sqlite")),
      ];
      expect(referenced).toStrictEqual([BLOCK_KEY]);
      expect(await isThere(join(folder, "audio", BLOCK_KEY))).toBe(true);
    });
  });

  test("voice-export-lost-audio: audio lost from the folder is counted, after one more snapshot", async () => {
    await withArchive(async (db, dir, audio) => {
      addFragment(db, FRAGMENT_KEY);
      await writeFile(join(audio, FRAGMENT_KEY), "fragment speech");
      addFragment(db, LOST_KEY);
      let snapshots = 0;
      const result = await exportArchive(
        db,
        audio,
        join(dir, "export"),
        ARCHIVE_COPY_WORKER_URL,
        undefined,
        false,
        () => {
          snapshots += 1;
        }
      );
      // A second snapshot found it missing still: no third.
      expect(snapshots).toBe(2);
      expect(result.missingAudio).toBe(1);
      expect(await isThere(join(dir, "export", "audio", FRAGMENT_KEY))).toBe(
        true
      );
    });
  });
});

describe("an export whose copied audio is gone before hashing", () => {
  test("voice-export-copied-file-gone: a file copied, then gone from the folder before hashing, is kept", async () => {
    await withArchive(async (db, dir, audio) => {
      addFragment(db, FRAGMENT_KEY);
      await writeFile(join(audio, FRAGMENT_KEY), "fragment speech");
      addFragment(db, LOST_KEY);
      const folder = join(dir, "export");
      let snapshots = 0;
      const result = await exportArchive(
        db,
        audio,
        folder,
        ARCHIVE_COPY_WORKER_URL,
        join(dir, "hash-cache.json"),
        true,
        async () => {
          snapshots += 1;
          if (snapshots === 2) {
            await rm(join(audio, FRAGMENT_KEY));
          }
        }
      );
      expect(snapshots).toBe(2);
      expect(result.missingAudio).toBe(1);
      const manifest = z
        .looseObject({ files: z.record(z.string(), z.unknown()) })
        .parse(await Bun.file(join(folder, "manifest.json")).json());
      expect(Object.keys(manifest.files)).toContain(`audio/${FRAGMENT_KEY}`);
    });
  });
});
