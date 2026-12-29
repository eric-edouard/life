import { join } from "node:path";

import { readJsonIfThere, writeJson } from "../core/files";
import { pathInside } from "../core/path-inside";
import { LIFE_STATE_DIR } from "../core/paths";
import { PluginId } from "../core/plugin-id";
import { notDone } from "../core/refused";
import { isObject } from "../core/settings-schema";
import type { SettingsPlugin } from "../wire/live-voice";
import type { PluginSettingField } from "./contract";
import { listPluginSecretNames } from "./plugin-secrets";
import { listInstalledPlugins, setPluginEnabled } from "./plugin-state";
import type { InstalledPluginInfo } from "./plugin-state";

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
  if (field.type === "voice") {
    return (
      typeof value === "string" &&
      value.trim().length > 0 &&
      value.length <= 120
    );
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
    throw notDone(`plugin "${id}" has no setting "${fieldKey}".`);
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
      throw notDone(`\`plugin.${id}.${fieldKey}\` expects ${expected}.`);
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
    | { kind: "text" }
    | { kind: "voice" };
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
  rules: readonly ("confirm" | "typed")[];
  section: "plugins";
  value: boolean | number | string | null;
}

export type PluginSummaryState =
  | "disabled"
  | "enabled"
  | "invalid"
  | "needs_approval"
  | "pending_approval";

export interface PluginSummary {
  capabilities: readonly PluginCapability[];
  chatHost?: string;
  enabled: boolean;
  error?: string;
  events: readonly PluginDomainEventType[];
  hasCommand: boolean;
  id: string;
  name: string;
  permissions: {
    dataDir: boolean;
    memoryRead: readonly PluginMemoryScope[];
    network: readonly string[];
    secrets: readonly { isSet: boolean; name: string }[];
  };
  requestId?: string;
  running: boolean;
  settingKeys: readonly string[];
  state: PluginSummaryState;
}

function controlForField(
  type: PluginSettingField["type"]
): PluginSettingRow["control"] {
  if (type === "boolean") return { kind: "switch" };
  if (type === "number") return { kind: "number" };
  if (type === "choice") return { kind: "pills" };
  if (type === "voice") return { kind: "voice" };
  return { kind: "text" };
}

function pluginReadsMessages(plugin: InstalledPluginInfo): boolean {
  const scopes = plugin.permissions?.memoryRead;
  if (
    scopes?.includes("messages") === true ||
    scopes?.includes("chat") === true
  ) {
    return true;
  }
  return plugin.events?.includes("message.received") === true;
}

/** Returns `read_settings.plugins` summaries for all valid installed plugins. */
export function listSettingsPlugins(pluginsDir?: string): SettingsPlugin[] {
  const result: SettingsPlugin[] = [];
  for (const plugin of listInstalledPlugins(pluginsDir)) {
    if (plugin.error !== undefined || plugin.id === undefined) {
      continue;
    }
    result.push({
      ...(plugin.appearance !== undefined
        ? { appearance: plugin.appearance }
        : {}),
      ...(plugin.description !== undefined
        ? { description: plugin.description }
        : {}),
      id: plugin.id,
      isEnabled: plugin.enabled,
      isPendingApproval: plugin.pendingApproval === true,
      name: plugin.name ?? plugin.id,
    });
  }
  return result;
}

function enabledCaptionOf(plugin: InstalledPluginInfo): string {
  const parts: string[] = [];
  if (plugin.capabilities && plugin.capabilities.length > 0) {
    parts.push(plugin.capabilities.join(", "));
  }
  if (plugin.pendingApproval === true) {
    parts.push("pending approval");
  } else if (plugin.needsApproval === true) {
    parts.push("not turned on yet");
  } else if (!plugin.enabled) {
    parts.push("disabled");
  }
  return parts.length > 0 ? parts.join(" · ") : "Installed plugin.";
}

function normalizeAllowedChats(raw: string | null): string | null {
  if (raw === null) return null;
  const unique = [
    ...new Set(
      raw
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    ),
  ];
  return unique.length > 0 ? unique.join(", ") : null;
}

function writePluginAllowedChats(
  id: string,
  value: string | null,
  dataRoot: string,
  label: string
): {
  after: string | null;
  before: string | null;
  default: null;
  label: string;
} {
  const path = pluginSettingsPath(id, dataRoot);
  const beforeChats = readPluginAllowedChats(id, dataRoot);
  const before = beforeChats ? beforeChats.join(", ") : null;
  const after = normalizeAllowedChats(value);
  const stored = readStoredObject(path);
  const nextStored =
    after === null
      ? Object.fromEntries(
          Object.entries(stored).filter(([k]) => k !== "_chats")
        )
      : { ...stored, _chats: after };
  writeJson(path, nextStored);
  return { after, before, default: null, label };
}

