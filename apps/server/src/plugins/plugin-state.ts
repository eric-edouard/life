import { randomUUID } from "node:crypto";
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

import { writeJson } from "../core/files";
import { withSyncLock } from "../core/lock";
import { pathInside } from "../core/path-inside";
import { LIFE_STATE_DIR } from "../core/paths";
import { PluginId } from "../core/plugin-id";
import { SOURCE_NAMES } from "../core/source-name";
import { PluginManifest } from "./contract";
import { purgePendingPluginActions } from "./plugin-actions";
import {
  withPluginLock,
  PendingApprovalSchema,
  readPluginState,
} from "./plugin-authority";
import type { PluginState, PendingPluginApproval } from "./plugin-authority";
import { removePluginSecrets } from "./plugin-secrets";

export { readPluginState } from "./plugin-authority";

export interface InstalledPluginInfo {
  appearance?: PluginManifest["appearance"];
  capabilities?: PluginManifest["capabilities"];
  chat?: PluginManifest["chat"];
  description?: PluginManifest["description"];
  dir: string;
  enabled: boolean;
  error?: string;
  events?: PluginManifest["events"];
  /** It runs a program of its own here (`command`), where a chat plugin may run none. */
  hasCommand?: true;
  id?: string;
  installId?: string;
  name?: string;
  needsApproval?: boolean;
  pendingApproval?: boolean;
  permissions?: PluginManifest["permissions"];
  requestId?: string;
  settings?: PluginManifest["settings"];
}

const defaultPluginsDir = (): string => join(LIFE_STATE_DIR, "plugins");
const statePathOf = (dir: string): string => join(dir, "state.json");
const BUILTIN_IDS = new Set<string>(SOURCE_NAMES);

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

function writeState(dir: string, state: PluginState) {
  state.disabled.sort();
  if (!Object.keys(state.pendingApproval ?? {}).length)
    delete state.pendingApproval;
  if (!Object.keys(state.installs ?? {}).length) delete state.installs;
  writeJson(statePathOf(dir), state);
}

function changeEnabled(state: PluginState, id: string, enabled: boolean) {
  state.disabled = state.disabled.filter((key) => key !== id);
  if (!enabled) state.disabled.push(id);
  delete state.pendingApproval?.[id];
}

const locked = <T>(dir: string, run: () => T) =>
  withSyncLock(join(dir, "state.lock"), run);

const isLiveVoicePlugin = (
  plugin?: Pick<InstalledPluginInfo, "capabilities">
) => plugin?.capabilities?.includes("live_voice") === true;

function checkExclusiveSlots(
  dir: string,
  id: string,
  target?: Pick<InstalledPluginInfo, "capabilities" | "chat">
) {
  const installed = listInstalledPlugins(dir);
  const current = target ?? installed.find((p) => p.id === id);
  if (
    current?.chat &&
    installed.some((p) => p.id !== id && p.enabled && p.chat !== undefined)
  ) {
    throw new Error("Turn off the other chat plugin first.");
  }
  if (
    isLiveVoicePlugin(current) &&
    installed.some((p) => p.id !== id && p.enabled && isLiveVoicePlugin(p))
  ) {
    throw new Error("Turn off the other live voice plugin first.");
  }
}

/** Returns the enabled `live_voice` plugin without starting it, or `undefined`. */
export function findEnabledLiveVoicePlugin(
  dir = defaultPluginsDir()
): (InstalledPluginInfo & { id: string; name: string }) | undefined {
  for (const p of listInstalledPlugins(dir)) {
    if (
      p.error === undefined &&
      p.id !== undefined &&
      p.name !== undefined &&
      p.enabled &&
      isLiveVoicePlugin(p)
    ) {
      return { ...p, id: p.id, name: p.name };
    }
  }
  return undefined;
}

