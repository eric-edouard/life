import { join } from "node:path";

import { readJsonIfThere, writeJson } from "../core/files";
import { pathInside } from "../core/path-inside";
import { LIFE_STATE_DIR } from "../core/paths";
import { PluginId } from "../core/plugin-id";
import { isObject } from "../core/settings-schema";
import type { PluginSettingField } from "./contract";
import { listInstalledPlugins } from "./plugin-state";

const defaultDataRoot = (): string => join(LIFE_STATE_DIR, "plugin-data");

/** Path to a plugin's persisted declarative settings file (`$LIFE_STATE_DIR/plugin-data/<id>/settings.json`). */
export function pluginSettingsPath(
  id: string,
  dataRoot = defaultDataRoot()
): string {
  const pluginId = PluginId.parse(id);
  const target = join(dataRoot, pluginId, "settings.json");
  const rel = pathInside(dataRoot, target);
  if (rel === null || rel === "") {
    throw new Error(`settings path for plugin "${pluginId}" escapes data root`);
  }
  return target;
}

function isValidFieldValue(
  field: PluginSettingField,
  value: unknown
): value is boolean | number | string {
  if (field.type === "boolean") {
    return typeof value === "boolean";
  }
  if (field.type === "number") {
    return typeof value === "number" && Number.isFinite(value);
  }
  if (field.type === "string") {
    return typeof value === "string";
  }
  return typeof value === "string" && (field.choices?.includes(value) ?? false);
}

function readStoredObject(path: string): Record<string, unknown> {
  try {
    const raw = readJsonIfThere<unknown>(path);
    return isObject(raw) ? { ...raw } : {};
  } catch {
    return {};
  }
}

/**
 * Reads a plugin's optional per-chat opt-in allowlist (`_chats` in settings.json).
 * Returns `null` when unrestricted (absent or empty), or a deduplicated non-empty list of chat refs.
 */
export function readPluginAllowedChats(
  id: string,
  dataRoot = defaultDataRoot()
): string[] | null {
  const stored = readStoredObject(pluginSettingsPath(id, dataRoot));
  const raw = stored._chats;
  let items: string[];
  if (typeof raw === "string") {
    items = raw
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  } else if (Array.isArray(raw)) {
    items = raw
      .filter((item): item is string => typeof item === "string")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  } else {
    return null;
  }
  const unique = [...new Set(items)];
  return unique.length > 0 ? unique : null;
}

/** Reads and validates persisted plugin settings, merged with manifest defaults. */
export function readPluginSettings(
  id: string,
  fields: readonly PluginSettingField[],
  dataRoot = defaultDataRoot()
): Record<string, boolean | number | string> {
  const stored = readStoredObject(pluginSettingsPath(id, dataRoot));
  const resolved: Record<string, boolean | number | string> = {};
  for (const field of fields) {
    const rawVal = stored[field.key];
    if (Object.hasOwn(stored, field.key) && isValidFieldValue(field, rawVal)) {
      resolved[field.key] = rawVal;
    } else if (field.default !== undefined) {
      resolved[field.key] = field.default;
    }
  }
  return resolved;
}

/** Validates and atomically writes one plugin setting (`null` resets to default). */
export function writePluginSetting(
  id: string,
  fields: readonly PluginSettingField[],
  fieldKey: string,
  value: unknown,
  dataRoot = defaultDataRoot()
): { after: unknown; before: unknown; default: unknown } {
  const field = fields.find((f) => f.key === fieldKey);
  if (!field) {
    throw new Error(`Not done: plugin "${id}" has no setting "${fieldKey}".`);
  }
  const path = pluginSettingsPath(id, dataRoot);
  const stored = readStoredObject(path);
  const defaultValue = field.default ?? null;
  const before =
    Object.hasOwn(stored, fieldKey) &&
    isValidFieldValue(field, stored[fieldKey])
      ? stored[fieldKey]
      : defaultValue;

  let nextStored: Record<string, unknown>;
  if (value === null || value === undefined) {
    nextStored = Object.fromEntries(
      Object.entries(stored).filter(([k]) => k !== fieldKey)
    );
  } else {
    if (!isValidFieldValue(field, value)) {
      const expected =
        field.type === "choice"
          ? `one of [${(field.choices ?? []).join(", ")}]`
          : `a ${field.type}`;
      throw new Error(
        `Not done: \`plugin.${id}.${fieldKey}\` expects ${expected}.`
      );
    }
    nextStored = { ...stored, [fieldKey]: value };
  }

  writeJson(path, nextStored);
  const after = value ?? defaultValue;
  return { after, before, default: defaultValue };
}

