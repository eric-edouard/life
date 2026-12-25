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

const PluginStateSchema = z
  .object({
    disabled: z.array(PluginId),
  })
  .strict();

interface PluginState {
  disabled: string[];
}

export interface InstalledPluginInfo {
  capabilities?: PluginManifest["capabilities"];
  dir: string;
  enabled: boolean;
  error?: string;
  id?: string;
  mode: "esm" | "invalid" | "subprocess";
  name?: string;
  permissions?: PluginManifest["permissions"];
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

/** Reads persisted plugin enable/disable state from `<dir>/state.json`. */
export function readPluginState(dir = defaultPluginsDir()): PluginState {
  const raw = readJsonIfThere<unknown>(statePathOf(dir));
  if (raw === undefined) {
    return { disabled: [] };
  }
  const parsed = PluginStateSchema.parse(raw);
  return { disabled: [...parsed.disabled] };
}

/** Enables or disables a plugin in `<dir>/state.json` atomically. */
export function setPluginEnabled(
  id: string,
  enabled: boolean,
  dir = defaultPluginsDir()
): void {
  const pluginId = PluginId.parse(id);
  const current = new Set(readPluginState(dir).disabled);
  if (enabled) {
    current.delete(pluginId);
  } else {
    current.add(pluginId);
  }
  const disabled = [...current].toSorted((a, b) => a.localeCompare(b));
  writeJson(statePathOf(dir), { disabled });
}

/** Lists installed plugins in `dir` by inspecting `plugin.json` without executing any plugin. */
export function listInstalledPlugins(
  dir = defaultPluginsDir()
): InstalledPluginInfo[] {
  if (!existsSync(dir)) {
    return [];
  }
  const disabled = new Set(readPluginState(dir).disabled);
  const entries = readdirSync(dir, { withFileTypes: true }).toSorted((a, b) =>
    a.name.localeCompare(b.name)
  );
  const results: InstalledPluginInfo[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      results.push({
        dir: entry.name,
        enabled: !disabled.has(entry.name),
        error: "symlinked plugin folder is not allowed",
        mode: "invalid",
      });
      continue;
    }
    if (!entry.isDirectory()) {
      continue;
    }
    try {
      const raw: unknown = JSON.parse(
        readFileSync(join(dir, entry.name, "plugin.json"), "utf-8")
      );
      const manifest = PluginManifest.parse(raw);
      if (manifest.id !== entry.name) {
        throw new Error(
          `manifest id "${manifest.id}" does not match folder "${entry.name}"`
        );
      }
      results.push({
        ...(manifest.capabilities
          ? { capabilities: manifest.capabilities }
          : {}),
        dir: entry.name,
        enabled: !disabled.has(manifest.id),
        id: manifest.id,
        mode: manifest.command !== undefined ? "subprocess" : "esm",
        name: manifest.name,
        ...(manifest.permissions ? { permissions: manifest.permissions } : {}),
        ...(manifest.settings ? { settings: manifest.settings } : {}),
      });
    } catch (error) {
      results.push({
        dir: entry.name,
        enabled: !disabled.has(entry.name),
        error: reasonOf(error),
        mode: "invalid",
      });
    }
  }
  return results;
}

/** Validates and copies a local plugin directory into `pluginsDir/<id>` without executing it. */
export function installPluginFromDir(
  sourceDir: string,
  opts?: { dir?: string; force?: boolean }
): InstalledPluginInfo {
  const pluginsDir = opts?.dir ?? defaultPluginsDir();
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

  setPluginEnabled(manifest.id, true, realPluginsDir);
  return {
    ...(manifest.capabilities ? { capabilities: manifest.capabilities } : {}),
    dir: manifest.id,
    enabled: true,
    id: manifest.id,
    mode: manifest.command !== undefined ? "subprocess" : "esm",
    name: manifest.name,
    ...(manifest.permissions ? { permissions: manifest.permissions } : {}),
    ...(manifest.settings ? { settings: manifest.settings } : {}),
  };
}

/** Removes an installed plugin folder, clears its disabled entry, and optionally purges its data dir. */
export function removeInstalledPlugin(
  id: string,
  opts?: { dataDir?: string; dir?: string; purgeData?: boolean }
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
  if (existed || readPluginState(pluginsDir).disabled.includes(pluginId)) {
    setPluginEnabled(pluginId, true, pluginsDir);
  }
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
