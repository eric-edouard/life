import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import { backupFiles, transcriptionJobs, transcripts } from "@voice/db/schema";
import { eq } from "drizzle-orm";

import { testConfig, testDb } from "../../test-support/testing";
import { oggOpusSeconds } from "../shared/index";
import {
  audioStore,
  blockKey,
  dueAudioTierJobs,
  dueColdPacks,
  memoryAudioStore,
  ownerClock,
  recordedOn,
} from "../store/index";
import { ARCHIVE_COPY_WORKER_URL } from "../worker-urls";
import { keepRaw, rawPack, readBackup, readBackupState } from "./backup";
import { exportArchive } from "./export";
import { resticFor } from "./restic";
import { audioTiering, resolveFfmpegBinary, transcodeOpus } from "./tiering";

const DAY_MS = 86_400_000;
const NOW = new Date("2026-12-17T04:30:00Z");

const oggOpusWithPacketSize = (seconds: number, packetBytes: number) => {
  const preSkip = 312;
  const page = (body: Uint8Array, granule: number) => {
    const header = new Uint8Array(28);
    const view = new DataView(header.buffer);
    header.set(new TextEncoder().encode("OggS"));
    view.setBigInt64(6, BigInt(granule), true);
    header[26] = 1;
    header[27] = body.length;
    return [...header, ...body];
  };
  const head = new Uint8Array(19);
  head.set(new TextEncoder().encode("OpusHead"));
  head[8] = 1;
  head[9] = 1;
  new DataView(head.buffer).setUint16(10, preSkip, true);
  return new Uint8Array([
    ...page(head, 0),
    ...page(randomBytes(packetBytes), preSkip + Math.round(seconds * 48_000)),
  ]);
};

const seedCompletedJob = async (
  env: ReturnType<typeof testDb>,
  audio: ReturnType<typeof memoryAudioStore>,
  {
    ageDays,
    audioBytes,
    audioTier = 0,
    firstPage,
    hasExcerpts = true,
    id,
    sourceId = "dev1",
  }: {
    ageDays: number;
    audioBytes: Uint8Array;
    audioTier?: number;
    firstPage: number;
    hasExcerpts?: boolean;
    id: string;
    sourceId?: string;
  }
) => {
  const sha = sha256Hex(audioBytes);
  const key = blockKey(sourceId, firstPage, sha);
  await audio.put(key, audioBytes, sha);
  const completedAt = new Date(NOW.getTime() - ageDays * DAY_MS);
  env.db
    .insert(transcriptionJobs)
    .values({
      audioSha256: sha,
      audioTier,
      billableSeconds: 30,
      completedAt,
      id,
      objectKey: key,
      pages: [[firstPage, firstPage + 5]],
      preparedDurationSeconds: 30,
      settings: { keyterms: [], languageCode: "en", numSpeakers: null },
      settingsHash: "settings-hash-1",
      sourceId,
      state: "completed",
    })
    .run();
  env.db
    .insert(transcripts)
    .values({
      excerptsAt: hasExcerpts ? completedAt : null,
      jobId: id,
      languageCode: "en",
      parsed: {
        languageCode: "en",
        languageProbability: 0.99,
        turns: [],
        words: [],
      },
      parserVersion: 1,
      raw: {},
    })
    .run();
  return { key, sha };
};

