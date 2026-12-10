// The daily restic backup (restic.ts) against a fake restic: the calls, Sunday's retention, the
// day's three tries, and what `GET /status` reads.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EMBEDDER_DIMENSIONS } from "@life/server/src/core/embedder";
import { connect } from "@voice/db";
import { conversations, searchPassages, voiceSamples } from "@voice/db/schema";
import { $ } from "bun";
import { searchFor } from "../reads/search";
import { mapJob, seedTranscript, testConfig, testDb } from "../testing";
import { importArchive } from "./export";
import { resticFor } from "./restic";

let env: ReturnType<typeof testDb>;
let dir: string;
beforeAll(async () => {
  env = testDb();
  // A space, as in "Application Support".
  dir = await mkdtemp(join(tmpdir(), "voice-restic-"));
  const fake = join(import.meta.dir, "../../fixtures/fake-restic.ts");
  await $`${process.execPath} build --compile ${fake} --outfile ${join(dir, "restic")}`.quiet();
  await mkdir(join(dir, "audio/blocks"), { recursive: true });
  await writeFile(join(dir, "audio/blocks/1-a.ogg"), "speech");
});
afterAll(async () => {
  env.drop();
  await rm(dir, { force: true, recursive: true });
});

const calls = async () => {
  const text = await Bun.file(join(dir, "calls"))
    .text()
    .catch(() => "");
  await rm(join(dir, "calls"), { force: true });
  return text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(" ")[0]);
};

test("without the three settings there is no restic backup", () => {
  expect(
    resticFor(env.db, testConfig("http://x", { RESTIC_REPOSITORY: "/r" }))
  ).toBeNull();
});

test("a snapshot a day, the repository made once, Sunday's forget and check", async () => {
  const restic = resticFor(
    env.db,
    testConfig("http://x", {
      AUDIO_DIR: join(dir, "audio"),
      DATABASE_PATH: join(dir, "archive.sqlite"),
      RESTIC_BINARY: join(dir, "restic"),
      RESTIC_PASSWORD: "hunter2",
      RESTIC_REPOSITORY: join(dir, "repo"),
    })
  );
  if (!restic) {
    throw new Error("restic is set");
  }
  // Readers see it: no repository, no password.
  expect(restic.status()).toEqual({ lastError: null, lastSnapshotAt: null });
  // Monday 19 October 2026, noon.
  const monday = new Date(2026, 9, 19, 12);
  expect(await restic.daily(monday)).toBe(true);
  const log = await Bun.file(join(dir, "calls")).text();
  expect(log).toContain("pw=hunter2");
  expect(log).toContain(
    "backup --quiet --tag daily --tag voice --host voice --ignore-inode --ignore-ctime"
  );
  expect(log).toContain("tag --add complete 5f2d0e1c9a");
  expect(await calls()).toEqual(["cat", "init", "backup", "tag"]);
  expect(existsSync(join(dir, "restic-staging"))).toBe(false);
  expect(restic.status().lastSnapshotAt).not.toBeNull();
  // Taken today: nothing more.
  expect(await restic.daily(monday)).toBe(false);
  expect(await calls()).toEqual([]);

  const sunday = new Date(2026, 9, 25, 12);
  expect(await restic.daily(sunday)).toBe(true);
  const sundayLog = await Bun.file(join(dir, "calls")).text();
  expect(sundayLog).toContain(
    "forget --host voice --tag daily,voice,complete --group-by host,tags"
  );
  expect(await calls()).toEqual(["cat", "backup", "tag", "forget", "check"]);

  // A failing day: three tries, then none until tomorrow; the last error is shown.
  await writeFile(join(dir, "fail"), "");
  const next = new Date(2026, 9, 26, 12);
  for (let i = 0; i < 4; i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: one try after the other
    expect(await restic.daily(next)).toBe(false);
  }
  expect(await calls()).toEqual([
    "cat",
    "backup",
    "cat",
    "backup",
    "cat",
    "backup",
  ]);
  expect(restic.status().lastError).toBe(
    "restic backup: Fatal: repository is locked"
  );

  // Exit 3 (partial) on a Sunday: never marked taken, never tagged complete, never runs forget --prune, stays retryable.
  await rm(join(dir, "fail"));
  await rm(join(dir, "inited"));
  await writeFile(join(dir, "old"), "");
  await writeFile(join(dir, "partial"), "");
  const nextSunday = new Date(2026, 10, 1, 12);
  expect(await restic.daily(nextSunday)).toBe(false);
  expect(await calls()).toEqual(["cat", "init", "backup"]);
  expect(restic.status().lastError).toBe(
    "restic backup: the snapshot is incomplete, some files could not be read"
  );

  // Same Sunday after partial condition clears: retries, tags complete, and runs Sunday forget + check.
  await rm(join(dir, "partial"));
  expect(await restic.daily(nextSunday)).toBe(true);
  expect(await calls()).toEqual(["cat", "backup", "tag", "forget", "check"]);
  expect(restic.status().lastError).toBeNull();
});

