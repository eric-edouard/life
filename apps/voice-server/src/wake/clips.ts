// Local-only 16 kHz mono WAV clip extractor for the Hey Life wake-word flywheel.
//
// Rechecks quiet ranges and job.map (`keptAt`) before slicing any audio, rejects missing or
// discontinuous spans, and always cleans up temporary files on success, failure, and boot.

import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";

import type { Db } from "@voice/db";
import { transcriptionJobs } from "@voice/db/schema";
import { inArray } from "drizzle-orm";

import type { AudioStore } from "../store/index";
import { quietIn } from "../store/index";
import { keptAt } from "../transcribe/index";
import type { ClassifiedExample } from "./drift";

const CLIP_DURATION_S = 2.0;
const CLIP_DURATION_MS = CLIP_DURATION_S * 1000;
const QUIET_PAD_MS = 500;

export interface ExtractedClip {
  captureEndMs: number;
  captureStartMs: number;
  jobId: string;
  kind: "fn" | "fp" | "tp";
  wavPath: string;
}

export interface ClipExtractionResult {
  extracted: ExtractedClip[];
  skipped: number;
}

export function resolveLocalFfmpeg(
  configured?: string,
  platform = process.platform
): string | null {
  if (platform === "win32") {
    return configured && isAbsolute(configured) && existsSync(configured)
      ? configured
      : null;
  }
  const candidates = [
    configured,
    "/opt/homebrew/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "/usr/bin/ffmpeg",
  ].filter((c): c is string => Boolean(c));
  for (const bin of candidates) {
    if (existsSync(bin)) {
      return bin;
    }
  }
  return null;
}

export function cleanupFlywheelWork(workRoot: string): void {
  try {
    rmSync(workRoot, { force: true, recursive: true });
  } catch {
    // Best-effort cleanup of temp scratch.
  }
}

function runFfmpegSlice(
  ffmpegBin: string,
  inputPath: string,
  outputPath: string,
  offsetSec: number,
  durationSec: number
): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(
      ffmpegBin,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-ss",
        offsetSec.toFixed(3),
        "-i",
        inputPath,
        "-t",
        durationSec.toFixed(3),
        "-ar",
        "16000",
        "-ac",
        "1",
        "-acodec",
        "pcm_s16le",
        outputPath,
      ],
      { stdio: "ignore" }
    );
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0 && existsSync(outputPath)));
  });
}

/**
 * Maps the ENTIRE extracted interval `[captureStartMs, captureStartMs + durationMs)` into prepared
 * audio seconds using `keptAt`. Returns `null` if the full extraction window does not sit inside
 * a single continuous kept segment (preventing any leak across a VAD cut into unrelated audio).
 */
export function mapContinuousAudioOffset(
  map: NonNullable<(typeof transcriptionJobs.$inferSelect)["map"]>,
  captureStartMs: number,
  durationMs = CLIP_DURATION_MS
): number | null {
  if (durationMs <= 0) {
    return null;
  }
  const startHit = keptAt(map, captureStartMs);
  if (!startHit) {
    return null;
  }
  const extractEndMs = captureStartMs + durationMs;
  if (startHit.end < extractEndMs) {
    return null;
  }
  return Math.max(0, startHit.prepared / 1000);
}

/**
 * Extracts 2.0 s 16 kHz mono PCM16 WAV clips for classified wake examples into `workDir`.
 * Rechecks quiet ranges and continuous audio mapping before touching any audio bytes.
 */
export async function extractWakeClips(
  db: Db,
  audio: AudioStore,
  examples: ClassifiedExample[],
  opts: {
    ffmpegBin: string;
    sliceFn?: (
      inputPath: string,
      outputPath: string,
      offsetSec: number,
      durationSec: number
    ) => Promise<boolean>;
    workDir: string;
  }
): Promise<ClipExtractionResult> {
  if (examples.length === 0) {
    return { extracted: [], skipped: 0 };
  }

  const jobIds = [
    ...new Set(
      examples.map((e) => e.jobId).filter((id): id is string => Boolean(id))
    ),
  ];
  if (jobIds.length === 0) {
    return { extracted: [], skipped: examples.length };
  }

  const jobs = db
    .select({
      id: transcriptionJobs.id,
      map: transcriptionJobs.map,
      objectKey: transcriptionJobs.objectKey,
      preparedDurationSeconds: transcriptionJobs.preparedDurationSeconds,
    })
    .from(transcriptionJobs)
    .where(inArray(transcriptionJobs.id, jobIds))
    .all();
  const jobById = new Map(jobs.map((j) => [j.id, j]));

  let minMs = Number.POSITIVE_INFINITY;
  let maxMs = Number.NEGATIVE_INFINITY;
  for (const e of examples) {
    minMs = Math.min(minMs, e.captureStartMs - QUIET_PAD_MS);
    maxMs = Math.max(
      maxMs,
      Math.max(e.captureEndMs, e.captureStartMs + CLIP_DURATION_MS) +
        QUIET_PAD_MS
    );
  }
  const quiet = quietIn(db, [minMs, maxMs]);
  const overlapsQuiet = (startMs: number, endMs: number) =>
    quiet.some(
      ([qStart, qEnd]) =>
        qStart < endMs + QUIET_PAD_MS && qEnd > startMs - QUIET_PAD_MS
    );

  mkdirSync(join(opts.workDir, "pos"), { recursive: true });
  mkdirSync(join(opts.workDir, "neg"), { recursive: true });

  const extracted: ExtractedClip[] = [];
  let skipped = 0;

  for (const ex of examples) {
    if (!ex.jobId) {
      skipped += 1;
      continue;
    }
    const job = jobById.get(ex.jobId);
    if (!job?.objectKey || !job.map) {
      skipped += 1;
      continue;
    }
    const extractEndMs = ex.captureStartMs + CLIP_DURATION_MS;
    if (
      overlapsQuiet(ex.captureStartMs, Math.max(ex.captureEndMs, extractEndMs))
    ) {
      skipped += 1;
      continue;
    }
    const offsetSec = mapContinuousAudioOffset(
      job.map,
      ex.captureStartMs,
      CLIP_DURATION_MS
    );
    if (
      offsetSec === null ||
      offsetSec + CLIP_DURATION_S > job.preparedDurationSeconds
    ) {
      skipped += 1;
      continue;
    }
    const rawBytes = await audio.get(job.objectKey);
    if (!rawBytes || rawBytes.byteLength === 0) {
      skipped += 1;
      continue;
    }

    const tempInput = join(
      opts.workDir,
      `src-${ex.jobId}-${ex.captureStartMs}.ogg`
    );
    const bucket = ex.kind === "fp" ? "neg" : "pos";
    const wavPath = join(
      opts.workDir,
      bucket,
      `${ex.jobId}_${ex.captureStartMs}.wav`
    );

    try {
      writeFileSync(tempInput, rawBytes);
      const ok = opts.sliceFn
        ? await opts.sliceFn(tempInput, wavPath, offsetSec, CLIP_DURATION_S)
        : await runFfmpegSlice(
            opts.ffmpegBin,
            tempInput,
            wavPath,
            offsetSec,
            CLIP_DURATION_S
          );
      if (ok) {
        extracted.push({
          captureEndMs: ex.captureEndMs,
          captureStartMs: ex.captureStartMs,
          jobId: ex.jobId,
          kind: ex.kind,
          wavPath,
        });
      } else {
        skipped += 1;
      }
    } finally {
      try {
        unlinkSync(tempInput);
      } catch {
        // Temp input already removed.
      }
    }
  }

  return { extracted, skipped };
}
