// The same bundled libopus used for pendant VAD. A seed or prepared recording is one mono
// Opus stream. Its final granule can trim the last packet, never whole packets.
import { setImmediate as yieldToHost } from "node:timers/promises";

import * as opus from "opus-decoder";

import { readOggOpus } from "../shared/index";

const RATE = 16_000;

export const CLIP_DURATION_S = 2;

function isValidWakeOgg(
  ogg: ReturnType<typeof readOggOpus>,
  clipStartSec?: number
): ogg is NonNullable<ReturnType<typeof readOggOpus>> {
  if (
    !ogg ||
    ogg.head[9] !== 1 ||
    ogg.head[18] !== 0 ||
    !Number.isSafeInteger(ogg.samples)
  ) {
    return false;
  }
  return (
    clipStartSec !== undefined ||
    (ogg.samples >= 3 * 48_000 && ogg.samples <= 20 * 48_000)
  );
}

function buildMonoWavHeader(frames: number): Buffer {
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(frames * 2, 40);
  return wav;
}

function copyFrameSamples(
  wav: Buffer,
  samples: Float32Array,
  at: number,
  start: number,
  frames: number
): void {
  const end = Math.min(samples.length, start + frames - at);
  for (let i = Math.max(0, start - at); i < end; i++) {
    wav.writeInt16LE(
      Math.max(
        -32_768,
        Math.min(32_767, Math.round((samples[i] ?? 0) * 32_768))
      ),
      44 + (at + i - start) * 2
    );
  }
}

// Only setup takes the entire recording. For a prepared job keep decoder state
// across packets, but copy just the checked interval, even for long recordings.
export async function decodeOggWav(
  bytes: Uint8Array,
  clipStartSec?: number,
  clipSeconds = CLIP_DURATION_S
): Promise<Buffer | null> {
  const ogg = readOggOpus(bytes);
  if (!isValidWakeOgg(ogg, clipStartSec)) {
    return null;
  }
  const skip = Math.round(ogg.preSkip / 3);
  const total = Math.round(ogg.samples / 3);
  const start = Math.round((clipStartSec ?? 0) * RATE);
  const frames =
    clipStartSec === undefined ? total : Math.round(clipSeconds * RATE);
  if (!Number.isSafeInteger(start) || start < 0 || start + frames > total) {
    return null;
  }
  const wav = buildMonoWavHeader(frames);
  const decoder = new opus.OpusDecoder({ channels: 1, sampleRate: RATE });
  await decoder.ready;
  try {
    let at = -skip;
    let packets = 0;
    for (const packet of ogg.audio) {
      if (++packets % 250 === 0) {
        await yieldToHost();
      }
      if (
        !packet.length ||
        at >= total ||
        Buffer.from(packet).toString("ascii", 0, 8) === "OpusHead"
      ) {
        return null;
      }
      const frame = decoder.decodeFrame(packet);
      const samples = frame.channelData[0];
      if (
        frame.errors.length > 0 ||
        samples === undefined ||
        samples.length === 0
      ) {
        return null;
      }
      copyFrameSamples(wav, samples, at, start, frames);
      at += samples.length;
    }
    return at >= total ? wav : null;
  } finally {
    decoder.free();
  }
}
