import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../app";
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

describe("wake onboarding seeds", () => {
  test("reports unavailable on Windows and needed->ready on macOS with temp cleanup", async () => {
    expect(
      readWakeSeedStatus({
        ffmpegBinary: "/bin/sh",
        platform: "win32",
        stateDir: dir,
      }).state
    ).toBe("unavailable");

    const before = readWakeSeedStatus({
      ffmpegBinary: "/bin/sh",
      platform: "darwin",
      stateDir: dir,
    });
    expect(before).toEqual({ count: 0, state: "needed", target: 1 });

    // Decoded WAV longer than 20 s (e.g. concatenated Ogg streams) is rejected and not retained.
    const tooLong = await saveWakeSeed(new Uint8Array([0x4f, 0x67, 0x67]), {
      ffmpegBinary: "/bin/sh",
      platform: "darwin",
      stateDir: dir,
      transcodeFn: async (_in, out) => {
        writeFileSync(out, new Uint8Array(44 + 24 * 32_000));
        return true;
      },
    });
    expect(tooLong).toEqual({ count: 0, state: "retry", target: 1 });

    // Valid 5 s decoded WAV (44 + 5 * 32_000 bytes) is retained cleanly.
    const saved = await saveWakeSeed(new Uint8Array([0x4f, 0x67, 0x67]), {
      ffmpegBinary: "/bin/sh",
      platform: "darwin",
      stateDir: dir,
      transcodeFn: async (_in, out) => {
        writeFileSync(out, new Uint8Array(44 + 5 * 32_000));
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
      services(testConfig("http://localhost:1"), db, memoryAudioStore())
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
