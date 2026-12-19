import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildServer } from "./build-server";

test("the host binary compiles for Windows, its VAD worker and runtime inside", async () => {
  const dir = await mkdtemp(join(tmpdir(), "voice-host-windows-"));
  try {
    const binary = await buildServer(dir, "bun-windows-x64");
    const bytes = await Bun.file(binary).bytes();
    // A PE executable, with the worker and the runtime's files embedded by name.
    expect(String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0)).toBe("MZ");
    const text = new TextDecoder("latin1").decode(bytes);
    for (const name of [
      "vad-worker",
      "voice-map-worker",
      "archive-copy-worker",
      "ort-wasm-simd-threaded.wasm",
      "silero-vad-v6.0-16k",
    ]) {
      expect(text.includes(name)).toBe(true);
    }
    expect(await Bun.file(join(dir, "NOTICE")).exists()).toBe(true);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}, 120_000);
