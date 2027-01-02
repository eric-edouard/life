// Self-contained Bun bundle for the voice server (Mac `Contents/Resources/voice-server/` and Windows
// `resources/voice-server/`): executed as its own separate OS process by the shared compiled `life`
// helper under `BUN_BE_BUN=1` with `--config=<bundle>/bunfig.toml --no-env-file --no-install` so neither
// platform ships a second ~160 MiB Bun runtime. Contains `index.js`, every worker bundle,
// `migrations/`, `assets/` (Silero VAD ONNX + onnxruntime-web WASM/glue), `bunfig.toml`, and `NOTICE`.
//   bun run --cwd apps/server build:server [out]
import { copyFile, cp, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { execOk } from "@life/server/src/core/proc";

import { REPORTING_FLAGS } from "../../../scripts/packaging/reporting-flags";
import { parseScriptArgs } from "../../../scripts/shared/script-cli";

const root = resolve(import.meta.dir, "..");
const MIGRATIONS_SRC = resolve(root, "../../packages/voice-db/src/migrations");
const SILERO_MODEL_SRC = join(root, "models", "silero-vad-v6.0-16k.onnx");

/**
 * Builds the cross-platform `voice-server` JS/WASM/ONNX/SQL bundle into `out` and returns `<out>/index.js`.
 * No compiled Bun executable is emitted; both macOS and Windows run `<out>/index.js` via `Helpers/life` / `life.exe`
 * with `BUN_BE_BUN=1` and `--config=<out>/bunfig.toml --no-env-file --no-install`.
 */
export async function buildServer(out: string): Promise<string> {
  const dest = resolve(out);
  await mkdir(dest, { recursive: true });
  // Clean only artifacts owned by this bundle so passing an existing directory can never delete unrelated files.
  await Promise.all(
    [
      "assets",
      "backup",
      "bunfig.toml",
      "index.js",
      "migrations",
      "naming",
      "NOTICE",
      "thin-phone",
    ].map((entry) => rm(join(dest, entry), { force: true, recursive: true }))
  );

  await execOk(
    [
      "bun",
      "build",
      "--target=bun",
      "--minify",
      "--root",
      "./src",
      "--outdir",
      dest,
      ...REPORTING_FLAGS,
      "./src/index.ts",
      "./src/thin-phone/vad-worker.ts",
      "./src/naming/voice-map-worker.ts",
      "./src/backup/archive-copy-worker.ts",
      "./src/backup/archive-health-worker.ts",
    ],
    { cwd: root, timeout: 300_000 }
  );

  const assetsDir = join(dest, "assets");
  const ortDir = dirname(Bun.resolveSync("onnxruntime-web", root));
  await mkdir(assetsDir, { recursive: true });
  await Promise.all([
    cp(MIGRATIONS_SRC, join(dest, "migrations"), { recursive: true }),
    copyFile(SILERO_MODEL_SRC, join(assetsDir, "silero-vad-v6.0-16k.onnx")),
    copyFile(
      join(ortDir, "ort-wasm-simd-threaded.wasm"),
      join(assetsDir, "ort-wasm-simd-threaded.wasm")
    ),
    copyFile(
      join(ortDir, "ort-wasm-simd-threaded.mjs"),
      join(assetsDir, "ort-wasm-simd-threaded.mjs")
    ),
    // Explicit isolated bunfig passed via `--config=` so hostile `bunfig.toml` in cwd can never preload code.
    writeFile(join(dest, "bunfig.toml"), "preload = []\n"),
    copyFile(join(root, "NOTICE"), join(dest, "NOTICE")),
  ]);

  return join(dest, "index.js");
}

if (import.meta.main) {
  const {
    positionals: [targetOut],
  } = parseScriptArgs({ allowPositionals: true });
  const out = resolve(targetOut ?? join(root, "../../.build/host"));
  process.stdout.write(`built ${await buildServer(out)}\n`);
}
