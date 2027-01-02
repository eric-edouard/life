import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import { z } from "zod";

import { OWNER_TOKEN, testConfig, testDb } from "../../test-support/testing";
import { createApp } from "../app";
import { services } from "../services";
import { memoryAudioStore } from "../store/audio/audio-store";

const env = testDb();
const dir = mkdtempSync(join(tmpdir(), "life-wake-model-test-"));
const modelPath = join(dir, "test_wake.onnx");
const missingPath = join(dir, "missing.onnx");
const payload = new Uint8Array([0x08, 0x09, 0x4f, 0x4e, 0x4e, 0x58]);
const expectedSha = sha256Hex(payload);

const makeApp = (wakePath?: string) => {
  const config = {
    ...testConfig("http://localhost:1"),
    READ_TOKEN_HASH: sha256Hex("reader-test"),
    WAKE_MODEL_PATH: wakePath,
  };
  return createApp(
    services(config, env.db, {
      audio: memoryAudioStore(),
      intelligence: null,
      search: null,
    })
  );
};

beforeAll(() => {
  env.reset();
  writeFileSync(modelPath, payload);
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({
      models: [{ file: "test_wake.onnx", threshold_0_5_val: 0.97 }],
    })
  );
});

afterAll(() => {
  env.drop();
  rmSync(dir, { force: true, recursive: true });
});

test("GET /wake-model returns 404 when no model is installed", async () => {
  const app = makeApp(missingPath);
  const res = await app.request("/wake-model", {
    headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
  });
  expect(res.status).toBe(404);
});

test("GET /wake-model serves bytes with ETag, threshold, and 304 on match", async () => {
  const previousStateDir = process.env.LIFE_STATE_DIR;
  process.env.LIFE_STATE_DIR = dir;
  try {
    const app = makeApp(modelPath);
    const res = await app.request("/wake-model", {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBe(`"${expectedSha}:0.94"`);
    expect(res.headers.get("x-wake-model-name")).toBe("test_wake.onnx");
    expect(res.headers.get("x-wake-threshold")).toBe("0.94");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(payload);

    const cached = await app.request("/wake-model", {
      headers: {
        Authorization: `Bearer ${OWNER_TOKEN}`,
        "If-None-Match": `"${expectedSha}:0.94"`,
      },
    });
    expect(cached.status).toBe(304);

    // An older bare-SHA ETag misses so phones pick up a changed threshold automatically.
    const staleThreshold = await app.request("/wake-model", {
      headers: {
        Authorization: `Bearer ${OWNER_TOKEN}`,
        "If-None-Match": `"${expectedSha}"`,
      },
    });
    expect(staleThreshold.status).toBe(200);

    // User preference voice.heyLifeThreshold overrides the default and invalidates the ETag.
    writeFileSync(
      join(dir, "settings.json"),
      JSON.stringify({ voice: { heyLifeThreshold: 0.96 } })
    );
    const custom = await app.request("/wake-model", {
      headers: {
        Authorization: `Bearer ${OWNER_TOKEN}`,
        "If-None-Match": `"${expectedSha}:0.94"`,
      },
    });
    expect(custom.status).toBe(200);
    expect(custom.headers.get("x-wake-threshold")).toBe("0.96");
    expect(custom.headers.get("etag")).toBe(`"${expectedSha}:0.96"`);

    // GET /changes carries the effective threshold and active model SHA on every sync.
    const changesCustom = await app.request("/changes", {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    });
    expect(changesCustom.status).toBe(200);
    const customFeed = z
      .object({
        switches: z.object({
          heyLife: z.literal(false),
          heyLifeTranscriber: z.literal("local"),
          heyLifeModelSha: z.string().nullable().optional(),
          heyLifeThreshold: z.number().optional(),
        }),
      })
      .parse(await changesCustom.json());
    expect(customFeed.switches.heyLifeThreshold).toBe(0.96);
    expect(customFeed.switches.heyLifeModelSha).toBe(expectedSha);

    // Resetting voice.heyLifeThreshold returns switches.heyLifeThreshold to the default 0.94.
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ voice: {} }));
    const changesReset = await app.request("/changes", {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    });
    expect(changesReset.status).toBe(200);
    const resetFeed = z
      .object({
        switches: z.object({ heyLifeThreshold: z.number().optional() }),
      })
      .parse(await changesReset.json());
    expect(resetFeed.switches.heyLifeThreshold).toBe(0.94);
  } finally {
    rmSync(join(dir, "settings.json"), { force: true });
    if (previousStateDir === undefined) {
      delete process.env.LIFE_STATE_DIR;
    } else {
      process.env.LIFE_STATE_DIR = previousStateDir;
    }
  }
});

test("GET /wake-model falls back to shipped synthetic lk_ship_std.onnx when no private model exists", async () => {
  if (process.platform !== "darwin" && process.platform !== "win32") {
    return;
  }
  const previousStateDir = process.env.LIFE_STATE_DIR;
  const freshDir = mkdtempSync(join(tmpdir(), "wake-model-ship-"));
  const modelsDir = join(freshDir, "wake-eval", "models");
  mkdirSync(modelsDir, { recursive: true });
  const shipBytes = new Uint8Array([0x53, 0x48, 0x49, 0x50]);
  writeFileSync(join(modelsDir, "lk_ship_std.onnx"), shipBytes);
  process.env.LIFE_STATE_DIR = freshDir;
  try {
    const app = makeApp(undefined);
    const res = await app.request("/wake-model", {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-wake-model-name")).toBe("lk_ship_std.onnx");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(shipBytes);
  } finally {
    rmSync(freshDir, { force: true, recursive: true });
    if (previousStateDir === undefined) {
      delete process.env.LIFE_STATE_DIR;
    } else {
      process.env.LIFE_STATE_DIR = previousStateDir;
    }
  }
});

test("GET /wake-model serves bundled synthetic lk_ship_std.onnx on a completely empty fresh state dir", async () => {
  if (process.platform !== "darwin" && process.platform !== "win32") {
    return;
  }
  const previousStateDir = process.env.LIFE_STATE_DIR;
  const emptyDir = mkdtempSync(join(tmpdir(), "wake-model-empty-"));
  process.env.LIFE_STATE_DIR = emptyDir;
  try {
    const app = makeApp(undefined);
    const res = await app.request("/wake-model", {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-wake-model-name")).toBe("lk_ship_std.onnx");
    expect(res.headers.get("etag")).toContain(
      "77c4958bdd467d251511afc3188db68e8befd7fdff1190f69ac530db01f9fe61"
    );
  } finally {
    rmSync(emptyDir, { force: true, recursive: true });
    if (previousStateDir === undefined) {
      delete process.env.LIFE_STATE_DIR;
    } else {
      process.env.LIFE_STATE_DIR = previousStateDir;
    }
  }
});

test("GET /wake-model refuses reader tokens", async () => {
  const app = makeApp(modelPath);
  const res = await app.request("/wake-model", {
    headers: { Authorization: "Bearer reader-test" },
  });
  expect(res.status).toBe(403);
});
