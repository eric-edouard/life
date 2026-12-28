// The archive as a folder and back (export.ts): a round trip, and every refusal leaving nothing.

import { Database } from "bun:sqlite";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  spyOn,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import * as fs from "node:fs/promises";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { EMBEDDER_DIMENSIONS } from "@life/server/src/core/embedder";
import { sha256Hex } from "@life/server/src/core/hash";
import {
  COMPUTER_CALL_AUDIO_PURGE_PENDING,
  connect,
  countRows,
  holdArchive,
  migrateDb,
} from "@voice/db";
import {
  appleHealth,
  backupFiles,
  changeLog,
  conversations,
  events,
  heldPages,
  people,
  processingSwitches,
  quietRanges,
  recordingChoices,
  speakerAssignments,
  timelineSpans,
  voiceApprovals,
  voiceClips,
  voiceSamples,
} from "@voice/db/schema";
import { voiceNoteHearings } from "@voice/db/schema/voice-note-hearings";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { searchFor } from "../search/search";
import { readNamedVoiceSamples } from "../store/index";
import { mapJob, seedTranscript, testDb } from "../test-support/testing";
import { ARCHIVE_COPY_WORKER_URL } from "../worker-urls";
import { exportArchive, importArchive, runCommand } from "./export";

let env: ReturnType<typeof testDb>;
let dir: string;
const embedder = {
  embed: (texts: string[]) =>
    Promise.resolve(
      texts.map(() => Array.from({ length: EMBEDDER_DIMENSIONS }, () => 1))
    ),
  model: "test-local",
};
const seedHistoricalAudio = (jobId: string, conversationId: string): void => {
  const personId = randomUUID();
  env.db.insert(people).values({ id: personId, name: "Guest" }).run();
  env.db
    .insert(speakerAssignments)
    .values({
      jobId,
      personId,
      source: "owner",
      speakerLabel: "historic",
      status: "person",
    })
    .run();
  const ids = [randomUUID(), randomUUID(), randomUUID()].sort((a, b) =>
    b.localeCompare(a)
  );
  env.db
    .insert(voiceSamples)
    .values(
      ids.map((id, index) => ({
        id,
        jobId,
        conversationId,
        modelId: "historic",
        modelRevision: "1",
        speakerLabel: "historic",
        embedding: [1, 0],
        turnIndex: index + 1,
        durationSeconds: 1,
        createdAt: new Date(index === 0 ? "2020-01-01" : "2020-01-02"),
      }))
    )
    .run();
  env.db
    .insert(voiceNoteHearings)
    .values(
      ["old", "empty"].map((key, index) => ({
        key,
        doneAt: new Date("2020-01-01"),
        text: "Stored words",
        localText: "Stored words",
        billableSeconds: 2,
        words: index === 0 ? undefined : [],
      }))
    )
    .run();
};
// What he chose to keep and who agreed: a restore that lost these would forget it.
const seedRecordingPrivacy = () => {
  env.db
    .insert(recordingChoices)
    .values({
      at: new Date(1),
      audio: "audio_and_words",
      revision: 1,
      voices: "everyone",
    })
    .run();
  const approval = env.db
    .insert(voiceApprovals)
    .values({ scope: "always", source: "owner" })
    .returning()
    .get();
  env.db
    .insert(voiceClips)
    .values({
      approvalId: approval.id,
      audio: new Uint8Array([1, 2, 3]),
      durationSeconds: 9,
      embeddings: [[0.2, 0.8]],
      modelId: "identity-test",
      modelRevision: "1",
    })
    .run();
  env.db
    .insert(heldPages)
    .values({ pages: [[1, 9]], sourceId: "pendant-1" })
    .run();
};
const recordingPrivacyOf = (db: typeof env.db) =>
  [recordingChoices, voiceApprovals, voiceClips, heldPages].map((table) =>
    db.select().from(table).all()
  );
beforeAll(async () => {
  env = testDb();
  dir = await mkdtemp(join(tmpdir(), "voice-export-"));
  const now = Date.now();
  env.db
    .insert(conversations)
    .values({
      captureEndedAt: new Date(now),
      captureStartedAt: new Date(now - 60_000),
      id: randomUUID(),
    })
    .run();
  const job = seedTranscript(env.db, [
    { end: 10, speakerId: "speaker_0", start: 0, text: "Tuesday at ten." },
  ]);
  mapJob(env.db, job, [[now - 60_000, now]]);
  await searchFor(env.db, embedder).index();
  const conversationId = env.db.select().from(conversations).get()?.id ?? "";
  env.db
    .insert(voiceSamples)
    .values({
      conversationId,
      durationSeconds: 10,
      embedding: [0.2, 0.8],
      jobId: job,
      modelId: "identity-test",
      modelRevision: "1",
      speakerLabel: "speaker_0",
      turnIndex: 0,
    })
    .run();
  seedHistoricalAudio(job, conversationId);
  seedRecordingPrivacy();
  env.db.$client.run("pragma wal_autocheckpoint = 0");
  env.db.$client.run("update conversations set owner_title = 'Still in WAL'");
  const audio = join(dir, "audio");
  await mkdir(join(audio, "blocks/s"), { recursive: true });
  await mkdir(join(audio, "archive"), { recursive: true });
  await writeFile(join(audio, "blocks/s/1-a.ogg"), "speech");
  await writeFile(join(audio, "blocks/s/2-b.ogg.x.part"), "half");
  await writeFile(join(audio, "archive/2026-10-01-c.sqlite"), "old copy");
});
afterAll(async () => {
  env.drop();
  await rm(dir, { force: true, recursive: true });
});