const CHATS_CAPTION = "Comma-separated chat refs (blank for all chats)";

/** Returns wire-compatible Settings rows for all valid installed plugins (enabled or disabled). */
export function listPluginSettingRows(
  pluginsDir?: string,
  dataRoot = defaultDataRoot()
): PluginSettingRow[] {
  const rows: PluginSettingRow[] = [];
  for (const plugin of listInstalledPlugins(pluginsDir)) {
    if (plugin.error !== undefined || plugin.id === undefined) {
      continue;
    }
    const pluginLabel = plugin.name ?? plugin.id;
    const enabledCaption = enabledCaptionOf(plugin);
    rows.push({
      caption: enabledCaption,
      control: { kind: "switch" },
      default: false,
      info: {
        default: "false",
        effect: "Enables or disables this plugin.",
        title: pluginLabel,
        what: enabledCaption,
      },
      isChanged: plugin.enabled,
      key: `plugin.${plugin.id}._enabled`,
      label: pluginLabel,
      rules: ["typed", "confirm"],
      section: "plugins",
      value: plugin.enabled,
    });

    if (pluginReadsMessages(plugin)) {
      const allowedChats = readPluginAllowedChats(plugin.id, dataRoot);
      const chatsValue = allowedChats ? allowedChats.join(", ") : null;
      const chatsLabel = `${pluginLabel}: Allowed chats`;
      rows.push({
        caption: CHATS_CAPTION,
        control: { kind: "text" },
        default: null,
        info: {
          default: "all chats",
          effect:
            "Restricts message reads and message.received events to these chats.",
          title: chatsLabel,
          what: CHATS_CAPTION,
        },
        isChanged: chatsValue !== null,
        key: `plugin.${plugin.id}._chats`,
        label: chatsLabel,
        rules: ["typed"],
        section: "plugins",
        value: chatsValue,
      });
    }

    if (!plugin.settings || plugin.settings.length === 0) {
      continue;
    }
    const resolved = readPluginSettings(plugin.id, plugin.settings, dataRoot);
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
        section: "plugins",
        value,
      });
    }
  }
  return rows;
}

/** Returns truthful, UI-ready summaries for every folder in Life's plugins directory (including invalid and unapproved). */
export function readPluginSummaries(
  loadedPluginIds: readonly string[] = [],
  pluginsDir?: string,
  secretsDir?: string
): PluginSummary[] {
  const loaded = new Set(loadedPluginIds);
  return listInstalledPlugins(pluginsDir).map((plugin) => {
    const id = plugin.id ?? plugin.dir;
    const state: PluginSummaryState =
      plugin.error !== undefined
        ? "invalid"
        : plugin.pendingApproval === true
          ? "pending_approval"
          : plugin.needsApproval === true
            ? "needs_approval"
            : plugin.enabled
              ? "enabled"
              : "disabled";
    const hasCommand = plugin.hasCommand === true;
    const running = state === "enabled" && (hasCommand ? loaded.has(id) : true);
    const setSecrets =
      plugin.error === undefined && plugin.id !== undefined
        ? new Set(listPluginSecretNames(plugin.id, secretsDir))
        : new Set<string>();
    const declaredSecrets = plugin.permissions?.secrets ?? [];
    const settingKeys =
      plugin.error === undefined && plugin.id !== undefined
        ? [
            `plugin.${plugin.id}._enabled`,
            `plugin.${plugin.id}._chats`,
            ...(plugin.settings ?? []).map(
              (f) => `plugin.${plugin.id}.${f.key}`
            ),
          ]
        : [];
    return {
      capabilities: plugin.capabilities ?? [],
      ...(plugin.chat ? { chatHost: new URL(plugin.chat.url).host } : {}),
      enabled: plugin.enabled,
      ...(plugin.error !== undefined ? { error: plugin.error } : {}),
      events: plugin.events ?? [],
      hasCommand,
      id,
      name: plugin.name ?? id,
      permissions: {
        dataDir: plugin.permissions?.dataDir === true,
        memoryRead: plugin.permissions?.memoryRead ?? [],
        network: plugin.permissions?.network ?? [],
        secrets: declaredSecrets.map((name) => ({
          isSet: setSecrets.has(name),
          name,
        })),
      },
      ...(plugin.requestId !== undefined
        ? { requestId: plugin.requestId }
        : {}),
      running,
      settingKeys,
      state,
    };
  });
}

