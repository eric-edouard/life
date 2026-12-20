// Local-only wake-word onboarding seed storage (`POST /owner-voice/wake-seeds`).
//
// Accepts explicitly consented owner "Hey Life" Ogg Opus samples during onboarding or Settings,
// transcodes them locally via ffmpeg into 16 kHz mono PCM16 WAVs inside
// `LIFE_STATE_DIR/wake-eval/flywheel-clips/train/pos/`, and cleans up temporary files.
// Never uploads audio; macOS-only (returns `unavailable` on Windows or when ffmpeg is missing).

import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { clock } from "@life/server/src/core/clock";

import { wakeStateDirOf } from "../routes/wake-model";
import { resolveLocalFfmpeg } from "./clips";

export const WAKE_SEED_CONSENT_HEADER = "x-wake-seed-consent";
export const WAKE_SEED_CONSENT_VALUE = "local-retain";
export const WAKE_SEED_TARGET = 1; // One guided 5-repetition recording (or multiple clips) seeds training.
const MIN_SEED_SECONDS = 3;
const MAX_SEED_SECONDS = 20;
const PCM16_MONO_16KHZ_BYTES_PER_SEC = 32_000;

/** Parses the RIFF WAV `data` chunk byte length regardless of extra metadata chunks (e.g. FFmpeg LIST/INFO). */
export function wavDataBytes(wavPath: string): number | null {
  const buf = readFileSync(wavPath);
  if (
    buf.byteLength < 12 ||
    buf.toString("ascii", 0, 4) !== "RIFF" ||
    buf.toString("ascii", 8, 12) !== "WAVE"
  ) {
    return null;
  }
  let offset = 12;
  while (offset + 8 <= buf.byteLength) {
    const chunkId = buf.toString("ascii", offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    if (chunkId === "data") {
      return Math.min(chunkSize, buf.byteLength - (offset + 8));
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  return null;
}

export type WakeSeedState = "needed" | "ready" | "retry" | "unavailable";

export interface WakeSeedStatus {
  count: number;
  state: WakeSeedState;
  target: number;
}

function seedsDirOf(stateDir: string): string {
  return join(stateDir, "wake-eval", "flywheel-clips", "train", "pos");
}

function countSeedWavs(dir: string): number {
  if (!existsSync(dir)) {
    return 0;
  }
  try {
    return readdirSync(dir).filter(
      (name) => name.startsWith("seed_") && name.endsWith(".wav")
    ).length;
  } catch {
    return 0;
  }
}

function transcodeOggToWav(
  ffmpegBin: string,
  inputPath: string,
  outputPath: string
): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(
      ffmpegBin,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        inputPath,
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

export function readWakeSeedStatus(opts?: {
  ffmpegBinary?: string;
  platform?: NodeJS.Platform;
  stateDir?: string;
}): WakeSeedStatus {
  const platform = opts?.platform ?? process.platform;
  if (platform !== "darwin") {
    return { count: 0, state: "unavailable", target: WAKE_SEED_TARGET };
  }
  const ffmpeg = resolveLocalFfmpeg(opts?.ffmpegBinary);
  if (!ffmpeg) {
    return { count: 0, state: "unavailable", target: WAKE_SEED_TARGET };
  }
  const stateDir = opts?.stateDir ?? wakeStateDirOf();
  const count = countSeedWavs(seedsDirOf(stateDir));
  return {
    count,
    state: count >= WAKE_SEED_TARGET ? "ready" : "needed",
    target: WAKE_SEED_TARGET,
  };
}

export async function saveWakeSeed(
  oggBytes: Uint8Array,
  opts?: {
    ffmpegBinary?: string;
    platform?: NodeJS.Platform;
    stateDir?: string;
    transcodeFn?: (inputPath: string, outputPath: string) => Promise<boolean>;
  }
): Promise<WakeSeedStatus> {
  const platform = opts?.platform ?? process.platform;
  if (platform !== "darwin") {
    return { count: 0, state: "unavailable", target: WAKE_SEED_TARGET };
  }
  const ffmpeg = resolveLocalFfmpeg(opts?.ffmpegBinary);
  if (!ffmpeg && !opts?.transcodeFn) {
    return { count: 0, state: "unavailable", target: WAKE_SEED_TARGET };
  }

  const stateDir = opts?.stateDir ?? wakeStateDirOf();
  const dir = seedsDirOf(stateDir);
  mkdirSync(dir, { recursive: true });

  const id = `${clock().getTime()}_${crypto.randomUUID().slice(0, 8)}`;
  const tempInput = join(dir, `.tmp_${id}.ogg`);
  const tempWav = join(dir, `.tmp_${id}.wav`);
  const finalWav = join(dir, `seed_${id}.wav`);

  try {
    writeFileSync(tempInput, oggBytes);
    const ok = opts?.transcodeFn
      ? await opts.transcodeFn(tempInput, tempWav)
      : await transcodeOggToWav(ffmpeg!, tempInput, tempWav);
    if (!ok) {
      const count = countSeedWavs(dir);
      return { count, state: "retry", target: WAKE_SEED_TARGET };
    }
    // Validate the decoded 16 kHz mono PCM16 WAV `data` chunk duration so concatenated Ogg streams cannot exceed 20 s.
    const pcmBytes = wavDataBytes(tempWav);
    const decodedSeconds =
      pcmBytes === null ? -1 : pcmBytes / PCM16_MONO_16KHZ_BYTES_PER_SEC;
    if (
      decodedSeconds < MIN_SEED_SECONDS ||
      decodedSeconds > MAX_SEED_SECONDS
    ) {
      const count = countSeedWavs(dir);
      return { count, state: "retry", target: WAKE_SEED_TARGET };
    }
    renameSync(tempWav, finalWav);
    const count = countSeedWavs(dir);
    return {
      count,
      state: count >= WAKE_SEED_TARGET ? "ready" : "needed",
      target: WAKE_SEED_TARGET,
    };
  } finally {
    for (const tmp of [tempInput, tempWav]) {
      try {
        if (existsSync(tmp)) {
          unlinkSync(tmp);
        }
      } catch {
        // Best-effort temp cleanup.
      }
    }
  }
}
