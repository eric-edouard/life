// Local-only wake-word onboarding seed storage (`POST /owner-voice/wake-seeds`).
//
// Accepts explicitly consented owner "Hey Life" Ogg Opus samples during onboarding or Settings,
// decodes them locally in-process via bundled WASM libopus into 16 kHz mono PCM16 WAVs inside
// `LIFE_STATE_DIR/wake-eval/flywheel-clips/train/pos/` (no external FFmpeg required on macOS or
// Windows), and cleans up temporary files. Never uploads audio.

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";

import { clock } from "@life/server/src/core/clock";

import { wakeStateDirOf } from "../routes/wake-model";
import { decodeWakeWav } from "./wake-audio";

export const WAKE_SEED_CONSENT_HEADER = "x-wake-seed-consent";
export const WAKE_SEED_CONSENT_VALUE = "local-retain";
export const WAKE_SEED_TARGET = 1; // One guided 5-repetition recording (or multiple clips) seeds training.
const MIN_SEED_SECONDS = 3;
const MAX_SEED_SECONDS = 20;
const PCM16_MONO_16KHZ_BYTES_PER_SEC = 32_000;

/** Parses the RIFF WAV `data` chunk byte length regardless of extra metadata chunks. */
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

export function seedsDirOf(stateDir: string): string {
  return join(stateDir, "wake-eval", "flywheel-clips", "train", "pos");
}

export function countSeedWavs(dir: string): number {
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

interface SeedOptions {
  platform?: NodeJS.Platform;
  stateDir?: string;
}

function seedStorage(opts: SeedOptions) {
  const platform = opts.platform ?? process.platform;
  if (platform !== "darwin" && platform !== "win32") {
    return null;
  }
  const root = opts.stateDir ?? wakeStateDirOf(platform);
  if (root === null || !isAbsolute(root)) {
    return null;
  }
  return { dir: seedsDirOf(root) };
}

function statusOf(dir?: string): WakeSeedStatus {
  const count = dir !== undefined && dir !== "" ? countSeedWavs(dir) : 0;
  return {
    count,
    state:
      dir !== undefined && dir !== ""
        ? count >= WAKE_SEED_TARGET
          ? "ready"
          : "needed"
        : "unavailable",
    target: WAKE_SEED_TARGET,
  };
}

export function readWakeSeedStatus(opts: SeedOptions = {}): WakeSeedStatus {
  return statusOf(seedStorage(opts)?.dir);
}

export async function saveWakeSeed(
  oggBytes: Uint8Array,
  opts: SeedOptions = {}
): Promise<WakeSeedStatus> {
  const storage = seedStorage(opts);
  if (!storage) {
    return statusOf();
  }
  const { dir } = storage;
  const id = `${clock().getTime()}_${crypto.randomUUID().slice(0, 8)}`;
  const tempWav = join(dir, `.tmp_${id}`);
  const finalWav = join(dir, `seed_${id}.wav`);
  const retry = (): WakeSeedStatus => ({ ...statusOf(dir), state: "retry" });
  try {
    mkdirSync(dir, { recursive: true });
    const wav = await decodeWakeWav(oggBytes);
    if (wav === null) {
      return retry();
    }
    writeFileSync(tempWav, wav);
    const pcmBytes = wavDataBytes(tempWav);
    const decodedSeconds =
      pcmBytes === null ? -1 : pcmBytes / PCM16_MONO_16KHZ_BYTES_PER_SEC;
    if (
      decodedSeconds < MIN_SEED_SECONDS ||
      decodedSeconds > MAX_SEED_SECONDS
    ) {
      return retry();
    }
    renameSync(tempWav, finalWav);
    return statusOf(dir);
  } catch {
    return retry();
  } finally {
    try {
      if (existsSync(tempWav)) {
        unlinkSync(tempWav);
      }
    } catch {
      // Best-effort temp cleanup.
    }
  }
}