const exported = async () => {
  const folder = join(dir, `export-${randomUUID()}`);
  return {
    folder,
    totals: await exportArchive(
      env.db,
      join(dir, "audio"),
      folder,
      ARCHIVE_COPY_WORKER_URL
    ),
  };
};
// An export's answer as its import answers it, when nothing the archive refers to was missing
// (any missing audio stays in the answer, so it can't equal the import's).
const restoredOf = ({
  missingAudio,
  ...restored
}: {
  bytes: number;
  files: number;
  missingAudio: number;
}): { bytes: number; files: number; missingAudio?: number } =>
  missingAudio === 0 ? restored : { ...restored, missingAudio };
const target = () => {
  const at = join(dir, `install-${randomUUID()}`);
  return { audio: join(at, "audio"), db: join(at, "archive.sqlite") };
};

test("voice-restic-round-trip, voice-backup-restore-search: an export restores archive, audio and rebuilds search", async () => {
  const { folder, totals } = await exported();
  const manifest = z
    .object({
      app: z.string(),
      counts: z.record(z.string(), z.number()),
      files: z.record(z.string(), z.unknown()),
      format: z.number(),
    })
    .parse(await Bun.file(join(folder, "manifest.json")).json());
  expect(Object.keys(manifest.files).sort()).toStrictEqual([
    "archive.sqlite",
    "audio/blocks/s/1-a.ogg",
  ]);
  expect(manifest).toMatchObject({ app: "life", format: 1 });
  expect(manifest.counts.conversations).toBe(1);
  expect(totals.files).toBe(2);
  // Refused over anything there.
  await expect(
    exportArchive(env.db, join(dir, "audio"), folder, ARCHIVE_COPY_WORKER_URL)
  ).rejects.toThrow("is not empty");

  const to = target();
  expect(await importArchive(folder, to.db, to.audio)).toStrictEqual(
    restoredOf(totals)
  );
  expect(await readdir(join(to.audio, "blocks/s"))).toStrictEqual(["1-a.ogg"]);
  const db = connect(to.db);
  expect(countRows(db, conversations)).toBe(1);
  expect(db.select().from(conversations).get()?.ownerTitle).toBe(
    "Still in WAL"
  );
  expect(db.select().from(voiceSamples).get()?.embedding).toStrictEqual([
    0.2, 0.8,
  ]);
  expect(recordingPrivacyOf(db)).toStrictEqual(recordingPrivacyOf(env.db));
  expect(db.all(sql`select * from search_passages`)).toHaveLength(0);
  await searchFor(db, embedder).index();
  // Keyword search finds the passages it holds (search_text follows them by rowid).
  expect(
    db.all<{ text: string }>(
      sql`select text from search_passages where rowid in
        (select rowid from search_text where search_text match 'Tuesday')`
    )
  ).toStrictEqual([{ text: "Tuesday at ten." }]);
  db.$client.close(true);
  expect(
    (await readdir(dirname(to.db))).filter((p) => p.startsWith(".importing-"))
  ).toEqual([]);

  // A second import over it is refused, and so is audio already there.
  await expect(importArchive(folder, to.db, to.audio)).rejects.toThrow(
    "holds an archive already: nothing was changed"
  );
  const other = target();
  await mkdir(other.audio, { recursive: true });
  await writeFile(join(other.audio, "x.ogg"), "x");
  await expect(importArchive(folder, other.db, other.audio)).rejects.toThrow(
    "holds audio already"
  );
  expect(existsSync(other.db)).toBe(false);
});

test("an import that crashed between its renames runs again over its own audio", async () => {
  const { folder } = await exported();
  const to = target();
  await importArchive(folder, to.db, to.audio);
  // The audio moved in, the archive never did.
  await rm(to.db);
  expect(await importArchive(folder, to.db, to.audio)).toMatchObject({
    files: 2,
  });
  expect(await readdir(join(to.audio, "blocks/s"))).toStrictEqual(["1-a.ogg"]);
  // Audio that isn't the export's is refused.
  await rm(to.db);
  await writeFile(join(to.audio, "blocks/s/1-a.ogg"), "other");
  await expect(importArchive(folder, to.db, to.audio)).rejects.toThrow(
    "holds audio already"
  );
});

