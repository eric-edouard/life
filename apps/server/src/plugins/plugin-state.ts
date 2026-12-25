import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import { z } from "zod";

import { readJsonIfThere, writeJson } from "../core/files";
import { pathInside } from "../core/path-inside";
import { LIFE_STATE_DIR } from "../core/paths";
import { PluginId } from "../core/plugin-id";
import { SOURCE_NAMES } from "../core/source-name";
import { PluginManifest } from "./contract";
import { purgePendingPluginActions } from "./plugin-actions";
import { removePluginSecrets } from "./plugin-secrets";

const PendingApprovalSchema = z
  .object({
    requestedAt: z.string().min(1),
    requestId: z.string().min(1),
  })
  .strict();

const PluginStateSchema = z
  .object({
    disabled: z.array(PluginId),
    pendingApproval: z.record(PluginId, PendingApprovalSchema).optional(),
  })
  .strict();

export interface PendingPluginApproval {
  requestedAt: string;
  requestId: string;
}

interface PluginState {
  disabled: string[];
  pendingApproval?: Record<string, PendingPluginApproval>;
}

export interface InstalledPluginInfo {
  capabilities?: PluginManifest["capabilities"];
  dir: string;
  enabled: boolean;
  error?: string;
  id?: string;
  mode: "esm" | "invalid" | "subprocess";
  name?: string;
  pendingApproval?: boolean;
  permissions?: PluginManifest["permissions"];
  requestId?: string;
  settings?: PluginManifest["settings"];
}

const defaultPluginsDir = (): string => join(LIFE_STATE_DIR, "plugins");
const statePathOf = (dir: string): string => join(dir, "state.json");
const BUILTIN_IDS = new Set<string>([...SOURCE_NAMES, "money"]);

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function assertConfinedTarget(
  realRoot: string,
  rawPath: string,
  label: string
): void {
  const resolved = resolve(realRoot, rawPath);
  const preRel = pathInside(realRoot, resolved);
  if (preRel === null || preRel === "") {
    throw new Error(`${label} "${rawPath}" escapes plugin folder`);
  }
  const realTarget = realpathSync(resolved);
  const rel = pathInside(realRoot, realTarget);
  if (rel === null || rel === "") {
    throw new Error(`${label} "${rawPath}" escapes plugin folder`);
  }
}

function copyConfinedDir(
  srcRoot: string,
  srcDir: string,
  dstDir: string
): void {
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(dstDir, entry.name);
    if (entry.isSymbolicLink()) {
      const realTarget = realpathSync(srcPath);
      if (pathInside(srcRoot, realTarget) === null) {
        throw new Error(`symlink "${entry.name}" escapes plugin folder`);
      }
      const stat = statSync(realTarget);
      if (stat.isDirectory()) {
        throw new Error(
          `symlinked directory "${entry.name}" is not allowed in plugin`
        );
      }
      copyFileSync(realTarget, dstPath);
      chmodSync(dstPath, stat.mode);
    } else if (entry.isDirectory()) {
      copyConfinedDir(srcRoot, srcPath, dstPath);
    } else if (entry.isFile()) {
      copyFileSync(srcPath, dstPath);
      chmodSync(dstPath, statSync(srcPath).mode);
    }
  }
}

function writePluginState(
  dir: string,
  disabledSet: ReadonlySet<string>,
  pending: Readonly<Record<string, PendingPluginApproval>>
): void {
  const disabled = [...disabledSet].toSorted((a, b) => a.localeCompare(b));
  const pendingEntries = Object.entries(pending).toSorted(([a], [b]) =>
    a.localeCompare(b)
  );
  const next: PluginState =
    pendingEntries.length > 0
      ? { disabled, pendingApproval: Object.fromEntries(pendingEntries) }
      : { disabled };
  writeJson(statePathOf(dir), next);
}

/** Reads persisted plugin enable/disable/approval state from `<dir>/state.json`. */
export function readPluginState(dir = defaultPluginsDir()): PluginState {
  const raw = readJsonIfThere<unknown>(statePathOf(dir));
  if (raw === undefined) {
    return { disabled: [] };
  }
  const parsed = PluginStateSchema.parse(raw);
  const pending = parsed.pendingApproval;
  return {
    disabled: [...parsed.disabled],
    ...(pending && Object.keys(pending).length > 0
      ? { pendingApproval: { ...pending } }
      : {}),
  };
}

const withoutPendingKey = (
  pending: Readonly<Record<string, PendingPluginApproval>> | undefined,
  pluginId: string
): Record<string, PendingPluginApproval> =>
  Object.fromEntries(
    Object.entries(pending ?? {}).filter(([k]) => k !== pluginId)
  );

