import { Database } from "bun:sqlite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import { connect, countRows } from "@voice/db";
import {
  backupFiles,
  searchPassages,
  transcriptionJobs,
} from "@voice/db/schema";
import { Glob } from "bun";
import { eq } from "drizzle-orm";
import { z } from "zod";

import {
  mapJob,
  OWNER_TOKEN,
  oggOpus,
  testConfig,
  testDb,
} from "../../test-support/testing";
import { createApp, LISTENER } from "../app";
import { services } from "../services";
import { diskAudioStore, memoryAudioStore } from "../store/audio/audio-store";
import { loadRecordingChoices } from "../store/audio/recording-choices";
import { archiveFile, rowsIn } from "../store/housekeeping/archive";
import { ARCHIVE_COPY_WORKER_URL } from "../worker-urls";
import { copyArchive } from "./archive-copy";
import { backupStatus, snapshotArchive } from "./backup";
import { exportArchive, importArchive } from "./export";

const scratch = join(tmpdir(), randomUUID());
let env: Awaited<ReturnType<typeof testDb>>;
beforeAll(async () => {
  env = testDb();
  await mkdir(join(scratch, "source", "jobs"), { recursive: true });
});
afterAll(async () => {
  env.drop();
  await rm(scratch, { recursive: true, force: true });
});
beforeEach(() => env.reset());

const auth = { Authorization: `Bearer ${OWNER_TOKEN}` };
const SOURCE = "pendant-1";
const setup = () => {
  const audioStore = memoryAudioStore();
  const s = services(testConfig("http://127.0.0.1:1"), env.db, {
    audio: audioStore,
  });
  return Object.assign(createApp(s), { audioStore });
};
type App = ReturnType<typeof setup>;
const HeldBackup = z.object({
  keptLess: z.array(z.tuple([z.number(), z.number().nullable()])).optional(),
  latestSnapshot: z
    .object({
      bytes: z.number(),
      date: z.string(),
      sha256: z.string(),
      uploadedAt: z.string(),
    })
    .optional(),
  packs: z.array(
    z.object({
      bytes: z.number(),
      name: z.string(),
      sha256: z.string(),
    })
  ),
});
const put = (
  app: ReturnType<typeof createApp>,
  path: string,
  bytes: Uint8Array<ArrayBuffer>,
  sha = sha256Hex(bytes)
) =>
  app.request(path, {
    body: bytes,
    headers: { ...auth, "X-Content-Sha256": sha },
    method: "PUT",
  });
const pack = (size = 1000) => crypto.getRandomValues(new Uint8Array(size));
const held = async (app: App) =>
  HeldBackup.parse(
    await (await app.request(`/backup/${SOURCE}`, { headers: auth })).json()
  );

function completedJob(
  seconds = 60,
  objectKey: string | null = null,
  data = oggOpus(seconds)
) {
  const [job] = env.db
    .insert(transcriptionJobs)
    .values({
      audioSha256: sha256Hex(data),
      billableSeconds: seconds,
      objectKey,
      preparedDurationSeconds: seconds,
      settings: { keyterms: [], languageCode: null, numSpeakers: null },
      settingsHash: randomUUID(),
      state: "completed",
    })
    .returning()
    .all();
  return { data, id: job?.id ?? "", sha: sha256Hex(data) };
}

test("a pack is stored once by content, listed, and refused when its hash is wrong", async () => {
  const app = setup();
  const bytes = pack();
  const path = `/backup/packs/${SOURCE}/p0000000010`;
  expect(await (await put(app, path, bytes)).json()).toEqual({ stored: true });
  expect(await (await put(app, path, bytes)).json()).toEqual({ stored: false });
  expect(app.audioStore.writes).toBe(1);
  const sha = sha256Hex(bytes);
  expect([...app.audioStore.objects.keys()]).toEqual([
    `raw/${SOURCE}/p0000000010-${sha}.pack`,
  ]);
  expect((await held(app)).packs).toEqual([
    { bytes: 1000, name: "p0000000010", sha256: sha },
  ]);

  const wrong = await put(app, `/backup/packs/${SOURCE}/p2`, pack(), sha);
  expect(wrong.status).toBe(400);
  expect(app.audioStore.writes).toBe(1);
});