test("an archive short of the rows the manifest counted is refused", async () => {
  const { folder } = await exported();
  const path = join(folder, "manifest.json");
  const manifest = z
    .looseObject({ counts: z.record(z.string(), z.number()) })
    .parse(await Bun.file(path).json());
  manifest.counts.conversations = 2;
  await writeFile(path, JSON.stringify(manifest));
  const to = target();
  await expect(importArchive(folder, to.db, to.audio)).rejects.toThrow(
    "archive.sqlite is not as counted (conversations): nothing was changed"
  );
  expect(existsSync(to.db)).toBe(false);
  expect(existsSync(to.audio)).toBe(false);
});

test("failed and successful imports leave existing staging files alone", async () => {
  const to = target();
  const audio = `${to.audio}.importing`;
  const db = `${to.db}.importing`;
  await mkdir(audio, { recursive: true });
  await writeFile(join(audio, "keep"), "audio");
  await writeFile(db, "database");
  await expect(
    importArchive(join(dir, "absent"), to.db, to.audio)
  ).rejects.toThrow("ENOENT");
  expect(await fs.readFile(join(audio, "keep"), "utf-8")).toBe("audio");
  const { folder } = await exported();
  await importArchive(folder, to.db, to.audio);
  expect(await fs.readFile(join(audio, "keep"), "utf-8")).toBe("audio");
  expect(await fs.readFile(db, "utf-8")).toBe("database");
});

test("a changed file is refused before anything is written", async () => {
  const { folder } = await exported();
  await writeFile(join(folder, "audio/blocks/s/1-a.ogg"), "spEech");
  const to = target();
  await expect(importArchive(folder, to.db, to.audio)).rejects.toThrow(
    "audio/blocks/s/1-a.ogg is not as exported: nothing was changed"
  );
  expect(existsSync(to.db)).toBe(false);
  expect(existsSync(to.audio)).toBe(false);
  expect(
    (await readdir(dirname(to.audio))).filter((p) =>
      p.startsWith(".importing-")
    )
  ).toEqual([]);
});

test("an import waits for the server to stop; the command answers one JSON line", async () => {
  const { folder } = await exported();
  const to = target();
  await mkdir(join(to.db, ".."), { recursive: true });
  const lock = holdArchive(to.db);
  await expect(importArchive(folder, to.db, to.audio)).rejects.toThrow(
    "another server holds"
  );
  lock.close();
  const lines: string[] = [];
  const { log } = console;
  console.log = (line: string) => lines.push(line);
  try {
    const vars = { AUDIO_DIR: to.audio, DATABASE_PATH: to.db };
    expect(
      await runCommand(["import", folder], vars, ARCHIVE_COPY_WORKER_URL)
    ).toBe(0);
    expect(
      await runCommand(["import", folder], vars, ARCHIVE_COPY_WORKER_URL)
    ).toBe(1);
    expect(
      await runCommand(["export", folder], vars, ARCHIVE_COPY_WORKER_URL)
    ).toBe(1);
    // A folder that isn't there is a failure, never "occupied".
    expect(
      await runCommand(
        ["import", join(folder, "missing")],
        { AUDIO_DIR: target().audio, DATABASE_PATH: target().db },
        ARCHIVE_COPY_WORKER_URL
      )
    ).toBe(1);
  } finally {
    console.log = log;
  }
  expect(JSON.parse(lines[0] ?? "")).toMatchObject({ files: 2, ok: true });
  // This computer's recordings, then the export's own folder: both already hold something.
  expect(JSON.parse(lines[1] ?? "")).toMatchObject({
    occupied: true,
    ok: false,
  });
  expect(JSON.parse(lines[2] ?? "")).toMatchObject({
    occupied: true,
    ok: false,
  });
  expect(JSON.parse(lines[3] ?? "")).not.toHaveProperty("occupied");
});