export interface PreparedPluginSettingChange {
  commit: () => Promise<{
    after: unknown;
    before: unknown;
    default: unknown;
    label: string;
  }>;
  requiresConfirm?: boolean;
}

/** Validates one `plugin.<id>.<fieldKey>` change without writing to disk. */
export function preparePluginSettingChange(
  key: string,
  value: unknown,
  pluginsDir?: string,
  dataRoot = defaultDataRoot(),
  options?: { isFromConnectedAssistant?: boolean }
): PreparedPluginSettingChange {
  const parts = key.split(".");
  if (parts.length !== 3 || parts[0] !== "plugin") {
    throw notDone(`no setting \`${key}\`.`);
  }
  const [, rawId, fieldKey] = parts;
  if (
    rawId === undefined ||
    rawId === "" ||
    fieldKey === undefined ||
    fieldKey === ""
  ) {
    throw notDone(`no setting \`${key}\`.`);
  }
  const plugin = listInstalledPlugins(pluginsDir).find(
    (p) => p.error === undefined && p.id === rawId
  );
  if (plugin?.id === undefined) {
    throw notDone(`no setting \`${key}\`.`);
  }
  const pluginId = plugin.id;
  const pluginLabel = plugin.name ?? pluginId;

  if (fieldKey === "_enabled") {
    if (value !== null && typeof value !== "boolean") {
      throw notDone(`\`plugin.${pluginId}._enabled\` expects a boolean.`);
    }
    const nextEnabled = value ?? false;
    if (plugin.pendingApproval === true) {
      throw notDone(
        `plugin "${pluginId}" is pending approval; approve it via the approval card on your phone or run \`bun life plugin enable ${pluginId} --yes\`.`
      );
    }
    if (nextEnabled && options?.isFromConnectedAssistant === true) {
      throw notDone(
        `plugin "${pluginId}" can only be turned on in the Life app or on your computer's command line.`
      );
    }
    const wasEnabled = plugin.enabled;
    return {
      commit: async () => {
        await setPluginEnabled(pluginId, nextEnabled, pluginsDir, plugin);
        return {
          after: nextEnabled,
          before: wasEnabled,
          default: false,
          label: pluginLabel,
        };
      },
      requiresConfirm: nextEnabled === true,
    };
  }

  if (fieldKey === "_chats") {
    if (!pluginReadsMessages(plugin)) {
      throw notDone(`no setting \`${key}\`.`);
    }
    if (value !== null && typeof value !== "string") {
      throw notDone(`\`plugin.${pluginId}._chats\` expects a string.`);
    }
    if (options?.isFromConnectedAssistant === true) {
      const before = readPluginAllowedChats(pluginId, dataRoot);
      const after =
        value === null
          ? null
          : (() => {
              const items = [
                ...new Set(
                  value
                    .split(",")
                    .map((s) => s.trim())
                    .filter((s) => s.length > 0)
                ),
              ];
              return items.length > 0 ? items : null;
            })();
      if (
        before !== null &&
        (after === null || after.some((chat) => !before.includes(chat)))
      ) {
        throw notDone(
          `allowed chats for plugin "${pluginId}" can only be widened in the Life app or on your computer's command line.`
        );
      }
    }
    const chatsLabel = `${pluginLabel}: Allowed chats`;
    return {
      commit: () =>
        Promise.resolve(
          writePluginAllowedChats(pluginId, value, dataRoot, chatsLabel)
        ),
    };
  }

  if (plugin.settings === undefined) {
    throw notDone(`no setting \`${key}\`.`);
  }
  const field = plugin.settings.find((f) => f.key === fieldKey);
  if (!field) {
    throw notDone(`no setting \`${key}\`.`);
  }
  if (value !== null && !isValidFieldValue(field, value)) {
    const expected =
      field.type === "choice"
        ? `one of [${(field.choices ?? []).join(", ")}]`
        : `a ${field.type}`;
    throw notDone(`\`plugin.${pluginId}.${fieldKey}\` expects ${expected}.`);
  }
  const pluginSettings = plugin.settings;
  const label = `${pluginLabel}: ${field.label}`;
  return {
    commit: () =>
      Promise.resolve({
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