test("an audio store that is down records nothing, and the pack goes in when it is back", async () => {
  const app = setup();
  const bytes = pack();
  app.audioStore.down = true;
  const down = await put(app, `/backup/packs/${SOURCE}/p1`, bytes);
  expect(down.status).toBe(503);
  expect(env.db.select().from(backupFiles).all()).toHaveLength(0);
  app.audioStore.down = false;
  expect((await put(app, `/backup/packs/${SOURCE}/p1`, bytes)).status).toBe(
    200
  );
  expect((await held(app)).packs).toHaveLength(1);
});

test("an imported recording's held audio lists only its own completed jobs whose audio the store holds intact", async () => {
  const app = setup();
  const imported = (
    seconds: number,
    key: string | null,
    source = "import:old-1"
  ) => {
    const job = completedJob(seconds, key);
    mapJob(env.db, job.id, [[1000 * seconds, 1000 * seconds + 500]]);
    env.db
      .update(transcriptionJobs)
      .set({ sourceId: source })
      .where(eq(transcriptionJobs.id, job.id))
      .run();
    return job;
  };
  const stored = imported(1, "jobs/a.ogg");
  app.audioStore.objects.set("jobs/a.ogg", stored.data);
  imported(2, "jobs/lost.ogg"); // recorded as stored, gone from the store
  imported(3, null); // never sent
  imported(5, "jobs/bad.ogg");
  app.audioStore.objects.set("jobs/bad.ogg", new Uint8Array([1, 2, 3])); // not the job's hash
  app.audioStore.objects.set(
    "jobs/other.ogg",
    imported(4, "jobs/other.ogg", "import:old-2").data
  );
  const read = () =>
    app.request("/imported-recordings/old-1/audio", { headers: auth });
  expect(await (await read()).json()).toEqual({
    jobs: [{ jobId: stored.id, segments: [[1000, 1500]] }],
  });
  const none = await app.request("/imported-recordings/old-9/audio", {
    headers: auth,
  });
  expect(await none.json()).toEqual({ jobs: [] });
  app.audioStore.down = true;
  expect((await read()).status).toBe(503);
});

test("source.sqlite keeps one snapshot per date and the last 7 dates", async () => {
  const app = setup();
  const path = `/backup/source-db/${SOURCE}`;
  // Eight older dates, then two uploads today: the second replaces the first.
  for (let day = 1; day <= 8; day += 1) {
    const bytes = pack(200);
    await put(app, path, bytes);
    env.db
      .update(backupFiles)
      .set({ name: `2026-09-0${day}` })
      .where(eq(backupFiles.sha256, sha256Hex(bytes)))
      .run();
  }
  const first = pack(300);
  const second = pack(400);
  await put(app, path, first);
  await put(app, path, second);
  const rows = env.db.select().from(backupFiles).all();
  expect(rows.map((r) => r.name).sort()).toEqual([
    "2026-09-03",
    "2026-09-04",
    "2026-09-05",
    "2026-09-06",
    "2026-09-07",
    "2026-09-08",
    rows.find((r) => r.sha256 === sha256Hex(second))?.name ?? "",
  ]);
  expect(app.audioStore.objects.size).toBe(7);
  const { latestSnapshot } = await held(app);
  expect(latestSnapshot?.sha256).toBe(sha256Hex(second));
  expect(latestSnapshot?.bytes).toBe(400);
  // The same bytes again change nothing.
  expect(await (await put(app, path, second)).json()).toEqual({
    stored: false,
  });

  // A delete that fails still keeps the new snapshot; the dropped one's object leaks.
  app.audioStore.delete = () =>
    Promise.reject(new Error("audio store unreachable"));
  const third = pack(500);
  expect((await put(app, path, third)).status).toBe(200);
  expect(countRows(env.db, backupFiles)).toBe(7);
  expect(app.audioStore.objects.size).toBe(8);
});

test("status counts packs and the latest snapshot", async () => {
  const app = setup();
  expect(backupStatus(env.db)).toMatchObject({
    latestSnapshotAt: null,
    packBytes: 0,
    packs: 0,
  });
  await put(app, `/backup/packs/${SOURCE}/p1`, pack(500));
  await put(app, `/backup/packs/${SOURCE}/p2`, pack(700));
  await put(app, `/backup/source-db/${SOURCE}`, pack(100));
  const status = backupStatus(env.db);
  expect(status).toMatchObject({
    packBytes: 1200,
    packs: 2,
  });
  expect(status.latestSnapshotAt).not.toBeNull();
});