test("tiering leaves <30d untouched, transcodes 30-90d to 16k and >=90d directly to 12k", async () => {
  const env = testDb();
  try {
    const audio = memoryAudioStore();
    const recent = await seedCompletedJob(env, audio, {
      ageDays: 10,
      audioBytes: oggOpusWithPacketSize(30, 200),
      firstPage: 1,
      id: "00000000-0000-4000-8000-000000000001",
    });
    const warm = await seedCompletedJob(env, audio, {
      ageDays: 45,
      audioBytes: oggOpusWithPacketSize(30, 200),
      firstPage: 10,
      id: "00000000-0000-4000-8000-000000000002",
    });
    const cold = await seedCompletedJob(env, audio, {
      ageDays: 120,
      audioBytes: oggOpusWithPacketSize(30, 200),
      firstPage: 20,
      id: "00000000-0000-4000-8000-000000000003",
    });
    const unexcerpted = await seedCompletedJob(env, audio, {
      ageDays: 60,
      audioBytes: oggOpusWithPacketSize(30, 200),
      firstPage: 30,
      hasExcerpts: false,
      id: "00000000-0000-4000-8000-000000000004",
    });

    const bitrates: number[] = [];
    const tiering = audioTiering(
      env.db,
      testConfig("http://localhost", {
        IDENTITY_RECOGNITION: "on",
        IDENTITY_URL: "http://127.0.0.1:47614",
      }),
      audio,
      null,
      {
        transcode: (_input, bitrateKbps) => {
          bitrates.push(bitrateKbps);
          return Promise.resolve(
            oggOpusWithPacketSize(30, bitrateKbps === 12 ? 90 : 130)
          );
        },
      }
    );

    const first = await tiering.runOnce(NOW);
    expect(first.transcoded).toBe(2);
    expect(first.skipped).toBe(0);
    expect(first.bytesSaved).toBe(180);
    expect(bitrates).toEqual([12, 16]);

    // Recent (<30d) and unexcerpted jobs stay untouched at tier 0.
    const rows = env.db.select().from(transcriptionJobs).all();
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get("00000000-0000-4000-8000-000000000001")?.audioTier).toBe(0);
    expect(byId.get("00000000-0000-4000-8000-000000000001")?.objectKey).toBe(
      recent.key
    );
    expect(byId.get("00000000-0000-4000-8000-000000000004")?.audioTier).toBe(0);
    expect(byId.get("00000000-0000-4000-8000-000000000004")?.objectKey).toBe(
      unexcerpted.key
    );

    // Warm (45d) moved to tier 1 with new key/sha; old key deleted.
    const warmRow = byId.get("00000000-0000-4000-8000-000000000002");
    expect(warmRow?.audioTier).toBe(1);
    expect(warmRow?.objectKey).not.toBe(warm.key);
    expect(warmRow?.objectKey).toStartWith("blocks/dev1/10-");
    expect(audio.objects.has(warm.key)).toBe(false);
    expect(audio.objects.has(warmRow?.objectKey ?? "")).toBe(true);

    // Cold (120d) jumped straight to tier 2; old key deleted.
    const coldRow = byId.get("00000000-0000-4000-8000-000000000003");
    expect(coldRow?.audioTier).toBe(2);
    expect(coldRow?.objectKey).not.toBe(cold.key);
    expect(audio.objects.has(cold.key)).toBe(false);
    expect(audio.objects.has(coldRow?.objectKey ?? "")).toBe(true);

    // Running again immediately is a no-op.
    const second = await tiering.runOnce(NOW);
    expect(second.transcoded).toBe(0);
  } finally {
    env.drop();
  }
});

test("corrupt or truncated transcode aborts without touching DB or original audio", async () => {
  const env = testDb();
  try {
    const audio = memoryAudioStore();
    const job = await seedCompletedJob(env, audio, {
      ageDays: 40,
      audioBytes: oggOpusWithPacketSize(30, 200),
      firstPage: 1,
      id: "00000000-0000-4000-8000-000000000010",
    });

    const tiering = audioTiering(
      env.db,
      testConfig("http://localhost"),
      audio,
      null,
      {
        // Truncated 10s output for a 30s input must be rejected.
        transcode: () => Promise.resolve(oggOpusWithPacketSize(10, 80)),
      }
    );
    const res = await tiering.runOnce(NOW);
    expect(res.transcoded).toBe(0);
    expect(res.skipped).toBe(1);

    const row = env.db
      .select()
      .from(transcriptionJobs)
      .where(eq(transcriptionJobs.id, "00000000-0000-4000-8000-000000000010"))
      .get();
    expect(row?.audioTier).toBe(0);
    expect(row?.objectKey).toBe(job.key);
    expect(row?.audioSha256).toBe(job.sha);
    expect(audio.objects.has(job.key)).toBe(true);
  } finally {
    env.drop();
  }
});

test("when re-encoding does not shrink bytes, tier advances without replacing the smaller original", async () => {
  const env = testDb();
  try {
    const audio = memoryAudioStore();
    const job = await seedCompletedJob(env, audio, {
      ageDays: 40,
      audioBytes: oggOpusWithPacketSize(30, 100),
      firstPage: 1,
      id: "00000000-0000-4000-8000-000000000011",
    });

    const tiering = audioTiering(
      env.db,
      testConfig("http://localhost"),
      audio,
      null,
      {
        transcode: () => Promise.resolve(oggOpusWithPacketSize(30, 150)),
      }
    );
    const res = await tiering.runOnce(NOW);
    expect(res.transcoded).toBe(1);
    expect(res.bytesSaved).toBe(0);

    const row = env.db
      .select()
      .from(transcriptionJobs)
      .where(eq(transcriptionJobs.id, "00000000-0000-4000-8000-000000000011"))
      .get();
    expect(row?.audioTier).toBe(1);
    expect(row?.objectKey).toBe(job.key);
    expect(row?.audioSha256).toBe(job.sha);
  } finally {
    env.drop();
  }
});

