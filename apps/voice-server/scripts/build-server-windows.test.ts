import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildServer } from "./build-server";

test("the cross-platform voice-server bundle ships JS workers, migrations, ONNX/WASM assets, bunfig, and NOTICE with no duplicate Bun binary", async () => {
  const dir = await mkdtemp(join(tmpdir(), "voice-host-bundle-"));
  try {
    // Unrelated files in the target directory must never be wiped by buildServer.
    const unrelated = join(dir, "keep-unrelated.txt");
    await writeFile(unrelated, "preserve me\n");
    const entry = await buildServer(dir);
    expect(entry).toBe(join(dir, "index.js"));
    expect(existsSync(unrelated)).toBe(true);
    for (const rel of [
      "index.js",
      "thin-phone/vad-worker.js",
      "naming/voice-map-worker.js",
      "backup/archive-copy-worker.js",
      "migrations/meta/_journal.json",
      "assets/silero-vad-v6.0-16k.onnx",
      "assets/ort-wasm-simd-threaded.wasm",
      "assets/ort-wasm-simd-threaded.mjs",
      "bunfig.toml",
      "NOTICE",
    ]) {
      expect(existsSync(join(dir, rel))).toBe(true);
    }
    expect(await Bun.file(join(dir, "bunfig.toml")).text()).toBe(
      "preload = []\n"
    );
    // Wave 3 (M8): no second ~160 MiB compiled Bun executable emitted.
    expect(existsSync(join(dir, "voice-server"))).toBe(false);
    expect(existsSync(join(dir, "voice-server.exe"))).toBe(false);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}, 120_000);
