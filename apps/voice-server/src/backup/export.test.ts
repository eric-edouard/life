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
// biome-ignore lint/performance/noNamespaceImport: spies replace the real module functions.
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
import { join } from "node:path";
import { EMBEDDER_DIMENSIONS } from "@life/server/src/core/embedder";
import { connect, countRows, holdArchive, migrateDb } from "@voice/db";
import {
  appleHealth,
  conversations,
  quietRanges,
  timelineSpans,
  voiceSamples,
} from "@voice/db/schema";
import { sql } from "drizzle-orm";
import { searchFor } from "../search/search";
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
const target = () => {
  const at = join(dir, `install-${randomUUID()}`);
  return { audio: join(at, "audio"), db: join(at, "archive.sqlite") };
};

test("voice-restic-round-trip, voice-backup-restore-search: an export restores archive, audio and rebuilds search", async () => {
  const { folder, totals } = await exported();
  const manifest = await Bun.file(join(folder, "manifest.json")).json();
  expect(Object.keys(manifest.files).sort()).toStrictEqual([
    "archive.sqlite",
    "audio/blocks/s/1-a.ogg",
  ]);
  expect(manifest).toMatchObject({ app: "lifelog", format: 1 });
  expect(manifest.counts.conversations).toBe(1);
  expect(totals.files).toBe(2);
  // Refused over anything there.
  await expect(
    exportArchive(env.db, join(dir, "audio"), folder, ARCHIVE_COPY_WORKER_URL)
  ).rejects.toThrow("is not empty");

  const to = target();
  expect(await importArchive(folder, to.db, to.audio)).toStrictEqual(totals);
  expect(await readdir(join(to.audio, "blocks/s"))).toStrictEqual(["1-a.ogg"]);
  const db = connect(to.db);
  expect(countRows(db, conversations)).toBe(1);
  expect(db.select().from(conversations).get()?.ownerTitle).toBe(
    "Still in WAL"
  );
  expect(db.select().from(voiceSamples).get()?.embedding).toStrictEqual([
    0.2, 0.8,
  ]);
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
  expect(existsSync(`${to.db}.importing`)).toBe(false);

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
  const manifest = await Bun.file(path).json();
  manifest.counts.conversations = 2;
  await writeFile(path, JSON.stringify(manifest));
  const to = target();
  await expect(importArchive(folder, to.db, to.audio)).rejects.toThrow(
    "archive.sqlite is not as counted (conversations): nothing was changed"
  );
  expect(existsSync(to.db)).toBe(false);
  expect(existsSync(to.audio)).toBe(false);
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
  expect(existsSync(`${to.audio}.importing`)).toBe(false);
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
  } finally {
    console.log = log;
  }
  expect(JSON.parse(lines[0] ?? "")).toMatchObject({ files: 2, ok: true });
  expect(JSON.parse(lines[1] ?? "")).toMatchObject({ ok: false });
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
  ).toStrictEqual(totals);

  const zeroByte = target();
  await mkdir(join(zeroByte.db, ".."), { recursive: true });
  await writeFile(zeroByte.db, "");
  expect(
    await importArchive(folder, zeroByte.db, zeroByte.audio)
  ).toStrictEqual(totals);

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
  const original = fs.copyFile;
  let fail = true;
  const copy = spyOn(fs, "copyFile").mockImplementation((from, to, flags) => {
    copied.push(String(from));
    if (fail && String(from).endsWith("3-c.ogg")) {
      return Promise.reject(new Error("interrupted copy"));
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
    expect(existsSync(join(folder, "audio/blocks/s/1-a.ogg"))).toBe(true);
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
    expect(copied.some((path) => path.endsWith("1-a.ogg"))).toBe(false);
    expect(statSync(join(folder, "archive.sqlite")).ino).toBe(archive.ino);
    const to = target();
    expect(await importArchive(folder, to.db, to.audio)).toStrictEqual(totals);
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
