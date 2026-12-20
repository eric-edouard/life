import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../app";
import { pendantOggOpus } from "../cut/audio";
import { services } from "../services";
import { memoryAudioStore } from "../store/audio-store";
import {
  OWNER_TOKEN,
  oggOpus,
  testConfig,
  testDb,
} from "../test-support/testing";
import {
  readWakeSeedStatus,
  saveWakeSeed,
  WAKE_SEED_CONSENT_HEADER,
  WAKE_SEED_CONSENT_VALUE,
} from "./seeds";

const dir = mkdtempSync(join(tmpdir(), "wake-seeds-test-"));

afterAll(() => {
  rmSync(dir, { force: true, recursive: true });
});

function makeWavWithInfoChunk(pcmBytes: number): Uint8Array {
  // 12 (RIFF/WAVE) + 24 (fmt ) + 34 (LIST/INFO, 26-byte payload) + 8 (data hdr) = 78-byte FFmpeg-style header.
  const header = Buffer.alloc(78);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(70 + pcmBytes, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("LIST", 36, "ascii");
  header.writeUInt32LE(26, 40);
  header.write("INFOISFT\x0E\x00\x00\x00Lavf61.0.100\x00\x00", 44, "latin1");
  header.write("data", 70, "ascii");
  header.writeUInt32LE(pcmBytes, 74);
  return Buffer.concat([header, Buffer.alloc(pcmBytes)]);
}

describe("wake onboarding seeds", () => {
  test("Windows uses the bundled decoder and publishes only a complete bounded WAV", async () => {
    const opts = {
      platform: "win32",
      stateDir: join(dir, "Windows PC"),
    } as const;
    const pos = join(
      opts.stateDir,
      "wake-eval",
      "flywheel-clips",
      "train",
      "pos"
    );
    expect(readWakeSeedStatus(opts).state).toBe("needed");
    expect(readWakeSeedStatus({ ...opts, stateDir: "" }).state).toBe(
      "unavailable"
    );
    const clip = (packets: number, ms: number) =>
      pendantOggOpus(
        Array.from(
          { length: packets },
          () => new Uint8Array([0xf8, 0xff, 0xfe])
        ),
        ms
      );
    const valid = clip(150, 3000);
    for (const bad of [
      oggOpus(8),
      clip(149, 3000),
      clip(151, 3000),
      clip(1001, 20_020),
      Buffer.concat([valid, valid]),
    ]) {
      expect((await saveWakeSeed(bad, opts)).state).toBe("retry");
    }
    expect(readdirSync(pos)).toEqual([]);
    expect((await saveWakeSeed(valid, opts)).state).toBe("ready");
    expect(readWakeSeedStatus(opts)).toEqual({
      count: 1,
      state: "ready",
      target: 1,
    });
    const names = readdirSync(pos);
    expect(names).toHaveLength(1);
    const bytes = readFileSync(join(pos, names[0]!));
    expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
    expect(bytes.readUInt16LE(22)).toBe(1);
    expect(bytes.readUInt32LE(24)).toBe(16_000);
    expect(bytes.readUInt16LE(34)).toBe(16);
    expect(bytes.readUInt32LE(40)).toBe(96_000);
    expect(bytes.byteLength).toBe(96_044);
    expect((await saveWakeSeed(clip(1000, 20_000), opts)).count).toBe(2);
  });

  test("macOS handles FFmpeg metadata and removes temporary audio", async () => {
    const before = readWakeSeedStatus({
      ffmpegBinary: process.execPath,
      platform: "darwin",
      stateDir: dir,
    });
    expect(before).toEqual({ count: 0, state: "needed", target: 1 });

    // Decoded WAV longer than 20 s (e.g. concatenated Ogg streams) is rejected and not retained.
    const tooLong = await saveWakeSeed(new Uint8Array([0x4f, 0x67, 0x67]), {
      ffmpegBinary: process.execPath,
      platform: "darwin",
      stateDir: dir,
      transcodeFn: async (_in, out) => {
        writeFileSync(out, makeWavWithInfoChunk(24 * 32_000));
        return true;
      },
    });
    expect(tooLong).toEqual({ count: 0, state: "retry", target: 1 });

    // Exact 20.0 s decoded WAV with 78-byte FFmpeg LIST/INFO header is accepted cleanly.
    const saved = await saveWakeSeed(new Uint8Array([0x4f, 0x67, 0x67]), {
      ffmpegBinary: process.execPath,
      platform: "darwin",
      stateDir: dir,
      transcodeFn: async (_in, out) => {
        writeFileSync(out, makeWavWithInfoChunk(20 * 32_000));
        return true;
      },
    });
    expect(saved).toEqual({ count: 1, state: "ready", target: 1 });

    const posDir = join(dir, "wake-eval", "flywheel-clips", "train", "pos");
    const files = readdirSync(posDir);
    expect(files).toHaveLength(1);
    expect(files[0]?.startsWith("seed_")).toBe(true);
    expect(files.some((f) => f.startsWith(".tmp_"))).toBe(false);
    expect(existsSync(join(posDir, files[0]!))).toBe(true);
  });

  test("POST /owner-voice/wake-seeds requires explicit local-retain consent header", async () => {
    const { db } = testDb();
    const app = createApp(
      services(testConfig("http://localhost:1"), db, {
        audio: memoryAudioStore(),
      })
    );

    const noConsent = await app.request("/owner-voice/wake-seeds", {
      body: oggOpus(5),
      headers: {
        Authorization: `Bearer ${OWNER_TOKEN}`,
        "Content-Type": "audio/ogg",
      },
      method: "POST",
    });
    expect(noConsent.status).toBe(400);
    const noConsentBody = (await noConsent.json()) as {
      error: string;
      message: string;
    };
    expect(noConsentBody.error).toBe("invalid_request");
    expect(noConsentBody.message).toContain("X-Wake-Seed-Consent");

    // Too-short clip (1 s < 3 s) with consent returns retry cleanly.
    const tooShort = await app.request("/owner-voice/wake-seeds", {
      body: oggOpus(1),
      headers: {
        Authorization: `Bearer ${OWNER_TOKEN}`,
        "Content-Type": "audio/ogg",
        [WAKE_SEED_CONSENT_HEADER]: WAKE_SEED_CONSENT_VALUE,
      },
      method: "POST",
    });
    expect(tooShort.status).toBe(200);
    const retryBody = (await tooShort.json()) as { state: string };
    expect(retryBody.state).toBe("retry");
  });
});
