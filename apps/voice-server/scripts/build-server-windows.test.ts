import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { z } from "zod";

import { buildServer } from "./build-server";

// One empty final piece through the bundled worker, in its own Bun process (the runtime's glue takes over globals).
const LABEL_ONCE = `
await import(process.env.VAD_WORKER_URL);
const reply = await new Promise((resolve) => {
  globalThis.postMessage = resolve;
  globalThis.onmessage({
    data: { continues: false, end: 1000, final: true, id: 1, packets: [], start: 0, stream: "bundle" },
  });
});
console.log(
  JSON.stringify({ count: reply.labels?.probabilities?.length ?? 0, error: reply.error ?? null })
);
process.exit(0);
`;

test("the cross-platform voice-server bundle ships JS workers, migrations, ONNX/WASM assets, bunfig, and NOTICE with no duplicate Bun binary, and its VAD worker labels", async () => {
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
      "backup/archive-health-worker.js",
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

    // The bundled worker labels: Silero loads from the bundle's own assets. On Windows the runtime's glue never
    // loaded from a blob URL, and no page was labeled there.
    const proc = Bun.spawn([process.execPath, "-e", LABEL_ONCE], {
      cwd: dir,
      env: {
        ...process.env,
        VAD_WORKER_URL: pathToFileURL(join(dir, "thin-phone/vad-worker.js"))
          .href,
      },
      stderr: "pipe",
      stdout: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exitCode, stderr).toBe(0);
    const labeled = z
      .object({ count: z.number(), error: z.string().nullable() })
      .parse(JSON.parse(stdout.trim()));
    expect(labeled.error).toBeNull();
    expect(labeled.count).toBeGreaterThan(0);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}, 120_000);
