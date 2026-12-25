import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { pathInside } from "../core/path-inside";
import { PluginId } from "../core/plugin-id";
import { SECRET_DIRS, writePrivate } from "../core/secret";
import { isObject } from "../core/settings-schema";

export const PLUGIN_SECRET_KEY_RE = /^[A-Z][A-Z0-9_]{0,63}$/;

function assertSecretKey(key: string): string {
  if (!PLUGIN_SECRET_KEY_RE.test(key)) {
    throw new Error(
      `invalid plugin secret key "${key}" (expected /^[A-Z][A-Z0-9_]{0,63}$/)`
    );
  }
  return key;
}

/** Confined path to a plugin's private secrets file (`$LIFE_STATE_DIR/plugin-secrets/<id>.json`). */
export function pluginSecretsPath(
  id: string,
  secretsDir = SECRET_DIRS.pluginSecrets
): string {
  const pluginId = PluginId.parse(id);
  const target = join(secretsDir, `${pluginId}.json`);
  const rel = pathInside(secretsDir, target);
  if (rel === null || rel === "") {
    throw new Error(
      `secrets path for plugin "${pluginId}" escapes plugin-secrets folder`
    );
  }
  return target;
}

/** Reads all persisted secrets for a plugin; returns `{}` when absent or unreadable. Never logs values. */
export function readPluginSecrets(
  id: string,
  secretsDir = SECRET_DIRS.pluginSecrets
): Record<string, string> {
  const path = pluginSecretsPath(id, secretsDir);
  if (!existsSync(path)) {
    return {};
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isObject(raw)) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (PLUGIN_SECRET_KEY_RE.test(k) && typeof v === "string") {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Stores or updates one secret key for a plugin atomically with mode 0700/0600 (`writePrivate`). */
export function setPluginSecret(
  id: string,
  key: string,
  value: string,
  secretsDir = SECRET_DIRS.pluginSecrets
): void {
  const validKey = assertSecretKey(key);
  const path = pluginSecretsPath(id, secretsDir);
  const current = readPluginSecrets(id, secretsDir);
  const next = Object.fromEntries(
    Object.entries({ ...current, [validKey]: value }).toSorted(([a], [b]) =>
      a.localeCompare(b)
    )
  );
  writePrivate(path, `${JSON.stringify(next, null, 2)}\n`);
}

/** Removes one secret key for a plugin; deletes the file when no keys remain. Returns whether the key existed. */
export function unsetPluginSecret(
  id: string,
  key: string,
  secretsDir = SECRET_DIRS.pluginSecrets
): boolean {
  const validKey = assertSecretKey(key);
  const path = pluginSecretsPath(id, secretsDir);
  const current = readPluginSecrets(id, secretsDir);
  if (!Object.hasOwn(current, validKey)) {
    return false;
  }
  const remaining = Object.fromEntries(
    Object.entries(current)
      .filter(([k]) => k !== validKey)
      .toSorted(([a], [b]) => a.localeCompare(b))
  );
  if (Object.keys(remaining).length === 0) {
    rmSync(path, { force: true });
  } else {
    writePrivate(path, `${JSON.stringify(remaining, null, 2)}\n`);
  }
  return true;
}

/** Lists stored secret key names for a plugin (sorted; never returns values). */
export function listPluginSecretNames(
  id: string,
  secretsDir = SECRET_DIRS.pluginSecrets
): string[] {
  return Object.keys(readPluginSecrets(id, secretsDir)).toSorted((a, b) =>
    a.localeCompare(b)
  );
}

/** Deletes a plugin's entire secrets file if present (called when a plugin is removed). */
export function removePluginSecrets(
  id: string,
  secretsDir = SECRET_DIRS.pluginSecrets
): void {
  const path = pluginSecretsPath(id, secretsDir);
  rmSync(path, { force: true });
}