/** Enables or disables a plugin in `<dir>/state.json` atomically, clearing its own pending approval while preserving others. */
export function setPluginEnabled(
  id: string,
  enabled: boolean,
  dir = defaultPluginsDir()
): void {
  const pluginId = PluginId.parse(id);
  const state = readPluginState(dir);
  const disabled = new Set(state.disabled);
  if (enabled) {
    disabled.delete(pluginId);
  } else {
    disabled.add(pluginId);
  }
  writePluginState(
    dir,
    disabled,
    withoutPendingKey(state.pendingApproval, pluginId)
  );
}

/** Marks a plugin as pending phone approval (fail-closed in `disabled` until settled). */
export function setPluginPendingApproval(
  id: string,
  requestId: string,
  requestedAt: string,
  dir = defaultPluginsDir()
): void {
  const pluginId = PluginId.parse(id);
  const entry = PendingApprovalSchema.parse({ requestedAt, requestId });
  const state = readPluginState(dir);
  const disabled = new Set([...state.disabled, pluginId]);
  const pending = { ...state.pendingApproval, [pluginId]: entry };
  writePluginState(dir, disabled, pending);
}

/** Settles a pending plugin approval when its owner request card is answered; fast-path no-op for unrelated requests. */
export function settlePluginApproval(
  requestId: string,
  chosenOptions: readonly string[],
  dir = defaultPluginsDir()
): { approved: boolean; id: PluginId } | null {
  const state = readPluginState(dir);
  const pending = state.pendingApproval;
  if (pending === undefined) {
    return null;
  }
  const match = Object.entries(pending).find(
    ([, entry]) => entry.requestId === requestId
  );
  if (match === undefined) {
    return null;
  }
  const [id] = match;
  const pluginId = PluginId.parse(id);
  const approved = chosenOptions.includes("allow");
  const disabled = new Set(state.disabled);
  if (approved) {
    disabled.delete(pluginId);
  } else {
    disabled.add(pluginId);
  }
  writePluginState(dir, disabled, withoutPendingKey(pending, pluginId));
  return { approved, id: pluginId };
}

function inspectPluginEntry(
  dir: string,
  entryName: string,
  isSymlink: boolean,
  disabled: ReadonlySet<string>,
  pendingApproval: Readonly<Record<string, PendingPluginApproval>>
): InstalledPluginInfo {
  const pendingByDir = pendingApproval[entryName];
  const pendingFields = pendingByDir
    ? { pendingApproval: true, requestId: pendingByDir.requestId }
    : {};
  if (isSymlink) {
    return {
      dir: entryName,
      enabled: !disabled.has(entryName) && pendingByDir === undefined,
      error: "symlinked plugin folder is not allowed",
      mode: "invalid",
      ...pendingFields,
    };
  }
  try {
    const raw: unknown = JSON.parse(
      readFileSync(join(dir, entryName, "plugin.json"), "utf-8")
    );
    const manifest = PluginManifest.parse(raw);
    if (manifest.id !== entryName) {
      throw new Error(
        `manifest id "${manifest.id}" does not match folder "${entryName}"`
      );
    }
    const pending = pendingApproval[manifest.id];
    return {
      ...(manifest.capabilities ? { capabilities: manifest.capabilities } : {}),
      dir: entryName,
      enabled: !disabled.has(manifest.id) && pending === undefined,
      id: manifest.id,
      mode: manifest.command !== undefined ? "subprocess" : "esm",
      name: manifest.name,
      ...(pending
        ? { pendingApproval: true, requestId: pending.requestId }
        : {}),
      ...(manifest.permissions ? { permissions: manifest.permissions } : {}),
      ...(manifest.settings ? { settings: manifest.settings } : {}),
    };
  } catch (error) {
    return {
      dir: entryName,
      enabled: !disabled.has(entryName) && pendingByDir === undefined,
      error: reasonOf(error),
      mode: "invalid",
      ...pendingFields,
    };
  }
}

/** Lists installed plugins in `dir` by inspecting `plugin.json` without executing any plugin. */
export function listInstalledPlugins(
  dir = defaultPluginsDir()
): InstalledPluginInfo[] {
  if (!existsSync(dir)) {
    return [];
  }
  const state = readPluginState(dir);
  const disabled = new Set(state.disabled);
  const pendingApproval = state.pendingApproval ?? {};
  const entries = readdirSync(dir, { withFileTypes: true }).toSorted((a, b) =>
    a.name.localeCompare(b.name)
  );
  const results: InstalledPluginInfo[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink() || entry.isDirectory()) {
      results.push(
        inspectPluginEntry(
          dir,
          entry.name,
          entry.isSymbolicLink(),
          disabled,
          pendingApproval
        )
      );
    }
  }
  return results;
}

