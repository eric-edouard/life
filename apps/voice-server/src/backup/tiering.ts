// Nightly tiered audio storage (docs/voice/transcription-server.md):
//   - Tier 1 (0–30 days): raw/*.pack and blocks/*.ogg (24 kbps) untouched.
//   - Tier 2 (30–90 days): settled completed blocks transcoded to Opus 16 kbps VOIP (16 kHz mono,
//     no silence trim); local raw/*.pack pruned only after a verified permanent `--tag cold-packs`
//     restic snapshot succeeds.
//   - Tier 3 (>= 90 days): settled completed blocks transcoded to Opus 12 kbps VOIP (16 kHz mono,
//     no silence trim).

import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import type { Db } from "@voice/db";

import { oggOpusSeconds } from "../shared/index";
import type { AudioStore, DueAudioTierJob } from "../store/index";
import {
  AUDIO_TIER_COLD,
  audioKey,
  blockKey,
  dueAudioTierJobs,
  dueColdPacks,
  isBlockKey,
  markJobAudioTierOnly,
  markPacksColdPruned,
  ownerClock,
  record,
  recordedOn,
  reportError,
  storeAudio,
  updateJobAudioTier,
} from "../store/index";
import type { Restic } from "./restic";

const DAY_MS = 86_400_000;
const WARM_TIER_DAYS = 30;
const COLD_TIER_DAYS = 90;
const WARM_BITRATE_KBPS = 16;
const COLD_BITRATE_KBPS = 12;

const TIERING_HOUR = 4;
const MAX_TRANSCODES_PER_RUN = 200;
const MAX_PRUNE_PACKS_PER_RUN = 500;
const TRANSCODE_TIMEOUT_MS = 120_000;
const DURATION_TOLERANCE_SECONDS = 0.5;
const DURATION_TOLERANCE_RATIO = 0.02;

export type OpusTranscoder = (
  input: Uint8Array,
  bitrateKbps: number
) => Promise<Uint8Array>;

export interface TieringConfig {
  FFMPEG_BINARY?: string;
  IDENTITY_RECOGNITION?: "on" | "off";
  IDENTITY_URL?: string;
}

export interface TieringResult {
  bytesSaved: number;
  coldSnapshotId: string | null;
  deferred: boolean;
  packsPruned: number;
  skipped: number;
  transcoded: number;
}

const POSIX_FFMPEG_DIRS = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/opt/local/bin",
  "/usr/bin",
];

