import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

import { z } from "@hono/zod-openapi";
import { sha256Hex } from "@life/server/src/core/hash";

/** The wake model's settings from the server's config (`Config` in services.ts, which this zone never imports). */
export interface WakeModelConfig {
  WAKE_MODEL_PATH?: string | undefined;
  WAKE_MODEL_THRESHOLD?: number | undefined;
}

const DEFAULT_THRESHOLD = 0.94;
const DEFAULT_MODEL_NAME = "lk_priv_all51.onnx";
const SHIPPED_FALLBACK_MODEL_NAME = "lk_ship_std.onnx";

interface CachedModelSha {
  mtimeMs: number;
  path: string;
  sha: string;
  size: number;
}
let cachedModelSha: CachedModelSha | null = null;

export function wakeStateDirOf(platform = process.platform): string | null {
  const dir =
    process.env.LIFE_STATE_DIR ??
    (platform === "darwin"
      ? join(homedir(), "Library", "Application Support", "Life", "state")
      : null);
  return dir !== null && isAbsolute(dir) ? dir : null;
}

export const defaultWakeModelPath = (): string | null => {
  const root = wakeStateDirOf();
  if (
    root === null ||
    (process.platform !== "darwin" && process.platform !== "win32")
  ) {
    return null;
  }
  const modelsDir = join(root, "wake-eval", "models");
  const priv = join(modelsDir, DEFAULT_MODEL_NAME);
  if (existsSync(priv)) {
    return priv;
  }
  // Fresh-install baseline: synthetic-only Apache-2.0 model works on Day 1 until personalized.
  const shippedInState = join(modelsDir, SHIPPED_FALLBACK_MODEL_NAME);
  if (existsSync(shippedInState)) {
    return shippedInState;
  }
  const bundledInApp = resolve(
    dirname(process.execPath),
    process.platform === "win32" ? "resources" : "../Resources",
    SHIPPED_FALLBACK_MODEL_NAME
  );
  if (existsSync(bundledInApp)) {
    return bundledInApp;
  }
  const bundledInRepo = resolve(
    import.meta.dirname,
    "../../assets",
    SHIPPED_FALLBACK_MODEL_NAME
  );
  return existsSync(bundledInRepo) ? bundledInRepo : priv;
};

export function activeWakeModelPath(config: WakeModelConfig): string | null {
  const modelPath = config.WAKE_MODEL_PATH ?? defaultWakeModelPath();
  return modelPath !== null && modelPath !== "" && existsSync(modelPath)
    ? modelPath
    : null;
}

/**
 * Returns the SHA-256 hex of the active on-device wake model, stat-cached by path/mtime/size
 * so `/changes` can advertise model updates without re-hashing the ONNX file on every sync.
 */
export function activeWakeModelSha(config: WakeModelConfig): string | null {
  const modelPath = activeWakeModelPath(config);
  if (modelPath === null) {
    return null;
  }
  try {
    const st = statSync(modelPath);
    if (
      cachedModelSha &&
      cachedModelSha.path === modelPath &&
      cachedModelSha.mtimeMs === st.mtimeMs &&
      cachedModelSha.size === st.size
    ) {
      return cachedModelSha.sha;
    }
    const sha = sha256Hex(readFileSync(modelPath));
    cachedModelSha = {
      mtimeMs: st.mtimeMs,
      path: modelPath,
      sha,
      size: st.size,
    };
    return sha;
  } catch {
    return null;
  }
}

export interface WakeModelBaseline {
  deployedAt: string | null;
  faPerHour: number;
  recall: number;
}

const DEFAULT_BASELINE: WakeModelBaseline = {
  deployedAt: null,
  faPerHour: 0.35,
  recall: 0.92,
};

export function readWakeManifestBaseline(
  config: WakeModelConfig
): WakeModelBaseline {
  const modelPath = activeWakeModelPath(config);
  if (modelPath === null) {
    return DEFAULT_BASELINE;
  }
  const manifestPath = join(dirname(modelPath), "manifest.json");
  if (!existsSync(manifestPath)) {
    return DEFAULT_BASELINE;
  }
  try {
    const raw = z
      .object({
        created: z.string().optional(),
        models: z
          .array(
            z.object({
              deployed_at: z.string().optional(),
              file: z.string().optional(),
              test_fa_per_h: z.number().optional(),
              test_owner_recall: z.number().optional(),
              unseen_test_fa_per_h: z.number().optional(),
            })
          )
          .optional(),
      })
      .parse(JSON.parse(readFileSync(manifestPath, "utf-8")));
    const file = basename(modelPath);
    const entry = raw.models?.find((m) => m.file === file);
    if (!entry) {
      return DEFAULT_BASELINE;
    }
    const fa =
      typeof entry.unseen_test_fa_per_h === "number"
        ? entry.unseen_test_fa_per_h
        : typeof entry.test_fa_per_h === "number"
          ? entry.test_fa_per_h
          : DEFAULT_BASELINE.faPerHour;
    const recall =
      typeof entry.test_owner_recall === "number"
        ? entry.test_owner_recall
        : DEFAULT_BASELINE.recall;
    const deployedAt = entry.deployed_at ?? raw.created ?? null;
    return { deployedAt, faPerHour: fa, recall };
  } catch {
    return DEFAULT_BASELINE;
  }
}

const settingsThreshold = (): number | null => {
  const root = wakeStateDirOf();
  if (root === null) {
    return null;
  }
  const settingsPath = join(root, "settings.json");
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

export function effectiveWakeThreshold(config: WakeModelConfig): number {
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