export interface PluginSettingRow {
  caption?: string;
  choices?: readonly { label: string; value: string }[];
  control:
    | { kind: "number" }
    | { kind: "pills" }
    | { kind: "switch" }
    | { kind: "text" };
  default: boolean | number | string | null;
  info: {
    default: string;
    effect: string;
    title: string;
    what: string;
  };
  isChanged: boolean;
  key: string;
  label: string;
  rules: readonly ["typed"];
  section: "developer";
  value: boolean | number | string | null;
}

function controlForField(
  type: PluginSettingField["type"]
): PluginSettingRow["control"] {
  if (type === "boolean") return { kind: "switch" };
  if (type === "number") return { kind: "number" };
  if (type === "choice") return { kind: "pills" };
  return { kind: "text" };
}

/** Returns wire-compatible Settings rows for all enabled installed plugins declaring `settings`. */
export function listPluginSettingRows(
  pluginsDir?: string,
  dataRoot = defaultDataRoot()
): PluginSettingRow[] {
  const rows: PluginSettingRow[] = [];
  for (const plugin of listInstalledPlugins(pluginsDir)) {
    if (
      !plugin.enabled ||
      plugin.mode === "invalid" ||
      plugin.id === undefined ||
      !plugin.settings ||
      plugin.settings.length === 0
    ) {
      continue;
    }
    const resolved = readPluginSettings(plugin.id, plugin.settings, dataRoot);
    const pluginLabel = plugin.name ?? plugin.id;
    for (const field of plugin.settings) {
      const defaultValue = field.default ?? null;
      const value = Object.hasOwn(resolved, field.key)
        ? (resolved[field.key] ?? null)
        : null;
      const label = `${pluginLabel}: ${field.label}`;
      rows.push({
        ...(field.caption !== undefined ? { caption: field.caption } : {}),
        ...(field.type === "choice" && field.choices
          ? { choices: field.choices.map((c) => ({ label: c, value: c })) }
          : {}),
        control: controlForField(field.type),
        default: defaultValue,
        info: {
          default: String(field.default ?? "unset"),
          effect: "Passed to the plugin on startup.",
          title: label,
          what: field.caption ?? "Plugin setting.",
        },
        isChanged: JSON.stringify(value) !== JSON.stringify(defaultValue),
        key: `plugin.${plugin.id}.${field.key}`,
        label,
        rules: ["typed"],
        section: "developer",
        value,
      });
    }
  }
  return rows;
}

export interface PreparedPluginSettingChange {
  commit: () => {
    after: unknown;
    before: unknown;
    default: unknown;
    label: string;
  };
}

/** Validates one `plugin.<id>.<fieldKey>` change without writing to disk. */
export function preparePluginSettingChange(
  key: string,
  value: unknown,
  pluginsDir?: string,
  dataRoot = defaultDataRoot()
): PreparedPluginSettingChange {
  const parts = key.split(".");
  if (parts.length !== 3 || parts[0] !== "plugin") {
    throw new Error(`Not done: no setting \`${key}\`.`);
  }
  const [, rawId, fieldKey] = parts;
  if (
    rawId === undefined ||
    rawId === "" ||
    fieldKey === undefined ||
    fieldKey === ""
  ) {
    throw new Error(`Not done: no setting \`${key}\`.`);
  }
  const plugin = listInstalledPlugins(pluginsDir).find(
    (p) => p.enabled && p.mode !== "invalid" && p.id === rawId
  );
  if (plugin?.id === undefined || plugin.settings === undefined) {
    throw new Error(`Not done: no setting \`${key}\`.`);
  }
  const field = plugin.settings.find((f) => f.key === fieldKey);
  if (!field) {
    throw new Error(`Not done: no setting \`${key}\`.`);
  }
  if (value !== null && !isValidFieldValue(field, value)) {
    const expected =
      field.type === "choice"
        ? `one of [${(field.choices ?? []).join(", ")}]`
        : `a ${field.type}`;
    throw new Error(
      `Not done: \`plugin.${plugin.id}.${fieldKey}\` expects ${expected}.`
    );
  }
  const pluginId = plugin.id;
  const pluginSettings = plugin.settings;
  const label = `${plugin.name ?? pluginId}: ${field.label}`;
  return {
    commit: () => ({
      ...writePluginSetting(
        pluginId,
        pluginSettings,
        fieldKey,
        value,
        dataRoot
      ),
      label,
    }),
  };
}