test("only backup.ts knows the raw keys, and nothing reads an object back from them", async () => {
  const files = [
    ...new Glob("**/*.ts").scanSync(`${import.meta.dir}/..`),
  ].filter((f) => !f.endsWith(".test.ts"));
  const text = new Map(
    await Promise.all(
      files.map(
        async (f) =>
          [f, await Bun.file(`${import.meta.dir}/../${f}`).text()] as const
      )
    )
  );
  expect(
    [...text].filter(([, t]) => t.includes("raw/${")).map(([f]) => f)
  ).toEqual(["backup/backup.ts"]);
  // Never an object read back from the store (`audio.get`); database reads are fine.
  expect(text.get("backup/backup.ts")).not.toContain("audio.get(");
});

test("the server's archive is copied once a day, whole and readable, and the last 7 dates kept", async () => {
  const app = setup();
  const day = (d: number) => new Date(Date.UTC(2026, 9, d, 3));
  expect(
    await snapshotArchive(
      env.db,
      app.audioStore,
      ARCHIVE_COPY_WORKER_URL,
      day(1)
    )
  ).toBe(true);
  expect(
    await snapshotArchive(
      env.db,
      app.audioStore,
      ARCHIVE_COPY_WORKER_URL,
      day(1)
    )
  ).toBe(false);
  const key = [...app.audioStore.objects.keys()].find((k) =>
    k.startsWith("archive/")
  );
  const bytes = app.audioStore.objects.get(key ?? "");
  if (!bytes) {
    throw new Error("no snapshot");
  }
  // A whole database, the copy's own row included.
  const copy = Database.deserialize(bytes);
  expect(copy.query("select name from backup_files").all()).toEqual([]);
  copy.close();
  for (let d = 2; d <= 9; d += 1) {
    await snapshotArchive(
      env.db,
      app.audioStore,
      ARCHIVE_COPY_WORKER_URL,
      day(d)
    );
  }
  const archives = env.db
    .select()
    .from(backupFiles)
    .where(eq(backupFiles.kind, "archive"))
    .all();
  expect(archives.map((a) => a.name).sort()).toEqual(
    [3, 4, 5, 6, 7, 8, 9].map((d) => `2026-10-0${d}`)
  );
  expect(
    [...app.audioStore.objects.keys()].filter((k) => k.startsWith("archive/"))
  ).toHaveLength(7);
});

const PASSAGES = 500;

const seedPassages = (): void => {
  env.db
    .insert(searchPassages)
    .values(
      Array.from({ length: PASSAGES }, (_, n) => ({
        capturedFrom: new Date(n + 1),
        conversationId: "fixture-conversation",
        embedding: [1, 0],
        firstTurn: 0,
        id: `passage-${n}`,
        jobId: "fixture-job",
        languageCode: "en",
        lastTurn: 0,
        model: "fixture",
        personIds: [],
        speakers: [],
        text: `words ${n}`,
        textHash: `hash-${n}`,
      }))
    )
    .run();
};

// The timer callbacks that ran while the archive was copied to `to`.
const ticksDuringCopy = async (to: string): Promise<number> => {
  const fired = { ticks: 0 };
  const timer = setInterval(() => {
    fired.ticks += 1;
  }, 0);
  try {
    await copyArchive(env.db, to, ARCHIVE_COPY_WORKER_URL);
    return fired.ticks;
  } finally {
    clearInterval(timer);
  }
};

const integrityOf = (file: string): string => {
  const copy = new Database(file, { readonly: true });
  try {
    return copy.query("pragma integrity_check").values().flat().join(",");
  } finally {
    copy.close();
  }
};

// The server files that name the synchronous copy, besides its own.
const copyCallers = async (): Promise<string[]> => {
  const files = (
    await Array.fromAsync(new Glob("**/*.ts").scan(`${import.meta.dir}/..`))
  ).filter(
    (f) => !(f.endsWith(".test.ts") || f === "store/housekeeping/archive.ts")
  );
  const texts = await Promise.all(
    files.map((f) => Bun.file(`${import.meta.dir}/../${f}`).text())
  );
  return files.filter((_, i) => texts[i]?.includes("copyArchiveFile") === true);
};

