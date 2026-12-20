// The same bundled libopus used for pendant VAD. An iPhone sample is one mono
// Opus stream. Its final granule can trim the last packet, never whole packets.
import * as opus from "opus-decoder";

import { readOggOpus } from "../shared/index";

const RATE = 16_000;

export async function decodeSeed(bytes: Uint8Array): Promise<Buffer | null> {
  const ogg = readOggOpus(bytes);
  if (
    !ogg ||
    ogg.head[9] !== 1 ||
    ogg.head[18] !== 0 ||
    ogg.samples < 3 * 48_000 ||
    ogg.samples > 20 * 48_000
  ) {
    return null;
  }
  const skip = Math.round(ogg.preSkip / 3);
  const frames = Math.round(ogg.samples / 3);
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

  const decoder = new opus.OpusDecoder({ channels: 1, sampleRate: RATE });
  await decoder.ready;
  try {
    let at = -skip;
    for (const packet of ogg.audio) {
      if (
        !packet.length ||
        at >= frames ||
        Buffer.from(packet).toString("ascii", 0, 8) === "OpusHead"
      ) {
        return null;
      }
      const frame = decoder.decodeFrame(packet);
      const samples = frame.channelData[0];
      if (frame.errors.length || !samples?.length) {
        return null;
      }
      for (const sample of samples) {
        if (at >= 0 && at < frames) {
          wav.writeInt16LE(
            Math.max(-32_768, Math.min(32_767, Math.round(sample * 32_768))),
            44 + at * 2
          );
        }
        at++;
      }
    }
    return at >= frames ? wav : null;
  } finally {
    decoder.free();
  }
}