test("import refuses occupied non-conversation owner tables, WAL-only rows, unknown schemas, and corrupt DBs without touching destination", async () => {
  const { folder, totals } = await exported();
  const makeMigrated = async () => {
    const to = target();
    await mkdir(join(to.db, ".."), { recursive: true });
    const db = connect(to.db);
    migrateDb(db);
    return { db, to };
  };

  // 1. Clean freshly-migrated empty DB and 0-byte file still import cleanly.
  const emptyMigrated = await makeMigrated();
  emptyMigrated.db.$client.close(true);
  expect(
    await importArchive(folder, emptyMigrated.to.db, emptyMigrated.to.audio)
  ).toStrictEqual(restoredOf(totals));

  const zeroByte = target();
  await mkdir(join(zeroByte.db, ".."), { recursive: true });
  await writeFile(zeroByte.db, "");
  expect(
    await importArchive(folder, zeroByte.db, zeroByte.audio)
  ).toStrictEqual(restoredOf(totals));

  // 2. Quiet-ranges-only destination (with existing audio) is refused and untouched.
  const quietOnly = await makeMigrated();
  const qId = randomUUID();
  quietOnly.db
    .insert(quietRanges)
    .values({
      endedAt: new Date(2000),
      id: qId,
      source: "com.apple.dictation",
      startedAt: new Date(1000),
    })
    .run();
  quietOnly.db.$client.close(true);
  await mkdir(quietOnly.to.audio, { recursive: true });
  await writeFile(join(quietOnly.to.audio, "keep.ogg"), "existing");
  await expect(
    importArchive(folder, quietOnly.to.db, quietOnly.to.audio)
  ).rejects.toThrow("quiet_ranges");
  expect(await Bun.file(join(quietOnly.to.audio, "keep.ogg")).text()).toBe(
    "existing"
  );
  const qCheck = connect(quietOnly.to.db, { readonly: true });
  expect(countRows(qCheck, quietRanges)).toBe(1);
  qCheck.$client.close(true);

  // 3. Timeline-only destination is refused and untouched.
  const timelineOnly = await makeMigrated();
  timelineOnly.db
    .insert(timelineSpans)
    .values({
      endAt: new Date(2000),
      facts: {
        audible: [],
        breaks: [],
        pauses: [],
        speech: [],
        unanalyzed: [],
      },
      firstPage: 1,
      sourceId: "dev1",
      startAt: new Date(1000),
    })
    .run();
  timelineOnly.db.$client.close(true);
  await expect(
    importArchive(folder, timelineOnly.to.db, timelineOnly.to.audio)
  ).rejects.toThrow("timeline_spans");
  const tCheck = connect(timelineOnly.to.db, { readonly: true });
  expect(countRows(tCheck, timelineSpans)).toBe(1);
  tCheck.$client.close(true);

  // 4. Apple-health-only destination is refused and untouched.
  const healthOnly = await makeMigrated();
  healthOnly.db
    .insert(appleHealth)
    .values({
      endAt: new Date(2000),
      id: randomUUID(),
      kind: "sleep",
      startAt: new Date(1000),
    })
    .run();
  healthOnly.db.$client.close(true);
  await expect(
    importArchive(folder, healthOnly.to.db, healthOnly.to.audio)
  ).rejects.toThrow("apple_health");
  const hCheck = connect(healthOnly.to.db, { readonly: true });
  expect(countRows(hCheck, appleHealth)).toBe(1);
  hCheck.$client.close(true);

  // 5. WAL-backed destination (crash-left -wal without -shm holding the only owner row) is refused and preserved.
  const walLive = await makeMigrated();
  walLive.db.$client.run("pragma wal_checkpoint(truncate)");
  walLive.db.$client.run("pragma wal_autocheckpoint = 0");
  walLive.db
    .insert(quietRanges)
    .values({
      endedAt: new Date(5000),
      id: randomUUID(),
      source: "playback",
      startedAt: new Date(4000),
    })
    .run();
  const walCrash = target();
  await mkdir(join(walCrash.db, ".."), { recursive: true });
  await copyFile(walLive.to.db, walCrash.db);
  await copyFile(`${walLive.to.db}-wal`, `${walCrash.db}-wal`);
  walLive.db.$client.close(true);
  expect(statSync(`${walCrash.db}-wal`).size).toBeGreaterThan(0);
  expect(existsSync(`${walCrash.db}-shm`)).toBe(false);
  await expect(
    importArchive(folder, walCrash.db, walCrash.audio)
  ).rejects.toThrow("quiet_ranges");
  const wCheck = connect(walCrash.db);
  expect(countRows(wCheck, quietRanges)).toBe(1);
  wCheck.$client.close(true);

  // 6. Unknown/newer schema destination (even with 0 rows) is refused and untouched.
  const unknownSchema = target();
  await mkdir(join(unknownSchema.db, ".."), { recursive: true });
  const raw = new Database(unknownSchema.db, { create: true });
  raw.run("create table future_owner_data (id text primary key)");
  raw.close();
  await expect(
    importArchive(folder, unknownSchema.db, unknownSchema.audio)
  ).rejects.toThrow("unexpected tables: future_owner_data");
  expect(existsSync(unknownSchema.audio)).toBe(false);

  // 7. Corrupt / non-SQLite file at destination fails closed and is untouched.
  const corrupt = target();
  await mkdir(join(corrupt.db, ".."), { recursive: true });
  await writeFile(corrupt.db, "not a sqlite file");
  await expect(
    importArchive(folder, corrupt.db, corrupt.audio)
  ).rejects.toThrow("nothing was changed");
  expect(await Bun.file(corrupt.db).text()).toBe("not a sqlite file");
  expect(existsSync(corrupt.audio)).toBe(false);
});

