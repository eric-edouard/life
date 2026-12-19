// The server as one file for the Mac host (packaging 4.6b): no Bun, no node_modules, no checkout. Its
// migrations, the VAD worker (a second entrypoint) and onnxruntime-web's WASM runtime are inside it;
// NOTICE, the licenses of what it bundles, goes beside it. `out` defaults to `.build/host`; `target`
// cross-compiles (`bun-windows-x64`).
//   bun run --cwd apps/server build:server [out]
import { copyFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";

import { execOk } from "@life/server/src/core/proc";

import { REPORTING_FLAGS } from "../../../scripts/packaging/reporting-flags";
import { parseScriptArgs } from "../../../scripts/shared/script-cli";

const root = resolve(import.meta.dir, "..");

export async function buildServer(out: string, target?: string) {
  // The runtime's files, from wherever the package is installed (the worker finds them by name).
  const ort = dirname(Bun.resolveSync("onnxruntime-web", root));
  const runtime = ["ort-wasm-simd-threaded.wasm", "ort-wasm-simd-threaded.mjs"]
    .map((name) => relative(root, join(ort, name)))
    .flatMap((path) => ["--asset", path]);
  const windows = target
    ? target.includes("windows")
    : process.platform === "win32";
  const binary = join(out, windows ? "voice-server.exe" : "voice-server");
  await execOk(
    [
      "bun",
      "build",
      "--compile",
      ...REPORTING_FLAGS,
      ...(target ? [`--target=${target}`] : []),
      "./src/index.ts",
      "./src/thin-phone/vad-worker.ts",
      "./src/naming/voice-map-worker.ts",
      "./src/backup/archive-copy-worker.ts",
      "--asset",
      "../../packages/voice-db/src/migrations",
      ...runtime,
      "--outfile",
      binary,
    ],
    { cwd: root, timeout: 300_000 }
  );
  await copyFile(join(root, "NOTICE"), join(out, "NOTICE"));
  return binary;
}

if (import.meta.main) {
  const {
    positionals: [targetOut],
  } = parseScriptArgs({ allowPositionals: true });
  const out = resolve(targetOut ?? join(root, "../../.build/host"));
  console.log(`built ${await buildServer(out)}`);
}