test("raw packs >30d prune only after verified cold restic snapshot, stay reported held, and keep exportArchive green", async () => {
  const dir = mkdtempSync(join(tmpdir(), "voice-tier-pack-"));
  const env = testDb();
  try {
    const audioDir = join(dir, "audio");
    const audio = audioStore({ AUDIO_DIR: audioDir });
    const oldBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const oldSha = sha256Hex(oldBytes);
    const oldPack = rawPack("dev1", "0001", oldSha);
    await keepRaw(env.db, audio, oldPack, oldBytes);
    env.db
      .update(backupFiles)
      .set({ createdAt: new Date(NOW.getTime() - 45 * DAY_MS) })
      .where(eq(backupFiles.key, oldPack.key))
      .run();

    const freshBytes = new Uint8Array([9, 8, 7, 6]);
    const freshSha = sha256Hex(freshBytes);
    const freshPack = rawPack("dev1", "0002", freshSha);
    await keepRaw(env.db, audio, freshPack, freshBytes);
    env.db
      .update(backupFiles)
      .set({ createdAt: new Date(NOW.getTime() - 5 * DAY_MS) })
      .where(eq(backupFiles.key, freshPack.key))
      .run();

    // Without restic: nothing is pruned.
    const withoutRestic = audioTiering(
      env.db,
      testConfig("http://localhost"),
      audio,
      null,
      { transcode: null }
    );
    expect((await withoutRestic.runOnce(NOW)).packsPruned).toBe(0);
    expect(await audio.matches(oldPack.key, oldSha)).toBe(true);

    // Failed restic snapshot: nothing is marked pruned or deleted.
    const failingRestic = audioTiering(
      env.db,
      testConfig("http://localhost"),
      audio,
      { archiveColdPacks: () => Promise.reject(new Error("repo offline")) },
      { transcode: null }
    );
    expect((await failingRestic.runOnce(NOW)).packsPruned).toBe(0);
    expect(await audio.matches(oldPack.key, oldSha)).toBe(true);

    // Verified cold snapshot: old pack is marked pruned and deleted locally; fresh pack stays.
    const archivedKeys: string[][] = [];
    const withRestic = audioTiering(
      env.db,
      testConfig("http://localhost"),
      audio,
      {
        archiveColdPacks: (keys) => {
          archivedKeys.push(keys);
          return Promise.resolve("snap_cold_001");
        },
      },
      { transcode: null }
    );
    const done = await withRestic.runOnce(NOW);
    expect(done.packsPruned).toBe(1);
    expect(done.coldSnapshotId).toBe("snap_cold_001");
    expect(done.bytesSaved).toBe(oldBytes.length);
    expect(archivedKeys).toEqual([[oldPack.key]]);

    expect(await audio.get(oldPack.key)).toBeNull();
    expect(await audio.matches(freshPack.key, freshSha)).toBe(true);

    // Phone backup inventory and state checks still report the cold-archived pack as held.
    expect(await readBackupState(env.db, audio, oldPack)).toBe(true);
    const inventory = await readBackup(env.db, audio, "dev1");
    expect(inventory.packs.map((p) => p.name)).toEqual(["0001", "0002"]);

    // ExportArchive succeeds with zero missingAudio even though oldPack is pruned locally.
    const exported = await exportArchive(
      env.db,
      audioDir,
      join(dir, "export"),
      ARCHIVE_COPY_WORKER_URL
    );
    expect(exported.missingAudio).toBe(0);
  } finally {
    env.drop();
    rmSync(dir, { force: true, recursive: true });
  }
}, 30_000);