test("voice-a-polish-resumable-backup: an interrupted staging export reuses published chunks and restores", async () => {
  const folder = join(dir, `resumed-${randomUUID()}`);
  const extra = join(dir, "audio/blocks/s/3-c.ogg");
  await writeFile(extra, "second chunk");
  const copied: string[] = [];
  let firstChunk = "";
  const original = fs.copyFile;
  let fail = true;
  const copy = spyOn(fs, "copyFile").mockImplementation((from, to, flags) => {
    const source = String(from);
    copied.push(source);
    if (source.endsWith(".ogg")) {
      if (!firstChunk) {
        firstChunk = source.split("/").at(-1) ?? "";
      } else if (fail && !source.endsWith(firstChunk)) {
        return Promise.reject(new Error("interrupted copy"));
      }
    }
    return original(from, to, flags);
  });
  try {
    await expect(
      exportArchive(
        env.db,
        join(dir, "audio"),
        folder,
        ARCHIVE_COPY_WORKER_URL,
        undefined,
        true
      )
    ).rejects.toThrow("interrupted copy");
    const archive = statSync(join(folder, "archive.sqlite"));
    expect(existsSync(join(folder, "audio/blocks/s", firstChunk))).toBe(true);
    copied.length = 0;
    fail = false;
    const totals = await exportArchive(
      env.db,
      join(dir, "audio"),
      folder,
      ARCHIVE_COPY_WORKER_URL,
      undefined,
      true
    );
    expect(copied.some((path) => path.endsWith(firstChunk))).toBe(false);
    expect(statSync(join(folder, "archive.sqlite")).ino).toBe(archive.ino);
    const to = target();
    expect(await importArchive(folder, to.db, to.audio)).toStrictEqual(
      restoredOf(totals)
    );
    expect(await Bun.file(join(to.audio, "blocks/s/3-c.ogg")).text()).toBe(
      "second chunk"
    );
  } finally {
    copy.mockRestore();
    await rm(extra, { force: true });
  }
});

describe("streamed backup traversal", () => {
  it("voice-queue-and-backup-bounded: export streams directory entries", async () => {
    const read = spyOn(fs, "readdir");
    try {
      await exportArchive(
        env.db,
        join(dir, "audio"),
        join(dir, `streamed-${randomUUID()}`),
        ARCHIVE_COPY_WORKER_URL
      );
      expect(
        read.mock.calls.some(
          ([, options]) =>
            typeof options === "object" &&
            options !== null &&
            "recursive" in options
        )
      ).toBe(false);
    } finally {
      read.mockRestore();
    }
  });
});

const storedNotes = (
  db: typeof env.db
): (typeof voiceNoteHearings.$inferSelect)[] =>
  db.select().from(voiceNoteHearings).orderBy(voiceNoteHearings.key).all();
const sampleLimit = 10;
describe("historical audio evidence", () => {
  it("refuses a readable but changed archive on resume", async (): Promise<void> => {
    const { folder } = await exported();
    const staged = new Database(join(folder, "archive.sqlite"));
    staged.run("delete from voice_note_hearings");
    staged.close();
    await expect(
      exportArchive(
        env.db,
        join(dir, "audio"),
        folder,
        ARCHIVE_COPY_WORKER_URL,
        undefined,
        true
      )
    ).rejects.toThrow("Staged archive differs");
  });
  it("preserves missing timing, paid seconds and stored samples across export/import (including pre-rename lifelog manifests)", async (): Promise<void> => {
    const { folder } = await exported();
    // Pre-rename exports written with app: "lifelog" must still restore cleanly.
    const manifestPath = join(folder, "manifest.json");
    const manifest = z
      .record(z.string(), z.unknown())
      .parse(await Bun.file(manifestPath).json());
    await writeFile(
      manifestPath,
      `${JSON.stringify({ ...manifest, app: "lifelog" }, null, 2)}\n`
    );
    const to = target();
    await importArchive(folder, to.db, to.audio);
    const restored = connect(to.db);
    try {
      expect(storedNotes(restored)).toStrictEqual(storedNotes(env.db));
      expect(
        storedNotes(restored).map((note) => note.words ?? "absent")
      ).toStrictEqual([[], "absent"]);
      const expectedSamples = env.db
        .select()
        .from(voiceSamples)
        .orderBy(voiceSamples.createdAt, voiceSamples.id)
        .all()
        .filter((row) => row.speakerLabel === "historic");
      const restoredSamples = restored
        .select()
        .from(voiceSamples)
        .orderBy(voiceSamples.createdAt, voiceSamples.id)
        .all()
        .filter((row) => row.speakerLabel === "historic");
      expect(restoredSamples).toStrictEqual(expectedSamples);
      // Untimed samples without matching turns stay stored in voice_samples but are excluded from the turn-timed voice map query.
      expect(
        readNamedVoiceSamples(restored, sampleLimit).filter(
          (row) => row.sample.speakerLabel === "historic"
        )
      ).toStrictEqual([]);
    } finally {
      restored.$client.close(true);
    }
  });
});