// The archive copied while timers run: the timer callbacks that fired, and the copy's integrity and row counts.
const copiedWhileTimersRun = async (): Promise<{
  counts: Record<string, number>;
  integrity: string;
  ticks: number;
}> => {
  const to = join(tmpdir(), `voice-copy-${randomUUID()}.sqlite`);
  try {
    const ticks = await ticksDuringCopy(to);
    return { counts: rowsIn(to), integrity: integrityOf(to), ticks };
  } finally {
    await rm(to, { force: true });
  }
};

describe("voice-archive-copy-off-event-loop", () => {
  it("the snapshot and its search cleanup run in a worker while the server's timers fire", async () => {
    seedPassages();
    const kept = rowsIn(archiveFile(env.db) ?? "");
    const copy = await copiedWhileTimersRun();
    // A copy on this thread would resolve before any timer could run.
    expect(copy.ticks).toBeGreaterThan(0);
    expect(copy.integrity).toBe("ok");
    expect(Object.keys(copy.counts)).toStrictEqual(Object.keys(kept));
    expect([kept.search_passages, copy.counts.search_passages]).toStrictEqual([
      PASSAGES,
      0,
    ]);
    // Only the worker runs the synchronous copy.
    expect(await copyCallers()).toStrictEqual([
      "backup/archive-copy-worker.ts",
    ]);
  });
});

// The archive copy and export stream files: a whole read of the archive or of a recording would hold it in memory.
const WHOLE_READ =
  /\.(?:arrayBuffer|bytes)\(\)|readFileSync\(|readFile\((?![^)]*(?:manifest\.json|staging}\.date))/g;
const wholeReadsOf = (source: string) => source.match(WHOLE_READ) ?? [];

test("the archive copy and export never read a whole file into memory", async () => {
  const files = [
    "backup.ts",
    "export.ts",
    "archive-copy.ts",
    "archive-copy-worker.ts",
    "restic.ts",
  ];
  const sources = await Promise.all(
    files.map((f) => Bun.file(new URL(f, import.meta.url)).text())
  );
  expect(sources.map(wholeReadsOf)).toEqual(files.map(() => []));
  expect(
    wholeReadsOf(
      'await Bun.file(archive).bytes(); await readFile(join(folder, "manifest.json"))'
    )
  ).toEqual([".bytes()"]);
});

describe("voice-verified-retry", () => {
  const badRequest = 400;
  const packPath = `/backup/packs/${SOURCE}/p1`;
  for (const damage of ["missing", "corrupt"]) {
    it(`repairs a ${damage} pack only from valid bytes`, async () => {
      const app = setup();
      const data = pack();
      await put(app, packPath, data);
      if (damage === "missing") {
        app.audioStore.objects.clear();
      } else {
        app.audioStore.objects.set(
          `raw/${SOURCE}/p1-${sha256Hex(data)}.pack`,
          pack()
        );
      }
      expect((await held(app)).packs).toStrictEqual([]);
      expect((await put(app, packPath, pack(), sha256Hex(data))).status).toBe(
        badRequest
      );
      expect(await (await put(app, packPath, data)).json()).toStrictEqual({
        stored: true,
      });
      expect((await held(app)).packs).toHaveLength(1);
    });
  }

  const dir = join(scratch, "disk");
  it("invalidates a verified inventory entry on same-sized damage", async (): Promise<void> => {
    const audio = diskAudioStore(dir);
    const key = "evidence.pack";
    const data = pack();
    const sha = sha256Hex(data);
    await audio.put(key, data);
    expect(await audio.matches(key, sha, true)).toBe(true);
    expect(await audio.matches(key, sha, true)).toBe(true);
    await writeFile(join(dir, key), pack(data.length));
    expect(await audio.matches(key, sha, true)).toBe(false);
  });
});

