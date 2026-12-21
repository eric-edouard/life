import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";

import { createRoute, z } from "@hono/zod-openapi";
import { sha256Hex } from "@life/server/src/core/hash";

import { defaultWakeModelPath, effectiveWakeThreshold } from "../wake/index";
import type { WakeModelConfig } from "../wake/index";
import { router } from "./common";

const stripQuotes = (value: string | undefined): string =>
  (value ?? "").trim().replace(/^W\//, "").replaceAll(/^"|"$/g, "");

export function wakeModelRoutes(config: WakeModelConfig) {
  return router().openapi(
    createRoute({
      description:
        "Downloads the owner's local wake-word model (ONNX) from private state on the Mac. " +
        "Device token only. Supports If-None-Match with the model's SHA-256 ETag.",
      method: "get",
      path: "/wake-model",
      responses: {
        200: {
          content: {
            "application/octet-stream": {
              schema: z.string().openapi({ format: "binary" }),
            },
          },
          description:
            "The wake-word model bytes, with ETag and X-Wake-* headers",
        },
        304: { description: "The phone already holds this exact model" },
        404: { description: "No wake-word model is installed on this host" },
      },
    }),
    (c) => {
      const modelPath = config.WAKE_MODEL_PATH ?? defaultWakeModelPath();
      if (modelPath === null || !existsSync(modelPath)) {
        return c.body(null, 404);
      }
      const bytes = readFileSync(modelPath);
      const sha = sha256Hex(bytes);
      const threshold = effectiveWakeThreshold(config);
      // Include threshold in the ETag so lowering the threshold updates cached phones without a new .onnx file.
      const etagValue = `${sha}:${threshold}`;
      const etag = `"${etagValue}"`;
      if (stripQuotes(c.req.header("if-none-match")) === etagValue) {
        return c.body(null, 304, { ETag: etag });
      }
      return c.body(new Uint8Array(bytes), 200, {
        "Cache-Control": "private, no-cache",
        "Content-Type": "application/octet-stream",
        ETag: etag,
        "X-Wake-Model-Name": basename(modelPath),
        "X-Wake-Threshold": String(threshold),
      });
    }
  );
}