describe("import --replace-bootstrap (fresh-install Move Life)", () => {
  it("replaces a startup-bootstrap-only DB and empty daily audio/archive snapshot cleanly", async (): Promise<void> => {
    const { folder, totals } = await exported();
    const to = target();
    await mkdir(join(to.audio, "archive"), { recursive: true });
    await writeFile(
      join(to.audio, "archive", "2026-12-26-deadbeef.sqlite"),
      "empty-daily-snapshot"
    );
    const db = connect(to.db);
    migrateDb(db);
    db.insert(events)
      .values({
        at: new Date(1_700_000_000_000),
        fields: {},
        name: "server.boot",
        source: "server",
      })
      .run();
    db.insert(changeLog)
      .values({ at: new Date(1_700_000_000_000), kind: "boot", ref: "self" })
      .run();
    db.insert(processingSwitches)
      .values({
        ai: true,
        openAppAfterMinutes: 60,
        transcription: true,
        updatedAt: new Date(1_700_000_000_000),
      })
      .run();
    db.insert(backupFiles)
      .values({
        bytes: 20,
        createdAt: new Date(1_700_000_000_000),
        key: "archive/2026-12-26-deadbeef.sqlite",
        kind: "archive",
        name: "2026-12-26",
        sha256: "deadbeef",
        sourceId: "server",
      })
      .run();
    db.$client.close(true);

    // Without --replace-bootstrap, standard import still refuses.
    await expect(importArchive(folder, to.db, to.audio)).rejects.toThrow(
      "holds an archive already"
    );

    // With --replace-bootstrap via CLI `runCommand`, replaces cleanly.
    const lines: string[] = [];
    const logSpy = spyOn(console, "log").mockImplementation((line: string) => {
      lines.push(line);
    });
    try {
      const code = await runCommand(
        ["import", folder, "--replace-bootstrap"],
        { AUDIO_DIR: to.audio, DATABASE_PATH: to.db },
        ARCHIVE_COPY_WORKER_URL
      );
      expect(code).toBe(0);
    } finally {
      logSpy.mockRestore();
    }
    expect(JSON.parse(lines.at(-1) ?? "")).toMatchObject({
      files: totals.files,
      ok: true,
    });
    expect(
      existsSync(join(to.audio, "archive", "2026-12-26-deadbeef.sqlite"))
    ).toBe(false);
    expect(existsSync(join(to.audio, "blocks", "s", "1-a.ogg"))).toBe(true);
  });

  it("refuses with OccupiedError when real owner data (apple_health, people, or pack backup_files) exists and leaves destination intact", async (): Promise<void> => {
    const { folder } = await exported();

    // Case 1: apple_health row + bootstrap tables + daily archive snapshot
    const healthTarget = target();
    await mkdir(join(healthTarget.audio, "archive"), { recursive: true });
    await writeFile(
      join(healthTarget.audio, "archive", "2026-12-26-keep.sqlite"),
      "keep-me"
    );
    const hdb = connect(healthTarget.db);
    migrateDb(hdb);
    hdb
      .insert(appleHealth)
      .values({
        endAt: new Date(2000),
        id: randomUUID(),
        kind: "sleep",
        startAt: new Date(1000),
      })
      .run();
    hdb.$client.close(true);

    await expect(
      importArchive(folder, healthTarget.db, healthTarget.audio, {
        replaceBootstrap: true,
      })
    ).rejects.toThrow("apple_health");
    expect(
      await Bun.file(
        join(healthTarget.audio, "archive", "2026-12-26-keep.sqlite")
      ).text()
    ).toBe("keep-me");
    const hCheck = connect(healthTarget.db, { readonly: true });
    expect(countRows(hCheck, appleHealth)).toBe(1);
    hCheck.$client.close(true);

    // Case 2: backup_files holding a real Pendant pack (`kind = 'pack'`) is refused too.
    const packTarget = target();
    await mkdir(dirname(packTarget.db), { recursive: true });
    const pdb = connect(packTarget.db);
    migrateDb(pdb);
    pdb.$client.run(
      "insert into backup_files (key, kind, source_id, name, sha256, bytes, created_at) values ('raw/p1/0001.pack', 'pack', 'p1', '0001', 'abc', 100, 1700000000000)"
    );
    pdb.$client.close(true);
    await expect(
      importArchive(folder, packTarget.db, packTarget.audio, {
        replaceBootstrap: true,
      })
    ).rejects.toThrow("backup_files");

    // Case 3: real audio file beside archive/ is refused and left untouched.
    const audioTarget = target();
    await mkdir(join(audioTarget.audio, "archive"), { recursive: true });
    await mkdir(join(audioTarget.audio, "blocks", "s"), { recursive: true });
    await writeFile(
      join(audioTarget.audio, "archive", "2026-12-26-snap.sqlite"),
      "snap"
    );
    await writeFile(
      join(audioTarget.audio, "blocks", "s", "existing.ogg"),
      "real-recording"
    );
    await expect(
      importArchive(folder, audioTarget.db, audioTarget.audio, {
        replaceBootstrap: true,
      })
    ).rejects.toThrow("holds audio already");
    expect(
      await Bun.file(
        join(audioTarget.audio, "blocks", "s", "existing.ogg")
      ).text()
    ).toBe("real-recording");
  });
});