function validateInstallSource(sourceDir: string): {
  manifest: PluginManifest;
  realSource: string;
} {
  const realSource = realpathSync(sourceDir);
  if (!statSync(realSource).isDirectory()) {
    throw new Error(`plugin source "${sourceDir}" is not a directory`);
  }
  const manifest = PluginManifest.parse(
    JSON.parse(readFileSync(join(realSource, "plugin.json"), "utf-8"))
  );
  if (BUILTIN_IDS.has(manifest.id)) {
    throw new Error(`cannot install plugin with built-in id "${manifest.id}"`);
  }
  if (manifest.entry !== undefined) {
    assertConfinedTarget(realSource, manifest.entry, "entry");
  }
  if (manifest.command !== undefined) {
    const cmd0 = manifest.command[0];
    if (cmd0 !== undefined && (isAbsolute(cmd0) || /[/\\:]/.test(cmd0))) {
      assertConfinedTarget(realSource, cmd0, "command");
    }
  }
  return { manifest, realSource };
}

/** Validates and copies a local plugin directory into `pluginsDir/<id>` without executing it. */
export function installPluginFromDir(
  sourceDir: string,
  opts?: { dir?: string; enabled?: boolean; force?: boolean }
): InstalledPluginInfo {
  const pluginsDir = opts?.dir ?? defaultPluginsDir();
  const { manifest, realSource } = validateInstallSource(sourceDir);

  mkdirSync(pluginsDir, { recursive: true });
  const realPluginsDir = realpathSync(pluginsDir);
  const targetDir = join(realPluginsDir, manifest.id);
  const targetRel = pathInside(realPluginsDir, targetDir);
  if (targetRel === null || targetRel === "") {
    throw new Error(
      `target path for plugin "${manifest.id}" escapes plugins folder`
    );
  }
  if (realSource === targetDir) {
    throw new Error(`plugin "${manifest.id}" is already at "${targetDir}"`);
  }
  const alreadyInstalled =
    lstatSync(targetDir, { throwIfNoEntry: false }) !== undefined;
  if (alreadyInstalled && opts?.force !== true) {
    throw new Error(
      `plugin "${manifest.id}" is already installed (use --force to overwrite)`
    );
  }

  const stagingDir = join(
    realPluginsDir,
    `.installing-${manifest.id}-${process.pid}`
  );
  rmSync(stagingDir, { force: true, recursive: true });
  try {
    copyConfinedDir(realSource, realSource, stagingDir);
    if (alreadyInstalled) {
      rmSync(targetDir, { force: true, recursive: true });
    }
    renameSync(stagingDir, targetDir);
  } catch (error) {
    rmSync(stagingDir, { force: true, recursive: true });
    throw error;
  }

  const enabled = opts?.enabled ?? true;
  setPluginEnabled(manifest.id, enabled, realPluginsDir);
  return {
    ...(manifest.capabilities ? { capabilities: manifest.capabilities } : {}),
    dir: manifest.id,
    enabled,
    id: manifest.id,
    mode: manifest.command !== undefined ? "subprocess" : "esm",
    name: manifest.name,
    ...(manifest.permissions ? { permissions: manifest.permissions } : {}),
    ...(manifest.settings ? { settings: manifest.settings } : {}),
  };
}

/** Removes an installed plugin folder, clears its disabled, pending-approval and secret entries, and optionally purges its data dir. */
export function removeInstalledPlugin(
  id: string,
  opts?: {
    dataDir?: string;
    dir?: string;
    purgeData?: boolean;
    secretsDir?: string;
  }
): boolean {
  const pluginId = PluginId.parse(id);
  const pluginsDir = opts?.dir ?? defaultPluginsDir();
  const targetDir = join(pluginsDir, pluginId);
  const targetRel = pathInside(pluginsDir, targetDir);
  if (targetRel === null || targetRel === "") {
    throw new Error(
      `target path for plugin "${pluginId}" escapes plugins folder`
    );
  }
  const existed = lstatSync(targetDir, { throwIfNoEntry: false }) !== undefined;
  if (existed) {
    rmSync(targetDir, { force: true, recursive: true });
  }
  const state = readPluginState(pluginsDir);
  if (
    existed ||
    state.disabled.includes(pluginId) ||
    state.pendingApproval?.[pluginId] !== undefined
  ) {
    setPluginEnabled(pluginId, true, pluginsDir);
  }
  purgePendingPluginActions(pluginId, pluginsDir);
  removePluginSecrets(pluginId, opts?.secretsDir);
  if (opts?.purgeData === true) {
    const dataRoot = opts.dataDir ?? join(LIFE_STATE_DIR, "plugin-data");
    const pluginDataDir = join(dataRoot, pluginId);
    const dataRel = pathInside(dataRoot, pluginDataDir);
    if (dataRel === null || dataRel === "") {
      throw new Error(
        `data path for plugin "${pluginId}" escapes plugin-data folder`
      );
    }
    rmSync(pluginDataDir, { force: true, recursive: true });
  }
  return existed;
}