describe("voice-verified-restore", () => {
  const dir = scratch;
  const source = join(dir, "source");
  const folder = join(dir, "out");
  const key = "jobs/recording.ogg";
  const installed = join(dir, "restored.sqlite");
  const save = (): ReturnType<typeof exportArchive> =>
    exportArchive(env.db, source, folder, ARCHIVE_COPY_WORKER_URL);
  const tamper = async (corrupt: Uint8Array): Promise<void> => {
    await writeFile(join(folder, "audio", key), corrupt);
    const path = join(folder, "manifest.json");
    const manifest = z
      .looseObject({
        files: z.record(z.string(), z.looseObject({ sha256: z.string() })),
      })
      .parse(await Bun.file(path).json());
    const entry = manifest.files[`audio/${key}`];
    if (!entry) {
      throw new Error(`missing audio/${key} in manifest`);
    }
    entry.sha256 = sha256Hex(corrupt);
    await writeFile(path, JSON.stringify(manifest));
  };
  it("refuses a corrupt source object", async () => {
    const job = completedJob(undefined, key);
    await writeFile(join(source, key), pack(job.data.length));
    await expect(save()).rejects.toThrow("audio integrity");
  });
  it("refuses corrupt bytes even if the export manifest agrees", async () => {
    const job = completedJob(undefined, key);
    const corrupt = pack(job.data.length);
    await writeFile(join(source, key), job.data);
    await save();
    await tamper(corrupt);
    await expect(
      importArchive(folder, installed, join(dir, "restored"))
    ).rejects.toThrow("audio integrity");
    expect(await Bun.file(installed).exists()).toBe(false);
  });
});

const restoredBytes = (dir: string, sha: string): Promise<Uint8Array[]> => {
  const keys = env.db
    .select()
    .from(backupFiles)
    .all()
    .map((row) => row.key);
  if (keys.length !== 2) {
    throw new Error("Both raw receipts required");
  }
  return Promise.all(
    [...keys, `jobs/${sha}.ogg`].map((key) => Bun.file(join(dir, key)).bytes())
  );
};
describe("voice backup receipt parity", () => {
  const prepare = async (): Promise<{
    root: string;
    source: string;
    job: ReturnType<typeof completedJob>;
    audio: ReturnType<typeof diskAudioStore>;
    folder: string;
  }> => {
    const root = join(scratch, randomUUID());
    const source = join(root, "audio");
    const audio = diskAudioStore(source);
    const app = createApp(
      services(testConfig("http://127.0.0.1:1"), env.db, { audio })
    );
    const data = oggOpus(60);
    const job = completedJob(60, `jobs/${sha256Hex(data)}.ogg`, data);
    mapJob(env.db, job.id, [
      [Date.parse("2020-01-01T00:00Z"), Date.parse("2020-01-01T00:01Z")],
    ]);
    await audio.put(`jobs/${job.sha}.ogg`, job.data);
    await put(app, `/backup/packs/${SOURCE}/p1`, pack());
    await put(app, `/backup/source-db/${SOURCE}`, pack());
    return { root, source, job, audio, folder: join(root, "out") };
  };
  it("restores job audio, source snapshot, pack, receipts and the exact time map", async (): Promise<void> => {
    const { root, source, job, folder } = await prepare();
    await exportArchive(env.db, source, folder, ARCHIVE_COPY_WORKER_URL);
    const restored = join(root, "restored");
    await importArchive(folder, join(root, "installed.sqlite"), restored);
    const db = connect(join(root, "installed.sqlite"));
    using client = db.$client;
    expect(client.inTransaction).toBe(false);
    expect(db.select().from(transcriptionJobs).all()).toStrictEqual(
      env.db.select().from(transcriptionJobs).all()
    );
    expect(db.select().from(backupFiles).all()).toStrictEqual(
      env.db.select().from(backupFiles).all()
    );
    expect(await restoredBytes(restored, job.sha)).toStrictEqual(
      await restoredBytes(source, job.sha)
    );
  });
  it("refuses an export missing raw bytes with a receipt", async (): Promise<void> => {
    const { audio, source, folder } = await prepare();
    const [row] = env.db
      .select()
      .from(backupFiles)
      .where(eq(backupFiles.kind, "pack"))
      .all();
    if (!row) {
      throw new Error("Missing pack fixture");
    }
    await audio.delete(row.key);
    await expect(
      exportArchive(env.db, source, folder, ARCHIVE_COPY_WORKER_URL)
    ).rejects.toThrow("audio integrity");
  });
});

