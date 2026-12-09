import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { onnxRuntime } from "./onnx-runtime";

test("the VAD's runtime glue loads from a file that exists, never a blob URL", () => {
  expect(new URL(onnxRuntime.glueUrl).protocol).toBe("file:");
  expect(existsSync(fileURLToPath(onnxRuntime.glueUrl))).toBe(true);
  expect(existsSync(onnxRuntime.wasm)).toBe(true);
});
