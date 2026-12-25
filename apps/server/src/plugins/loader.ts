import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { log } from "../core/log";
import { pathInside } from "../core/path-inside";
import { LIFE_STATE_DIR } from "../core/paths";
import { isObject } from "../core/settings-schema";
import { registerPaymentsBackend } from "../payments/backend";
import type { PaymentsBackend } from "../payments/contract";
import { PluginManifest } from "./contract";

export interface PluginLoadResult {
  loaded: string[];
  skipped: { dir: string; reason: string }[];
}

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const isPaymentsBackendShape = (value: unknown): value is PaymentsBackend =>
  isObject(value) &&
  typeof value.between === "function" &&
  typeof value.readSync === "function" &&
  isObject(value.integration);

/**
 * Loads owner-installed local plugins from `dir` (default: `$LIFE_STATE_DIR/plugins`).
 * Never throws: any invalid, escaped or failing plugin is logged and skipped.
 */
export async function loadPlugins(
  dir = join(LIFE_STATE_DIR, "plugins")
): Promise<PluginLoadResult> {
  const loaded: string[] = [];
  const skipped: { dir: string; reason: string }[] = [];
  if (!existsSync(dir)) {
    return { loaded, skipped };
  }

  let dirs: string[];
  try {
    dirs = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .toSorted();
  } catch (error) {
    const reason = reasonOf(error);
    log("plugins.skip", { dir, reason });
    return { loaded, skipped: [{ dir, reason }] };
  }

  for (const dirName of dirs) {
    try {
      const pluginDir = join(dir, dirName);
      const manifest = PluginManifest.parse(
        JSON.parse(readFileSync(join(pluginDir, "plugin.json"), "utf-8"))
      );
      if (manifest.id !== dirName) {
        throw new Error(
          `manifest id "${manifest.id}" does not match folder "${dirName}"`
        );
      }
      const realPluginDir = realpathSync(pluginDir);
      const realEntry = realpathSync(resolve(realPluginDir, manifest.entry));
      const rel = pathInside(realPluginDir, realEntry);
      if (rel === null || rel === "") {
        throw new Error(`entry "${manifest.entry}" escapes plugin folder`);
      }

      const mod: unknown = await import(pathToFileURL(realEntry).href);
      const raw = isObject(mod) ? (mod.default ?? mod.plugin) : undefined;
      if (!isObject(raw)) {
        throw new Error("plugin module must export an object");
      }
      if (raw.id !== manifest.id) {
        throw new Error(
          `exported id "${String(raw.id)}" does not match manifest id "${manifest.id}"`
        );
      }
      if (typeof raw.name !== "string" || raw.name.length === 0) {
        throw new TypeError("plugin name must be a non-empty string");
      }
      if (raw.payments !== undefined) {
        if (!isPaymentsBackendShape(raw.payments)) {
          throw new Error(
            "plugin payments must provide between, readSync and integration"
          );
        }
        registerPaymentsBackend(manifest.id, raw.payments);
      }
      loaded.push(manifest.id);
    } catch (error) {
      const reason = reasonOf(error);
      log("plugins.skip", { dir: dirName, reason });
      skipped.push({ dir: dirName, reason });
    }
  }

  return { loaded, skipped };
}