export function setPluginEnabled(
  id: string,
  enabled: boolean,
  dir = defaultPluginsDir(),
  expected?: Pick<InstalledPluginInfo, "installId">,
  requestingApproval = false
) {
  const key = PluginId.parse(id);
  return withPluginLock(dir, () => {
    const state = readPluginState(dir);
    if (
      expected &&
      (state.installs?.[key] !== expected.installId ||
        state.pendingApproval?.[key])
    )
      throw new Error("plugin changed during approval");
    if (enabled || requestingApproval) {
      const targetPath = join(dir, key);
      const targetStat = lstatSync(targetPath, { throwIfNoEntry: false });
      if (targetStat?.isSymbolicLink() === true) {
        throw new Error("symlinked plugin folder is not allowed");
      }
      if (targetStat !== undefined && !targetStat.isDirectory()) {
        throw new Error(`plugin "${key}" is not a directory`);
      }
      if (targetStat?.isDirectory() === true) {
        const manifest = PluginManifest.parse(
          JSON.parse(readFileSync(join(targetPath, "plugin.json"), "utf-8"))
        );
        if (manifest.id !== key) {
          throw new Error(
            `manifest id "${manifest.id}" does not match folder "${key}"`
          );
        }
        if (state.installs?.[key] === undefined) {
          state.installs = { ...state.installs, [key]: randomUUID() };
        }
      }
    }
    if (enabled || requestingApproval) checkExclusiveSlots(dir, key);
    changeEnabled(state, key, enabled);
    writeState(dir, state);
    return state.installs?.[key];
  });
}

export function setPluginPendingApproval(
  id: string,
  requestId: string,
  requestedAt: string,
  dir = defaultPluginsDir(),
  installId?: string
): void {
  const key = PluginId.parse(id);
  locked(dir, () => {
    const state = readPluginState(dir);
    if (state.installs?.[key] !== installId || !existsSync(join(dir, key)))
      throw new Error("plugin changed during approval");
    changeEnabled(state, key, false);
    state.pendingApproval = {
      ...state.pendingApproval,
      [key]: PendingApprovalSchema.parse({ installId, requestedAt, requestId }),
    };
    writeState(dir, state);
  });
}

export function isPendingPluginApproval(
  requestId: string,
  dir = defaultPluginsDir()
): boolean {
  return Object.values(readPluginState(dir).pendingApproval ?? {}).some(
    (entry) => entry.requestId === requestId
  );
}

export function settlePluginApproval(
  requestId: string,
  chosenOptions: readonly string[],
  dir = defaultPluginsDir()
) {
  const find = (state: PluginState) =>
    Object.entries(state.pendingApproval ?? {}).find(
      ([, entry]) => entry.requestId === requestId
    );
  if (!find(readPluginState(dir))) return Promise.resolve(null);
  return withPluginLock(dir, () => {
    const state = readPluginState(dir);
    const match = find(state);
    if (!match) return null;
    const [id, entry] = match;
    delete state.pendingApproval?.[id];
    if (
      entry.installId === undefined ||
      entry.installId !== state.installs?.[id]
    ) {
      if (state.installs?.[id] === undefined) changeEnabled(state, id, false);
      writeState(dir, state);
      throw new Error(
        "This approval has no matching plugin installation. Enable the plugin again."
      );
    }
    const approved = chosenOptions.includes("allow");
    if (approved) checkExclusiveSlots(dir, id);
    changeEnabled(state, id, approved);
    writeState(dir, state);
    return { approved, id };
  });
}

