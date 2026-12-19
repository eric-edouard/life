import { sha256Hex } from "@life/server/src/core/hash";

import { oggOpusSeconds } from "./audio";

// How far the declared duration may stray from the measured one (rounding, not billing).
const DURATION_TOLERANCE_SECONDS = 1;

// The upload's measured duration, or why it is refused.
export function measureUpload(
  bytes: ArrayBuffer,
  audioSha256: string,
  declared: number
):
  | number
  | { error: "audio_hash_mismatch" | "invalid_audio"; message: string } {
  if (sha256Hex(bytes) !== audioSha256) {
    return {
      error: "audio_hash_mismatch",
      message: "audio does not match audioSha256",
    };
  }
  const measured = oggOpusSeconds(new Uint8Array(bytes));
  if (measured === null) {
    return { error: "invalid_audio", message: "audio must be Ogg Opus" };
  }
  return Math.abs(measured - declared) > DURATION_TOLERANCE_SECONDS
    ? {
        error: "invalid_audio",
        message: `audio lasts ${measured} s, not the declared ${declared} s`,
      }
    : measured;
}