function windowsFfmpegDirs(env: Record<string, string | undefined>): string[] {
  const dirs: string[] = [];
  if (env.LOCALAPPDATA !== undefined && env.LOCALAPPDATA !== "") {
    dirs.push(win32.join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links"));
  }
  if (env.USERPROFILE !== undefined && env.USERPROFILE !== "") {
    dirs.push(win32.join(env.USERPROFILE, "scoop", "shims"));
  }
  dirs.push("C:\\ProgramData\\chocolatey\\bin");
  if (env.ProgramFiles !== undefined && env.ProgramFiles !== "") {
    dirs.push(win32.join(env.ProgramFiles, "ffmpeg", "bin"));
  }
  return dirs;
}

// Finds `ffmpeg` from config, PATH, bundled tools/bin, or standard macOS/Linux/Windows locations without importing core/proc.
export function resolveFfmpegBinary(configured?: string): string | null {
  if (configured !== undefined && configured.length > 0) {
    return configured;
  }
  const onPath = Bun.which("ffmpeg");
  if (onPath !== null && onPath.length > 0) {
    return onPath;
  }
  const isWin = process.platform === "win32";
  const path = isWin ? win32 : posix;
  const execDir = path.dirname(process.execPath);
  const dirs = [
    path.join(execDir, "tools", "bin"),
    ...(isWin ? windowsFfmpegDirs(process.env) : POSIX_FFMPEG_DIRS),
  ];
  const filename = isWin ? "ffmpeg.exe" : "ffmpeg";
  for (const dir of dirs) {
    const candidate = path.join(dir, filename);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

// Transcodes an Ogg Opus buffer to 16 kHz mono VOIP VBR at `bitrateKbps` without silence trimming.
export async function transcodeOpus(
  ffmpeg: string,
  input: Uint8Array,
  bitrateKbps: number,
  timeoutMs = TRANSCODE_TIMEOUT_MS
): Promise<Uint8Array> {
  const dir = await mkdtemp(join(tmpdir(), "voice-tier-"));
  const inputPath = join(dir, "in.ogg");
  const outputPath = join(dir, "out.ogg");
  try {
    await writeFile(inputPath, input);
    const { BUN_BE_BUN: _bunBeBun, ...childEnv } = process.env;
    const proc = Bun.spawn(
      [
        ffmpeg,
        "-loglevel",
        "error",
        "-y",
        "-i",
        inputPath,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "libopus",
        "-b:a",
        `${bitrateKbps}k`,
        "-vbr",
        "on",
        "-application",
        "voip",
        "-f",
        "ogg",
        outputPath,
      ],
      { env: childEnv, stderr: "pipe", stdout: "ignore" }
    );
    const state = { timedOut: false };
    const timer = setTimeout(() => {
      state.timedOut = true;
      proc.kill();
    }, timeoutMs);
    const [code, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stderr).text(),
    ]).finally(() => clearTimeout(timer));
    if (state.timedOut) {
      throw new Error(`ffmpeg timed out after ${timeoutMs} ms`);
    }
    if (code !== 0) {
      throw new Error(`ffmpeg exited ${code}: ${stderr.trim().slice(-240)}`);
    }
    return await Bun.file(outputPath).bytes();
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

const isDurationMatching = (before: number, after: number | null): boolean => {
  if (after === null || after <= 0) {
    return false;
  }
  const tolerance = Math.max(
    DURATION_TOLERANCE_SECONDS,
    before * DURATION_TOLERANCE_RATIO
  );
  return Math.abs(after - before) <= tolerance;
};

const targetKeyFor = (job: DueAudioTierJob, newSha: string): string => {
  if (
    isBlockKey(job.objectKey) &&
    job.sourceId !== null &&
    job.firstPage !== null
  ) {
    return blockKey(job.sourceId, job.firstPage, newSha);
  }
  return audioKey(newSha);
};

async function tierOneJob(
  db: Db,
  audio: AudioStore,
  transcode: OpusTranscoder,
  job: DueAudioTierJob
): Promise<{ bytesSaved: number; status: "skipped" | "transcoded" }> {
  const sourceBytes = await audio.get(job.objectKey);
  if (!sourceBytes || sha256Hex(sourceBytes) !== job.audioSha256) {
    return { bytesSaved: 0, status: "skipped" };
  }
  const beforeSeconds = oggOpusSeconds(sourceBytes);
  if (beforeSeconds === null || beforeSeconds <= 0) {
    return { bytesSaved: 0, status: "skipped" };
  }
  const bitrateKbps =
    job.targetTier === AUDIO_TIER_COLD ? COLD_BITRATE_KBPS : WARM_BITRATE_KBPS;
  let newBytes: Uint8Array;
  try {
    newBytes = await transcode(sourceBytes, bitrateKbps);
  } catch (error) {
    reportError(db, "audio tiering transcode", error);
    return { bytesSaved: 0, status: "skipped" };
  }
  if (!isDurationMatching(beforeSeconds, oggOpusSeconds(newBytes))) {
    reportError(
      db,
      "audio tiering verify",
      new Error(`duration mismatch for job ${job.id} at tier ${job.targetTier}`)
    );
    return { bytesSaved: 0, status: "skipped" };
  }
  // Already at or below target size: keep original bytes untouched and advance the tier marker.
  if (newBytes.length >= sourceBytes.length) {
    markJobAudioTierOnly(db, {
      expectedKey: job.objectKey,
      expectedSha: job.audioSha256,
      expectedTier: job.audioTier,
      jobId: job.id,
      targetTier: job.targetTier,
    });
    return { bytesSaved: 0, status: "transcoded" };
  }
  const newSha = sha256Hex(newBytes);
  const newKey = targetKeyFor(job, newSha);
  const stored = await storeAudio(audio, newKey, newBytes, newSha);
  if (!stored) {
    return { bytesSaved: 0, status: "skipped" };
  }
  const outcome = updateJobAudioTier(db, {
    expectedKey: job.objectKey,
    expectedSha: job.audioSha256,
    expectedTier: job.audioTier,
    jobId: job.id,
    newKey,
    newSha,
    targetTier: job.targetTier,
  });
  if (!outcome.applied) {
    if (outcome.canDeleteNewKey) {
      await audio
        .delete(newKey)
        .catch((error: unknown) =>
          reportError(db, "audio tiering cleanup", error)
        );
    }
    return { bytesSaved: 0, status: "skipped" };
  }
  if (outcome.canDeleteOldKey) {
    await audio
      .delete(job.objectKey)
      .catch((error: unknown) =>
        reportError(db, "audio tiering old delete", error)
      );
  }
  return {
    bytesSaved: sourceBytes.length - newBytes.length,
    status: "transcoded",
  };
}

async function pruneColdPacks(
  db: Db,
  audio: AudioStore,
  restic: Pick<Restic, "archiveColdPacks">,
  now: Date,
  limit: number
): Promise<{
  bytesSaved: number;
  coldSnapshotId: string | null;
  deferred: boolean;
  packsPruned: number;
}> {
  const olderThan = new Date(now.getTime() - WARM_TIER_DAYS * DAY_MS);
  const candidates = dueColdPacks(db, olderThan, limit);
  if (candidates.length === 0) {
    return {
      bytesSaved: 0,
      coldSnapshotId: null,
      deferred: false,
      packsPruned: 0,
    };
  }
  const verified: typeof candidates = [];
  for (const pack of candidates) {
    if (await audio.matches(pack.key, pack.sha256)) {
      verified.push(pack);
    }
  }
  if (verified.length === 0) {
    return {
      bytesSaved: 0,
      coldSnapshotId: null,
      deferred: false,
      packsPruned: 0,
    };
  }
  const keys = verified.map((pack) => pack.key);
  const snapshotId = await restic.archiveColdPacks(keys);
  if (snapshotId === null || snapshotId === "") {
    return {
      bytesSaved: 0,
      coldSnapshotId: null,
      deferred: true,
      packsPruned: 0,
    };
  }
  const prunedKeys = markPacksColdPruned(db, keys, snapshotId, now);
  const bytesByKey = new Map(verified.map((pack) => [pack.key, pack.bytes]));
  let bytesSaved = 0;
  for (const key of prunedKeys) {
    await audio
      .delete(key)
      .catch((error: unknown) =>
        reportError(db, "cold pack local delete", error)
      );
    bytesSaved += bytesByKey.get(key) ?? 0;
  }
  return {
    bytesSaved,
    coldSnapshotId: snapshotId,
    deferred: false,
    packsPruned: prunedKeys.length,
  };
}

export function audioTiering(
  db: Db,
  config: TieringConfig,
  audio: AudioStore,
  restic: Pick<Restic, "archiveColdPacks"> | null,
  {
    maxPacks = MAX_PRUNE_PACKS_PER_RUN,
    maxTranscodes = MAX_TRANSCODES_PER_RUN,
    transcode,
  }: {
    maxPacks?: number;
    maxTranscodes?: number;
    transcode?: OpusTranscoder | null;
  } = {}
) {
  let lastNight = "";
  let running = Promise.resolve();
  const requireExcerpts =
    config.IDENTITY_RECOGNITION !== "off" && Boolean(config.IDENTITY_URL);

  const resolveTranscoder = (): OpusTranscoder | null => {
    if (transcode !== undefined) {
      return transcode;
    }
    const ffmpeg = resolveFfmpegBinary(config.FFMPEG_BINARY);
    return ffmpeg === null
      ? null
      : (input, bitrateKbps) => transcodeOpus(ffmpeg, input, bitrateKbps);
  };

  async function runOnce(now = clock()): Promise<TieringResult> {
    let transcoded = 0;
    let skipped = 0;
    let bytesSaved = 0;
    const transcoder = resolveTranscoder();
    if (transcoder) {
      const warmBefore = new Date(now.getTime() - WARM_TIER_DAYS * DAY_MS);
      const coldBefore = new Date(now.getTime() - COLD_TIER_DAYS * DAY_MS);
      const jobs = dueAudioTierJobs(db, {
        coldBefore,
        limit: maxTranscodes,
        requireExcerpts,
        warmBefore,
      });
      for (const job of jobs) {
        const step = await tierOneJob(db, audio, transcoder, job);
        if (step.status === "transcoded") {
          transcoded += 1;
          bytesSaved += step.bytesSaved;
        } else {
          skipped += 1;
        }
      }
    }
    let packsPruned = 0;
    let coldSnapshotId: string | null = null;
    let deferred = false;
    if (restic) {
      try {
        const pruned = await pruneColdPacks(db, audio, restic, now, maxPacks);
        packsPruned = pruned.packsPruned;
        coldSnapshotId = pruned.coldSnapshotId;
        deferred = pruned.deferred;
        bytesSaved += pruned.bytesSaved;
      } catch (error) {
        reportError(db, "cold pack pruning", error);
      }
    }
    return {
      bytesSaved,
      coldSnapshotId,
      deferred,
      packsPruned,
      skipped,
      transcoded,
    };
  }

  return {
    nightly(at = clock()) {
      const { date, hour } = ownerClock(at);
      if (hour < TIERING_HOUR || date === lastNight) {
        return null;
      }
      lastNight = date;
      running = running.then(async () => {
        try {
          if (recordedOn(db, "audio.tiering", date)) {
            return;
          }
          const result = await runOnce(at);
          if (result.deferred) {
            if (lastNight === date) {
              lastNight = "";
            }
            return;
          }
          record(db, "audio.tiering", {
            bytesSaved: result.bytesSaved,
            day: date,
            packsPruned: result.packsPruned,
            skipped: result.skipped,
            transcoded: result.transcoded,
          });
        } catch (error) {
          reportError(db, "audio tiering", error);
        }
      });
      return running;
    },
    runOnce,
  };
}

export type AudioTiering = ReturnType<typeof audioTiering>;
