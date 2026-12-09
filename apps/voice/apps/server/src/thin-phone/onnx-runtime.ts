// onnxruntime-web's WASM and its Emscripten glue, as files the compiled server embeds (like Silero's model). The glue
// is imported from its own file URL, never a blob: Bun gives a blob module `import.meta.url = "file:///blob:…"`,
// which the glue's `fileURLToPath` refuses on Windows, and Silero never loads there.
import { pathToFileURL } from "node:url";
import glue from "onnxruntime-web/ort-wasm-simd-threaded.mjs" with {
  type: "file",
};
import wasm from "onnxruntime-web/ort-wasm-simd-threaded.wasm" with {
  type: "file",
};

export const onnxRuntime = { glueUrl: pathToFileURL(glue).href, wasm };