test("the server's listener takes a phone snapshot past 128 MiB", async () => {
  const app = setup();
  const server = Bun.serve({ ...LISTENER, fetch: app.fetch, port: 0 });
  try {
    const bytes = new Uint8Array(129 * 1024 * 1024);
    const response = await fetch(
      new URL(`/backup/source-db/${SOURCE}`, server.url),
      {
        body: bytes,
        headers: { ...auth, "X-Content-Sha256": sha256Hex(bytes) },
        method: "PUT",
      }
    );
    expect(response.status).toBe(200);
    expect(await held(app)).toMatchObject({
      latestSnapshot: { bytes: bytes.length },
    });
  } finally {
    await server.stop(true);
  }
});

test("failed snapshots keep the last good receipt and clean private staging", async () => {
  const dir = join(scratch, "staging");
  const audio = memoryAudioStore();
  const app = createApp(
    services({ ...testConfig("http://127.0.0.1:1"), AUDIO_DIR: dir }, env.db, {
      audio,
    })
  );
  const path = `/backup/source-db/${SOURCE}`;
  const good = pack();
  const next = pack();
  expect((await put(app, path, good)).status).toBe(200);
  expect((await put(app, path, next, sha256Hex(good))).status).toBe(400);
  const headers = { ...auth, "X-Content-Sha256": sha256Hex(next) };
  for (const [route, mib] of [
    [path, 1024],
    [`/backup/packs/${SOURCE}/p1`, 64],
  ] as const) {
    expect(
      (
        await app.request(route, {
          method: "PUT",
          headers: {
            ...headers,
            "content-length": String(mib * 1024 * 1024 + 1),
          },
          body: "x",
        })
      ).status
    ).toBe(413);
  }
  const chunk = new Uint8Array(1024 * 1024);
  let emitted = 0;
  const oversized = new ReadableStream({
    pull(controller) {
      if (++emitted > 66) {
        controller.close();
      } else {
        controller.enqueue(chunk);
      }
    },
  });
  expect(
    (
      await app.request(`/backup/packs/${SOURCE}/p1`, {
        method: "PUT",
        headers,
        body: oversized,
      })
    ).status
  ).toBe(413);
  let stagedBytes = 0;
  let chunks = 0;
  const body = new ReadableStream({
    async pull(controller) {
      if (++chunks === 5) {
        const [part] = await readdir(dir);
        if (part !== undefined) {
          stagedBytes = Bun.file(join(dir, part)).size;
        }
        controller.error(new Error("disconnected"));
      } else {
        controller.enqueue(next);
      }
    },
  });
  expect(
    (await app.request(path, { method: "PUT", headers, body })).status
  ).toBe(503);
  expect(chunks).toBe(5);
  expect(stagedBytes).toBeGreaterThan(0);
  const { put: write } = audio;
  audio.put = () => Promise.reject(new Error("ENOSPC"));
  expect((await put(app, path, next)).status).toBe(503);
  expect(await readdir(dir)).toEqual([]);
  expect(
    env.db
      .select()
      .from(backupFiles)
      .all()
      .map((row) => row.sha256)
  ).toEqual([sha256Hex(good)]);
  expect([...audio.objects.values()]).toEqual([good]);
  audio.put = write;
  expect((await put(app, path, next)).status).toBe(200);
  expect([...audio.objects.values()]).toEqual([next]);
});

test("the phone is told which times aren't kept whole, and nothing while all are", async () => {
  const app = setup();
  const choose = (
    revision: number,
    at: number,
    voices: string,
    audio: string
  ) =>
    env.db.$client.run(
      "insert into recording_choices (revision, at, voices, audio) values (?, ?, ?, ?)",
      [revision, at, voices, audio]
    );
  try {
    choose(1, 1000, "everyone", "audio_and_words");
    loadRecordingChoices(env.db);
    expect(await held(app)).toEqual({ packs: [] });
    choose(2, 2000, "my_conversations", "audio_and_words");
    choose(3, 3000, "everyone", "words");
    choose(4, 4000, "everyone", "audio_and_words");
    choose(5, 5000, "everyone", "words");
    loadRecordingChoices(env.db);
    expect(await held(app)).toEqual({
      keptLess: [
        [2000, 4000],
        [5000, null],
      ],
      packs: [],
    });
  } finally {
    env.db.$client.run("delete from recording_choices");
    loadRecordingChoices(env.db);
  }
});
