import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import {
  OWNER_TOKEN,
  oggOpus,
  testConfig,
  testDb,
} from "../../test-support/testing";
import { createApp } from "../app";
import { pendantOggOpus } from "../cut/audio";
import { services } from "../services";
import { memoryAudioStore } from "../store/audio/audio-store";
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
    const bytes = readFileSync(join(pos, names[0] ?? ""));
    expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
    expect(bytes.readUInt16LE(22)).toBe(1);
    expect(bytes.readUInt32LE(24)).toBe(16_000);
    expect(bytes.readUInt16LE(34)).toBe(16);
    expect(bytes.readUInt32LE(40)).toBe(96_000);
    expect(bytes.byteLength).toBe(96_044);
    expect((await saveWakeSeed(clip(1000, 20_000), opts)).count).toBe(2);
  });

  test("macOS uses the bundled decoder with zero FFmpeg and trims pre-skip + end padding on exact 20 s recordings", async () => {
    const macDir = join(dir, "fresh-mac");
    const opts = { platform: "darwin", stateDir: macDir } as const;
    expect(readWakeSeedStatus(opts)).toEqual({
      count: 0,
      state: "needed",
      target: 1,
    });

    // Build an iPhone-style 20.000 s Ogg Opus recording with preSkip=312 (48 kHz) and 1001 packets
    // (104 pre-skip samples + 320,000 audio samples + 216 end-padding samples @ 16 kHz).
    const preSkip = 312;
    const raw20sWithPad = pendantOggOpus(
      Array.from({ length: 1001 }, () => new Uint8Array([0xf8, 0xff, 0xfe])),
      20_000
    );
    // Patch OpusHead pre-skip to 312 and final page granule to 20*48000 + 312 = 960,312.
    const patched = new Uint8Array(raw20sWithPad);
    new DataView(patched.buffer, patched.byteOffset).setUint16(
      27 + 1 + 10,
      preSkip,
      true
    );
    // Locate the last "OggS" page header and set its granule to 960,312 (20.000 s + preSkip).
    let lastPage = -1;
    for (let i = patched.length - 4; i >= 0; i -= 1) {
      if (
        patched[i] === 0x4f &&
        patched[i + 1] === 0x67 &&
        patched[i + 2] === 0x67 &&
        patched[i + 3] === 0x53
      ) {
        lastPage = i;
        break;
      }
    }
    expect(lastPage).toBeGreaterThan(0);
    new DataView(patched.buffer, patched.byteOffset).setBigInt64(
      lastPage + 6,
      BigInt(20 * 48_000 + preSkip),
      true
    );

    // Chained 24 s Ogg Opus stream is rejected and not retained.
    const twelve = pendantOggOpus(
      Array.from({ length: 600 }, () => new Uint8Array([0xf8, 0xff, 0xfe])),
      12_000
    );
    expect(
      (await saveWakeSeed(Buffer.concat([twelve, twelve]), opts)).state
    ).toBe("retry");

    // Exact 20.000 s recording with nonzero pre-skip and end padding is accepted and trimmed to 640,000 PCM bytes.
    const saved = await saveWakeSeed(patched, opts);
    expect(saved).toEqual({ count: 1, state: "ready", target: 1 });

    const posDir = join(macDir, "wake-eval", "flywheel-clips", "train", "pos");
    const files = readdirSync(posDir);
    expect(files).toHaveLength(1);
    expect(files[0]?.startsWith("seed_")).toBe(true);
    expect(files.some((f) => f.startsWith(".tmp_"))).toBe(false);
    const savedPath = join(posDir, files[0] ?? "");
    expect(existsSync(savedPath)).toBe(true);
    const bytes = readFileSync(savedPath);
    expect(bytes.readUInt32LE(40)).toBe(20 * 32_000);
    expect(bytes.byteLength).toBe(20 * 32_000 + 44);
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
    const noConsentBody = z
      .object({ error: z.string(), message: z.string() })
      .parse(await noConsent.json());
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
    const retryBody = z
      .object({ state: z.string() })
      .parse(await tooShort.json());
    expect(retryBody.state).toBe("retry");
  });
});