test("tiering queries use partial indexes transcription_jobs_tier_due and backup_files_pack_prune_due", () => {
  const env = testDb();
  try {
    const jobPlans = env.db.$client
      .query<{ detail: string }, [number, number]>(
        `explain query plan
         select id from transcription_jobs
         where state = 'completed' and object_key is not null and audio_tier < 2
           and audio_tier = 0 and completed_at < ?
         order by completed_at asc limit ?`
      )
      .all(NOW.getTime(), 50)
      .map((r) => r.detail);
    expect(
      jobPlans.some((line) => line.includes("transcription_jobs_tier_due"))
    ).toBe(true);

    const packPlans = env.db.$client
      .query<{ detail: string }, [number, number]>(
        `explain query plan
         select key from backup_files
         where kind = 'pack' and pruned_at is null and created_at < ?
         order by created_at asc limit ?`
      )
      .all(NOW.getTime(), 50)
      .map((r) => r.detail);
    expect(
      packPlans.some((line) => line.includes("backup_files_pack_prune_due"))
    ).toBe(true);

    // Smoke-call production query helpers.
    expect(
      dueAudioTierJobs(env.db, {
        coldBefore: NOW,
        limit: 10,
        requireExcerpts: true,
        warmBefore: NOW,
      })
    ).toEqual([]);
    expect(dueColdPacks(env.db, NOW, 10)).toEqual([]);
  } finally {
    env.drop();
  }
});