describe("importArchive computer-call purge & crash recovery", () => {
  const buildPreMigrationExport = async () => {
    const src = target();
    const folder = join(dir, `pre-mig-${randomUUID()}`);
    await mkdir(dirname(src.db), { recursive: true });
    await mkdir(src.audio, { recursive: true });
    const db = connect(src.db);
    migrateDb(db);
    const now = new Date("2026-12-25T10:00:00.000Z").getTime();
    const penAudio = new Uint8Array([1, 2, 3, 4]);
    const compBlockAudio = new Uint8Array([5, 6, 7, 8]);
    const compLegacyAudio = new Uint8Array([9, 10, 11, 12]);
    const penKey = "blocks/dev1/1-pen.ogg";
    const compBlockKey = "blocks/computer:mac-1/1-comp.ogg";
    const compLegacyKey = "jobs/computer-non-prefix.ogg";
    for (const [k, b] of [
      [penKey, penAudio],
      [compBlockKey, compBlockAudio],
      [compLegacyKey, compLegacyAudio],
    ] as const) {
      await mkdir(dirname(join(src.audio, k)), { recursive: true });
      await writeFile(join(src.audio, k), b);
    }
    db.$client.run(
      "insert into sources (id, created_at, updated_at) values ('dev1', ?, ?), ('computer:mac-1', ?, ?)",
      [now, now, now, now]
    );
    const insertJob = db.$client.query(
      `insert into transcription_jobs
        (id, source_id, object_key, audio_sha256, state, capture_start, capture_end, admitted_at, billable_seconds, prepared_duration_seconds, settings, settings_hash, created_at, updated_at)
       values (?, ?, ?, ?, 'completed', ?, ?, ?, 5.0, 5.0, '{"keyterms":[],"languageCode":null,"numSpeakers":null}', 'sh', ?, ?)`
    );
    insertJob.run(
      randomUUID(),
      "dev1",
      penKey,
      sha256Hex(penAudio),
      now,
      now + 5000,
      now,
      now,
      now
    );
    insertJob.run(
      randomUUID(),
      "computer:mac-1",
      compBlockKey,
      sha256Hex(compBlockAudio),
      now,
      now + 5000,
      now,
      now,
      now
    );
    insertJob.run(
      randomUUID(),
      "computer:mac-1",
      compLegacyKey,
      sha256Hex(compLegacyAudio),
      now + 5000,
      now + 8000,
      now,
      now,
      now
    );
    try {
      await exportArchive(db, src.audio, folder, ARCHIVE_COPY_WORKER_URL);
    } finally {
      db.$client.close(true);
    }
    return { compBlockKey, compLegacyKey, folder, penKey };
  };

  test("normal import and crash-after-audio-install retry (kept = true) both purge computer:* rows and audio including non-prefix keys", async () => {
    const { compBlockKey, compLegacyKey, folder, penKey } =
      await buildPreMigrationExport();

    // 1. Normal import (`kept = false`).
    const normal = target();
    await importArchive(folder, normal.db, normal.audio);
    expect(await Bun.file(join(normal.audio, penKey)).exists()).toBe(true);
    expect(await Bun.file(join(normal.audio, compBlockKey)).exists()).toBe(
      false
    );
    expect(await Bun.file(join(normal.audio, compLegacyKey)).exists()).toBe(
      false
    );
    expect(
      await Bun.file(
        join(dirname(normal.db), COMPUTER_CALL_AUDIO_PURGE_PENDING)
      ).exists()
    ).toBe(false);
    const check = connect(normal.db, { readonly: true });
    expect(
      check.$client
        .query<{ n: number }, []>(
          "select count(*) as n from transcription_jobs where source_id like 'computer:%'"
        )
        .get()?.n
    ).toBe(0);
    expect(
      check.$client
        .query<{ n: number }, []>(
          "select count(*) as n from transcription_jobs where source_id = 'dev1'"
        )
        .get()?.n
    ).toBe(1);
    check.$client.close(true);

    // 2. Crash after `audioDir` was moved into place, before `databasePath` was installed (`kept = true` retry),
    //    over a POPULATED bootstrap destination DB (`change_log`, `processing_switches`, `events`, `backup_files`
    //    `kind = 'archive'`) with an intervening voice-server boot calling `removeComputerCallAudio`!
    const { markImportAudioStaged, removeComputerCallAudio } =
      await import("../store/index");
    const retry = target();
    await mkdir(dirname(retry.db), { recursive: true });
    const bootDb = connect(retry.db);
    migrateDb(bootDb);
    const bootAt = new Date("2026-12-28T00:00:00.000Z");
    bootDb
      .insert(events)
      .values({ at: bootAt, fields: {}, name: "server.boot", source: "server" })
      .run();
    bootDb
      .insert(changeLog)
      .values({ at: bootAt, kind: "boot", ref: "self" })
      .run();
    bootDb
      .insert(processingSwitches)
      .values({
        ai: true,
        openAppAfterMinutes: 60,
        transcription: true,
        updatedAt: bootAt,
      })
      .run();
    bootDb
      .insert(backupFiles)
      .values({
        bytes: 20,
        createdAt: bootAt,
        key: "archive/2026-12-28.sqlite",
        kind: "archive",
        name: "2026-12-28.sqlite",
        sha256: "abc",
        sourceId: "server",
      })
      .run();
    bootDb.$client.close(true);
    await markImportAudioStaged(dirname(retry.db), 123_456);
    for (const rel of [penKey, compBlockKey, compLegacyKey]) {
      const dst = join(retry.audio, rel);
      await mkdir(dirname(dst), { recursive: true });
      await writeFile(dst, await Bun.file(join(folder, "audio", rel)).bytes());
    }
    // Simulate an intervening voice-server boot creating a daily snapshot under `archive/` alongside staged audio.
    await mkdir(join(retry.audio, "archive"), { recursive: true });
    await writeFile(
      join(retry.audio, "archive", "2026-12-28.sqlite"),
      "bootstrap-daily-snap"
    );
    // Intervening boot against a populated bootstrap DB sees application_id !== importId and must NOT delete staged audio!
    const intervening = await removeComputerCallAudio(retry.db, retry.audio);
    expect(intervening.removed).toBe(0);
    expect(await Bun.file(join(retry.audio, compBlockKey)).exists()).toBe(true);
    expect(await Bun.file(join(retry.audio, compLegacyKey)).exists()).toBe(
      true
    );

    // Unrelated non-`archive/` audio is still refused even with `replaceBootstrap: true`.
    const stray = join(retry.audio, "blocks", "other", "stray.ogg");
    await mkdir(dirname(stray), { recursive: true });
    await writeFile(stray, "stray-audio");
    await expect(
      importArchive(folder, retry.db, retry.audio, { replaceBootstrap: true })
    ).rejects.toThrow("holds audio already");
    await rm(stray, { force: true });

    // Retried import with replaceBootstrap ignores the bootstrap `archive/` snapshot, sees exact staged audio
    // (`audioThere() === true`), commits DB, clears marker, and cleans computer audio.
    await importArchive(folder, retry.db, retry.audio, {
      replaceBootstrap: true,
    });
    expect(await Bun.file(join(retry.audio, penKey)).exists()).toBe(true);
    expect(await Bun.file(join(retry.audio, compBlockKey)).exists()).toBe(
      false
    );
    expect(await Bun.file(join(retry.audio, compLegacyKey)).exists()).toBe(
      false
    );
    expect(
      await Bun.file(
        join(dirname(retry.db), COMPUTER_CALL_AUDIO_PURGE_PENDING)
      ).exists()
    ).toBe(false);
  });

  test("post-commit audio cleanup failure against a bootstrap destination still succeeds the import and resumes cleanly on next boot", async () => {
    const { removeComputerCallAudio } = await import("../store/index");
    const { compBlockKey, compLegacyKey, folder, penKey } =
      await buildPreMigrationExport();
    const boot = target();
    await mkdir(dirname(boot.db), { recursive: true });
    await mkdir(join(boot.audio, "archive"), { recursive: true });
    await writeFile(
      join(boot.audio, "archive", "2026-12-28-snap.sqlite"),
      "bootstrap-snap"
    );
    const bdb = connect(boot.db);
    migrateDb(bdb);
    bdb.$client.close(true);

    // Inject post-commit cleanup failure: committed DB rename must NOT throw "nothing was changed"!
    const res = await importArchive(folder, boot.db, boot.audio, {
      cleanupAudio: () => Promise.reject(new Error("simulated EBUSY")),
      replaceBootstrap: true,
    });
    expect(res.files).toBeGreaterThan(0);
    // Pending manifest stays beside databasePath so next boot resumes and deletes all purged keys.
    expect(
      await Bun.file(
        join(dirname(boot.db), COMPUTER_CALL_AUDIO_PURGE_PENDING)
      ).exists()
    ).toBe(true);
    expect(await Bun.file(join(boot.audio, compLegacyKey)).exists()).toBe(true);

    // Next voice-server boot completes cleanup cleanly!
    const resumed = await removeComputerCallAudio(boot.db, boot.audio);
    expect(resumed.removed).toBe(2);
    expect(await Bun.file(join(boot.audio, penKey)).exists()).toBe(true);
    expect(await Bun.file(join(boot.audio, compBlockKey)).exists()).toBe(false);
    expect(await Bun.file(join(boot.audio, compLegacyKey)).exists()).toBe(
      false
    );
    expect(
      await Bun.file(
        join(dirname(boot.db), COMPUTER_CALL_AUDIO_PURGE_PENDING)
      ).exists()
    ).toBe(false);
  });
});
