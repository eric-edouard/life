import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import { createRoute, z } from "@hono/zod-openapi";
import { sha256Hex } from "@life/server/src/core/hash";

import type { Config } from "../services";
import { router } from "./common";

const DEFAULT_THRESHOLD = 0.94;
const DEFAULT_MODEL_NAME = "lk_priv_all51.onnx";

const stateDirOf = (): string =>
  process.env.LIFE_STATE_DIR ??
  join(homedir(), "Library", "Application Support", "Life", "state");

const defaultWakeModelPath = (): string | null => {
  if (process.platform !== "darwin") {
    return null;
  }
  return join(stateDirOf(), "wake-eval", "models", DEFAULT_MODEL_NAME);
};

const settingsThreshold = (): number | null => {
  const settingsPath = join(stateDirOf(), "settings.json");
  if (!existsSync(settingsPath)) {
    return null;
  }
  try {
    const raw = z
      .object({ voice: z.object({ heyLifeThreshold: z.unknown() }).optional() })
      .parse(JSON.parse(readFileSync(settingsPath, "utf-8")));
    const v = raw.voice?.heyLifeThreshold;
    if (typeof v === "number" && Number.isFinite(v) && v >= 0.5 && v <= 0.99) {
      return v;
    }
  } catch {
    // Unreadable settings falls back to manifest/default threshold.
  }
  return null;
};

const manifestThreshold = (modelPath: string): number | null => {
  const manifestPath = join(dirname(modelPath), "manifest.json");
  if (!existsSync(manifestPath)) {
    return null;
  }
  try {
    const raw = z
      .object({
        models: z
          .array(
            z.object({
              file: z.string().optional(),
              threshold_0_5_val: z.number().optional(),
            })
          )
          .optional(),
      })
      .parse(JSON.parse(readFileSync(manifestPath, "utf-8")));
    const file = basename(modelPath);
    const entry = raw.models?.find((m) => m.file === file);
    if (
      typeof entry?.threshold_0_5_val === "number" &&
      entry.threshold_0_5_val > 0 &&
      entry.threshold_0_5_val < 1
    ) {
      return entry.threshold_0_5_val;
    }
  } catch {
    // Unreadable manifest falls back to the default threshold.
  }
  return null;
};

const stripQuotes = (value: string | undefined): string =>
  (value ?? "").trim().replace(/^W\//, "").replaceAll(/^"|"$/g, "");

export function effectiveWakeThreshold(
  config: Pick<Config, "WAKE_MODEL_PATH" | "WAKE_MODEL_THRESHOLD">
): number {
  const modelPath = config.WAKE_MODEL_PATH ?? defaultWakeModelPath();
  const manifest =
    modelPath !== null && existsSync(modelPath)
      ? manifestThreshold(modelPath)
      : null;
  return (
    config.WAKE_MODEL_THRESHOLD ??
    settingsThreshold() ??
    Math.min(manifest ?? DEFAULT_THRESHOLD, DEFAULT_THRESHOLD)
  );
}

export function wakeModelRoutes(
  config: Pick<Config, "WAKE_MODEL_PATH" | "WAKE_MODEL_THRESHOLD">
) {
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