test("real ffmpeg transcodes Ogg Opus to 16k/12k VOIP with preserved duration when installed", async () => {
  const ffmpeg = resolveFfmpegBinary();
  if (ffmpeg === null) {
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "voice-tier-real-"));
  try {
    const srcPath = join(dir, "src.ogg");
    const gen = Bun.spawnSync([
      ffmpeg,
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "anoisesrc=d=5:c=pink:r=16000:a=0.2",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "libopus",
      "-b:a",
      "24k",
      "-vbr",
      "on",
      "-application",
      "voip",
      "-f",
      "ogg",
      srcPath,
    ]);
    expect(gen.exitCode).toBe(0);
    const original = await Bun.file(srcPath).bytes();
    const warm = await transcodeOpus(ffmpeg, original, 16);
    const cold = await transcodeOpus(ffmpeg, original, 12);
    expect(oggOpusSeconds(warm)).toBe(5);
    expect(oggOpusSeconds(cold)).toBe(5);
    expect(warm.length).toBeLessThan(original.length);
    expect(cold.length).toBeLessThan(warm.length);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("real restic archives >30d cold pack with post-tag snapshot ID, survives Sunday forget, and restores both daily and cold pack", async () => {
  const resticBinary =
    Bun.which("restic") ??
    (existsSync("/opt/homebrew/bin/restic")
      ? "/opt/homebrew/bin/restic"
      : null);
  if (resticBinary === null) {
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "voice-tier-real-restic-"));
  const env = testDb();
  try {
    const audioDir = join(dir, "audio");
    const repoDir = join(dir, "repo");
    const audio = audioStore({ AUDIO_DIR: audioDir });
    const packBytes = new Uint8Array([11, 22, 33, 44, 55, 66, 77, 88]);
    const packSha = sha256Hex(packBytes);
    const pack = rawPack("dev1", "0001", packSha);
    await keepRaw(env.db, audio, pack, packBytes);
    env.db
      .update(backupFiles)
      .set({ createdAt: new Date(NOW.getTime() - 45 * DAY_MS) })
      .where(eq(backupFiles.key, pack.key))
      .run();

    const dbPath =
      env.db.$client.query<{ file: string }, []>("pragma database_list").get()
        ?.file ?? "";
    const restic = resticFor(
      env.db,
      testConfig("http://localhost", {
        AUDIO_DIR: audioDir,
        DATABASE_PATH: dbPath,
        RESTIC_BINARY: resticBinary,
        RESTIC_PASSWORD: "tier-test-password",
        RESTIC_REPOSITORY: repoDir,
      }),
      ARCHIVE_COPY_WORKER_URL
    );
    expect(restic).not.toBeNull();
    if (restic === null) {
      return;
    }

    // Daily backup first (Saturday), then cold-pack pruning via tiering.
    const saturday = new Date(2026, 11, 12, 12);
    expect(await restic.daily(saturday)).toBe(true);

    const tiering = audioTiering(
      env.db,
      testConfig("http://localhost"),
      audio,
      restic,
      { transcode: null }
    );
    const result = await tiering.runOnce(NOW);
    expect(result.packsPruned).toBe(1);
    expect(result.coldSnapshotId).not.toBeNull();
    expect(await audio.get(pack.key)).toBeNull();

    // Sunday's daily backup runs forget --prune on daily,voice,complete; cold-packs must survive.
    const sunday = new Date(2026, 11, 13, 12);
    expect(await restic.daily(sunday)).toBe(true);

    const resticEnv = {
      ...process.env,
      RESTIC_PASSWORD: "tier-test-password",
      RESTIC_REPOSITORY: repoDir,
    };
    const coldSnapId = result.coldSnapshotId ?? "";
    const checkSnap = Bun.spawnSync(
      [resticBinary, "snapshots", coldSnapId, "--json"],
      { env: resticEnv }
    );
    expect(checkSnap.exitCode).toBe(0);
    expect(checkSnap.stdout.toString()).toContain(coldSnapId);

    // Documented daily restore command selects daily archive (not the cold-packs snapshot).
    const dailyRestore = join(dir, "restore-daily");
    const restoreDaily = Bun.spawnSync(
      [
        resticBinary,
        "restore",
        "latest",
        "--host",
        "voice",
        "--tag",
        "daily,voice,complete",
        "--target",
        dailyRestore,
      ],
      { env: resticEnv }
    );
    expect(restoreDaily.exitCode).toBe(0);
    const restoredDailyFiles = [
      ...new Bun.Glob("**/archive.sqlite").scanSync(dailyRestore),
    ];
    expect(restoredDailyFiles.length).toBeGreaterThan(0);

    // Restoring by stored `cold_snapshot_id` recovers the exact original pack bytes.
    const coldRestore = join(dir, "restore-cold");
    const restoreCold = Bun.spawnSync(
      [resticBinary, "restore", coldSnapId, "--target", coldRestore],
      { env: resticEnv }
    );
    expect(restoreCold.exitCode).toBe(0);
    const restoredPackFiles = [
      ...new Bun.Glob(`**/${pack.key}`).scanSync(coldRestore),
    ];
    expect(restoredPackFiles).toHaveLength(1);
    const recovered = await Bun.file(
      join(coldRestore, restoredPackFiles[0] ?? "")
    ).bytes();
    expect(recovered).toEqual(packBytes);
  } finally {
    env.drop();
    rmSync(dir, { force: true, recursive: true });
  }
}, 30_000);

test("nightly() defers without recording audio.tiering when restic is busy, then retries and records once free", async () => {
  const env = testDb();
  try {
    const audio = memoryAudioStore();
    const packBytes = new Uint8Array([5, 4, 3, 2, 1]);
    const pack = rawPack("dev1", "0009", sha256Hex(packBytes));
    await keepRaw(env.db, audio, pack, packBytes);
    env.db
      .update(backupFiles)
      .set({ createdAt: new Date(NOW.getTime() - 45 * DAY_MS) })
      .where(eq(backupFiles.key, pack.key))
      .run();

    let calls = 0;
    const tiering = audioTiering(
      env.db,
      testConfig("http://localhost"),
      audio,
      {
        archiveColdPacks: () => {
          calls += 1;
          return Promise.resolve(calls === 1 ? null : "snap_cold_retry");
        },
      },
      { transcode: null }
    );
    const { date } = ownerClock(NOW);

    // First attempt: restic reports busy (null) -> deferred, not recorded, pack untouched.
    const first = tiering.nightly(NOW);
    expect(first).not.toBeNull();
    await first;
    expect(calls).toBe(1);
    expect(recordedOn(env.db, "audio.tiering", date)).toBe(false);
    expect(await audio.get(pack.key)).toEqual(packBytes);

    // Next tick on the same night retries and succeeds -> recorded and pack pruned.
    const second = tiering.nightly(NOW);
    expect(second).not.toBeNull();
    await second;
    expect(calls).toBe(2);
    expect(recordedOn(env.db, "audio.tiering", date)).toBe(true);
    expect(await audio.get(pack.key)).toBeNull();

    // Once recorded for the night, another tick does not run again.
    expect(tiering.nightly(NOW)).toBeNull();
    expect(calls).toBe(2);
  } finally {
    env.drop();
  }
});

test("nightly() records audio.tiering normally when no cold packs are eligible", async () => {
  const env = testDb();
  try {
    const audio = memoryAudioStore();
    let archiveCalls = 0;
    const tiering = audioTiering(
      env.db,
      testConfig("http://localhost"),
      audio,
      {
        archiveColdPacks: () => {
          archiveCalls += 1;
          return Promise.resolve(null);
        },
      },
      { transcode: null }
    );
    const { date } = ownerClock(NOW);

    const run = tiering.nightly(NOW);
    expect(run).not.toBeNull();
    await run;
    expect(archiveCalls).toBe(0);
    expect(recordedOn(env.db, "audio.tiering", date)).toBe(true);
    expect(tiering.nightly(NOW)).toBeNull();
  } finally {
    env.drop();
  }
});