// Optional only on machines without the binary. The fake above always checks orchestration;
// this round trip exercises restic's real encrypted local repository, never a cloud account.
test.skipIf(!Bun.which("restic"))(
  "voice-restic-round-trip: WAL data, audio and identity survive; search rebuilds",
  async () => {
    const store = testDb();
    const root = await mkdtemp(join(tmpdir(), "voice-restic-roundtrip-"));
    const repository = join(root, "repository");
    const environment = {
      ...process.env,
      RESTIC_PASSWORD: "test-backup-key",
      RESTIC_REPOSITORY: repository,
    };
    const binary = Bun.which("restic") as string;
    const run = async (args: string[]) => {
      const proc = Bun.spawn([binary, ...args], {
        env: environment,
        stderr: "pipe",
        stdout: "pipe",
      });
      const [code, out, error] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      expect(code, error).toBe(0);
      return out;
    };
    try {
      const at = Date.parse("2026-10-19T09:00:00Z");
      const id = "00000000-0000-4000-8000-000000000123";
      store.db
        .insert(conversations)
        .values({
          captureEndedAt: new Date(at + 60_000),
          captureStartedAt: new Date(at),
          id,
        })
        .run();
      const jobId = seedTranscript(store.db, [
        {
          end: 10,
          speakerId: "speaker_0",
          start: 0,
          text: "The orchard opens Tuesday.",
        },
      ]);
      mapJob(store.db, jobId, [[at, at + 60_000]]);
      const vector = Array.from({ length: EMBEDDER_DIMENSIONS }, () => 1);
      const embedder = {
        embed: (texts: string[]) => Promise.resolve(texts.map(() => vector)),
        model: "test-local",
      };
      await searchFor(store.db, embedder).index();
      store.db
        .insert(voiceSamples)
        .values({
          conversationId: id,
          durationSeconds: 10,
          embedding: [0.2, 0.8],
          jobId,
          modelId: "identity-test",
          modelRevision: "1",
          speakerLabel: "speaker_0",
          turnIndex: 0,
        })
        .run();
      const databasePath = store.db.$client.filename;
      store.db.$client.run("pragma wal_autocheckpoint = 0");
      store.db.$client.run(
        "update conversations set owner_title = 'Still in WAL' where id = ?",
        [id]
      );
      const audio = join(root, "audio");
      await mkdir(audio);
      await writeFile(join(audio, "speech.ogg"), "made-up audio");
      const backup = resticFor(
        store.db,
        testConfig("http://x", {
          AUDIO_DIR: audio,
          DATABASE_PATH: databasePath,
          RESTIC_BINARY: binary,
          RESTIC_PASSWORD: environment.RESTIC_PASSWORD,
          RESTIC_REPOSITORY: repository,
        })
      );
      expect(await backup?.daily(new Date(2026, 9, 19, 12))).toBe(true);
      // The staging path is stable; restic restores just its subtree into a disposable export.
      const [snapshot] = JSON.parse(
        await run(["snapshots", "--host", "voice", "--json"])
      );
      const folder = join(root, "restored-export");
      await run([
        "restore",
        `${snapshot.id}:${snapshot.paths[0]}`,
        "--target",
        folder,
      ]);
      const destination = join(root, "restored.sqlite");
      await importArchive(folder, destination, join(root, "restored-audio"));
      const restored = connect(destination);
      try {
        expect(restored.select().from(conversations).get()?.ownerTitle).toBe(
          "Still in WAL"
        );
        expect(restored.select().from(voiceSamples).get()?.embedding).toEqual([
          0.2, 0.8,
        ]);
        expect(restored.select().from(searchPassages).all()).toHaveLength(0);
        await searchFor(restored, embedder).index();
        expect(restored.select().from(searchPassages).get()?.embedding).toEqual(
          vector
        );
        expect(
          await Bun.file(join(root, "restored-audio/speech.ogg")).text()
        ).toBe("made-up audio");
      } finally {
        restored.$client.close(true);
      }
    } finally {
      store.drop();
      await rm(root, { force: true, recursive: true });
    }
  }
);