function inspectPluginEntry(
  dir: string,
  entryName: string,
  isSymlink: boolean,
  disabled: ReadonlySet<string>,
  pendingApproval: Readonly<Record<string, PendingPluginApproval>>,
  installId?: string
): InstalledPluginInfo {
  const pendingByDir = pendingApproval[entryName];
  const pendingFields = pendingByDir
    ? { pendingApproval: true, requestId: pendingByDir.requestId }
    : {};
  if (isSymlink) {
    return {
      dir: entryName,
      enabled: false,
      error: "symlinked plugin folder is not allowed",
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
    const needsApproval = installId === undefined && pending === undefined;
    return {
      ...(manifest.appearance ? { appearance: manifest.appearance } : {}),
      ...(manifest.capabilities ? { capabilities: manifest.capabilities } : {}),
      ...(manifest.chat ? { chat: manifest.chat } : {}),
      ...(manifest.description !== undefined
        ? { description: manifest.description }
        : {}),
      dir: entryName,
      enabled:
        installId !== undefined &&
        !disabled.has(manifest.id) &&
        pending === undefined,
      ...(manifest.events ? { events: manifest.events } : {}),
      id: manifest.id,
      installId,
      name: manifest.name,
      ...(needsApproval ? { needsApproval: true } : {}),
      ...(pending
        ? { pendingApproval: true, requestId: pending.requestId }
        : {}),
      ...(manifest.command ? { hasCommand: true as const } : {}),
      ...(manifest.permissions ? { permissions: manifest.permissions } : {}),
      ...(manifest.settings ? { settings: manifest.settings } : {}),
    };
  } catch (error) {
    return {
      dir: entryName,
      enabled: false,
      error: reasonOf(error),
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
    if (entry.name.startsWith(".")) continue;
    if (entry.isSymbolicLink() || entry.isDirectory()) {
      results.push(
        inspectPluginEntry(
          dir,
          entry.name,
          entry.isSymbolicLink(),
          disabled,
          pendingApproval,
          state.installs?.[entry.name]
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
  const cmd0 = manifest.command?.[0];
  if (cmd0 !== undefined && (isAbsolute(cmd0) || /[/\\:]/.test(cmd0))) {
    assertConfinedTarget(realSource, cmd0, "command");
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
  const installId = randomUUID();
  const stagingDir = join(realPluginsDir, `.installing-${installId}`);
  const previousDir = join(realPluginsDir, `.replacing-${installId}`);
  try {
    let copyError: Error | undefined;
    try {
      copyConfinedDir(realSource, realSource, stagingDir);
    } catch (error) {
      copyError = error instanceof Error ? error : new Error(String(error));
    }
    const installed = locked(realPluginsDir, () => {
      const alreadyInstalled =
        lstatSync(targetDir, { throwIfNoEntry: false }) !== undefined;
      if (alreadyInstalled && opts?.force !== true)
        throw new Error(
          `plugin "${manifest.id}" is already installed (use --force to overwrite)`
        );
      if (opts?.enabled !== false)
        checkExclusiveSlots(realPluginsDir, manifest.id, manifest);
      const state = readPluginState(realPluginsDir);
      state.installs = { ...state.installs, [manifest.id]: installId };
      changeEnabled(state, manifest.id, false);
      writeState(realPluginsDir, state);
      purgePendingPluginActions(manifest.id, realPluginsDir);
      if (copyError !== undefined) throw copyError;
      if (alreadyInstalled) renameSync(targetDir, previousDir);
      try {
        renameSync(stagingDir, targetDir);
      } catch (error) {
        if (alreadyInstalled) renameSync(previousDir, targetDir);
        throw error;
      }
      const enabled = opts?.enabled ?? true;
      if (enabled) {
        changeEnabled(state, manifest.id, true);
        writeState(realPluginsDir, state);
      }
      return {
        ...(manifest.appearance ? { appearance: manifest.appearance } : {}),
        ...(manifest.capabilities
          ? { capabilities: manifest.capabilities }
          : {}),
        ...(manifest.chat ? { chat: manifest.chat } : {}),
        ...(manifest.description !== undefined
          ? { description: manifest.description }
          : {}),
        dir: manifest.id,
        enabled,
        ...(manifest.events ? { events: manifest.events } : {}),
        id: manifest.id,
        installId,
        name: manifest.name,
        ...(manifest.command ? { hasCommand: true as const } : {}),
        ...(manifest.permissions ? { permissions: manifest.permissions } : {}),
        ...(manifest.settings ? { settings: manifest.settings } : {}),
      };
    });
    rmSync(previousDir, { force: true, maxRetries: 3, recursive: true });
    return installed;
  } finally {
    rmSync(stagingDir, { force: true, maxRetries: 3, recursive: true });
  }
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
  return locked(pluginsDir, () => {
    const existed =
      lstatSync(targetDir, { throwIfNoEntry: false }) !== undefined;
    const state = readPluginState(pluginsDir);
    changeEnabled(state, pluginId, false);
    writeState(pluginsDir, state);
    if (existed)
      rmSync(targetDir, { force: true, maxRetries: 3, recursive: true });
    delete state.installs?.[pluginId];
    changeEnabled(state, pluginId, true);
    writeState(pluginsDir, state);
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
  });
}
