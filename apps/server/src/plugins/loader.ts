import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { z } from "zod";

import { log } from "../core/log";
import { pathInside } from "../core/path-inside";
import { LIFE_STATE_DIR } from "../core/paths";
import type { PluginId } from "../core/plugin-id";
import { isObject } from "../core/settings-schema";
import { registerSource } from "../memory/units/sources";
import { registerPaymentsBackend } from "../payments/backend";
import type { PaymentsBackend } from "../payments/contract";
import { SourceEvent } from "../records/source";
import type { Descriptor, Holding, Newest } from "../sources/shared/contract";
import {
  IntegrationAppearanceSchema,
  IntegrationTermsSchema,
} from "../wire/integration";
import type {
  LifePlugin,
  PluginAction,
  PluginActionProposal,
  PluginCapability,
  PluginDomainEvent,
  PluginDomainEventType,
  PluginSource,
  PluginSourceKind,
  PluginTool,
  PluginToolAnswer,
} from "./contract";
import {
  HoldingSchema,
  NewestSchema,
  PluginActionProposalSchema,
  PluginManifest,
  PluginSourceKindSchema,
  PluginToolMetaSchema,
  parsePluginToolAnswer,
} from "./contract";
import {
  clearPluginSubmitCardRateLimits,
  registerPluginActionLookup,
} from "./host-rpc";
import {
  clearPluginActionProposals,
  setPluginActionExecutor,
} from "./plugin-actions";
import { createSubprocessPlugin } from "./plugin-process";
import { readPluginAllowedChats, readPluginSettings } from "./plugin-settings";
import { readPluginState } from "./plugin-state";

export interface RegisteredPluginTool {
  description: string;
  input: z.ZodObject;
  name: string;
  pluginId: string;
  run: (args: Record<string, unknown>) => Promise<PluginToolAnswer>;
}

export interface RegisteredPluginAction {
  actionName: string;
  description: string;
  execute?: (payload: Record<string, unknown>) => Promise<PluginToolAnswer>;
  input: z.ZodObject;
  name: string;
  pluginId: PluginId;
  propose: (args: Record<string, unknown>) => Promise<PluginActionProposal>;
}

interface RegisteredPluginEventListener {
  dataRoot?: string;
  events: ReadonlySet<PluginDomainEventType>;
  onEvent: (event: PluginDomainEvent) => Promise<void>;
  pluginId: PluginId;
}

const EMPTY_TOOL_INPUT = z.object({}).strict();
const activeSubprocesses = new Set<{ close: () => void }>();
const pluginTools = new Map<string, RegisteredPluginTool>();
const pluginActions = new Map<string, RegisteredPluginAction>();
const pluginEventListeners = new Map<PluginId, RegisteredPluginEventListener>();
const loadedPluginIds = new Set<string>();
let exitHookRegistered = false;

/** The plugins that started in this process. */
export const readLoadedPluginIds = (): readonly string[] => [
  ...loadedPluginIds,
];

/** Registered read-only MCP tools contributed by loaded plugins. */
export const registeredPluginTools = (): readonly RegisteredPluginTool[] => [
  ...pluginTools.values(),
];

/** Registered read-only card-draft action proposals contributed by loaded plugins. */
export const registeredPluginActions =
  (): readonly RegisteredPluginAction[] => [...pluginActions.values()];

/** Executes a loaded plugin action by plugin id and raw or namespaced action name. */
export async function executeRegisteredPluginAction(
  pluginId: PluginId,
  actionName: string,
  payload: Record<string, unknown>
): Promise<PluginToolAnswer> {
  const action = [...pluginActions.values()].find(
    (entry) =>
      entry.pluginId === pluginId &&
      (entry.actionName === actionName || entry.name === actionName)
  );
  if (action === undefined) {
    throw new Error(`plugin action "${pluginId}/${actionName}" is not loaded`);
  }
  if (action.execute === undefined) {
    throw new Error(
      `plugin action "${pluginId}/${actionName}" does not support execute`
    );
  }
  return parsePluginToolAnswer(
    action.actionName,
    await action.execute(payload)
  );
}

setPluginActionExecutor(executeRegisteredPluginAction);
registerPluginActionLookup((pluginId, actionName) =>
  [...pluginActions.values()].some(
    (entry) =>
      entry.pluginId === pluginId &&
      (entry.actionName === actionName || entry.name === actionName)
  )
);

/** Fans out a domain event in parallel to subscribed loaded plugins; isolates failures and never throws. */
export async function notifyPluginEvent(
  event: PluginDomainEvent,
  opts?: { dataRoot?: string }
): Promise<void> {
  const targets = [...pluginEventListeners.values()].filter((listener) => {
    if (!listener.events.has(event.type)) {
      return false;
    }
    if (event.type === "message.received") {
      const allowed = readPluginAllowedChats(
        listener.pluginId,
        opts?.dataRoot ?? listener.dataRoot
      );
      if (allowed !== null) {
        const chat = event.meta?.chat;
        if (typeof chat !== "string" || !allowed.includes(chat)) {
          return false;
        }
      }
    }
    return true;
  });
  if (targets.length === 0) {
    return;
  }
  const results = await Promise.allSettled(
    targets.map((listener) =>
      Promise.resolve().then(() => listener.onEvent(event))
    )
  );
  for (let i = 0; i < results.length; i += 1) {
    const outcome = results[i];
    const target = targets[i];
    if (outcome?.status === "rejected" && target !== undefined) {
      log("plugins.event-error", {
        entityId: event.entityId,
        pluginId: target.pluginId,
        reason: reasonOf(outcome.reason),
        type: event.type,
      });
    }
  }
}

/** Cleanly terminates all spawned out-of-process plugin child processes and clears registered plugin tools, actions, and event listeners. */
export function closePlugins(): void {
  for (const handle of activeSubprocesses) {
    handle.close();
  }
  activeSubprocesses.clear();
  loadedPluginIds.clear();
  pluginTools.clear();
  pluginActions.clear();
  pluginEventListeners.clear();
  clearPluginActionProposals();
  clearPluginSubmitCardRateLimits();
}

interface PluginLoadResult {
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

const isPluginSourceShape = (value: unknown): value is PluginSource =>
  isObject(value) &&
  typeof value.read === "function" &&
  (value.holding === undefined || typeof value.holding === "function") &&
  (value.newest === undefined || typeof value.newest === "function") &&
  (value.sync === undefined || typeof value.sync === "function");

function parsePluginSource(raw: unknown): PluginSource {
  if (!isPluginSourceShape(raw)) {
    throw new TypeError(
      "plugin source must be an object with read() and optional holding()/newest()/sync() functions"
    );
  }
  const label = z.string().min(1).max(80).parse(raw.label);
  const kind: PluginSourceKind = PluginSourceKindSchema.parse(raw.kind);
  const integration = IntegrationTermsSchema.parse(raw.integration);
  const appearance =
    raw.appearance === undefined
      ? undefined
      : IntegrationAppearanceSchema.parse(raw.appearance);
  return {
    ...(appearance ? { appearance } : {}),
    ...(raw.holding ? { holding: raw.holding } : {}),
    integration,
    kind,
    label,
    ...(raw.newest ? { newest: raw.newest } : {}),
    read: raw.read,
    ...(raw.sync ? { sync: raw.sync } : {}),
  };
}

function descriptorOf(id: string, source: PluginSource): Descriptor {
  const { appearance, integration, kind, label } = source;
  const rawRead = source.read;
  const rawHolding = source.holding;
  const rawNewest = source.newest;
  const rawSync = source.sync;
  const read = (since: Date, before?: Date): SourceEvent[] => {
    const events = z.array(SourceEvent).parse(rawRead(since, before));
    for (const event of events) {
      if (event.source !== id) {
        throw new Error(
          `plugin "${id}" returned event with forged source "${event.source}"`
        );
      }
    }
    return events;
  };
  const holding = rawHolding
    ? (): Holding | null => HoldingSchema.nullable().parse(rawHolding())
    : undefined;
  const newest = rawNewest
    ? async (): Promise<Newest> => NewestSchema.parse(await rawNewest())
    : undefined;
  return {
    ...(appearance ? { appearance } : {}),
    ...(holding ? { holding } : {}),
    integration,
    kind,
    label,
    name: id,
    ...(newest ? { newest } : {}),
    onMap: false,
    read,
    silentAfter: Number.POSITIVE_INFINITY,
    ...(rawSync ? { sync: rawSync } : {}),
  };
}

const isPluginToolShape = (
  value: unknown
): value is {
  description?: unknown;
  input?: unknown;
  name?: unknown;
  run: (args: Record<string, unknown>) => unknown;
} => isObject(value) && typeof value.run === "function";

function parsePluginTools(raw: unknown): PluginTool[] {
  if (!Array.isArray(raw)) {
    throw new TypeError("plugin tools must be an array");
  }
  return raw.map((item) => {
    if (!isPluginToolShape(item)) {
      throw new TypeError(
        "each plugin tool must be an object with a run() function"
      );
    }
    const meta = PluginToolMetaSchema.parse({
      description: item.description,
      ...(item.input === undefined ? {} : { input: item.input }),
      name: item.name,
    });
    const rawRun = item.run;
    return {
      description: meta.description,
      ...(meta.input === undefined ? {} : { input: meta.input }),
      name: meta.name,
      run: async (args) => parsePluginToolAnswer(meta.name, await rawRun(args)),
    };
  });
}

const isExecuteFn = (
  value: unknown
): value is (payload: Record<string, unknown>) => unknown =>
  typeof value === "function";

const isPluginActionShape = (
  value: unknown
): value is {
  description?: unknown;
  execute?: unknown;
  input?: unknown;
  name?: unknown;
  propose: (args: Record<string, unknown>) => unknown;
} => isObject(value) && typeof value.propose === "function";

function parsePluginActions(raw: unknown): PluginAction[] {
  if (!Array.isArray(raw)) {
    throw new TypeError("plugin actions must be an array");
  }
  if (raw.length > 20) {
    throw new Error("plugin may declare at most 20 actions");
  }
  return raw.map((item) => {
    if (!isPluginActionShape(item)) {
      throw new TypeError(
        "each plugin action must be an object with a propose() function"
      );
    }
    if (item.execute !== undefined && !isExecuteFn(item.execute)) {
      throw new TypeError("plugin action execute must be a function");
    }
    const meta = PluginToolMetaSchema.parse({
      description: item.description,
      ...(item.input === undefined ? {} : { input: item.input }),
      name: item.name,
    });
    const rawPropose = item.propose;
    const rawExecute = isExecuteFn(item.execute) ? item.execute : undefined;
    return {
      description: meta.description,
      ...(rawExecute === undefined
        ? {}
        : {
            execute: async (payload: Record<string, unknown>) =>
              parsePluginToolAnswer(meta.name, await rawExecute(payload)),
          }),
      ...(meta.input === undefined ? {} : { input: meta.input }),
      name: meta.name,
      propose: async (args) =>
        PluginActionProposalSchema.parse(await rawPropose(args)),
    };
  });
}

function compileToolInput(input: PluginTool["input"]): z.ZodObject {
  if (input === undefined) {
    return EMPTY_TOOL_INPUT;
  }
  const entries = Object.entries(input);
  if (entries.length === 0) {
    return EMPTY_TOOL_INPUT;
  }
  const shape: Record<string, z.ZodType> = {};
  for (const [key, param] of entries) {
    let field: z.ZodType =
      param.type === "boolean"
        ? z.boolean()
        : param.type === "number"
          ? z.number()
          : z.string();
    if (param.optional === true) {
      field = field.optional();
    }
    if (param.description !== undefined) {
      field = field.describe(param.description);
    }
    shape[key] = field;
  }
  return z.object(shape).strict();
}

function preparePluginTools(
  pluginId: string,
  tools: readonly PluginTool[],
  seen: Set<string>
): RegisteredPluginTool[] {
  const prefix = pluginId.replaceAll("-", "_");
  const prepared: RegisteredPluginTool[] = [];
  for (const tool of tools) {
    const name = `${prefix}_${tool.name}`;
    if (pluginTools.has(name) || pluginActions.has(name) || seen.has(name)) {
      throw new Error(`plugin tool "${name}" is already registered`);
    }
    seen.add(name);
    prepared.push({
      description: tool.description,
      input: compileToolInput(tool.input),
      name,
      pluginId,
      run: tool.run,
    });
  }
  return prepared;
}

function preparePluginActions(
  pluginId: string,
  actions: readonly PluginAction[],
  seen: Set<string>
): RegisteredPluginAction[] {
  const prefix = pluginId.replaceAll("-", "_");
  const prepared: RegisteredPluginAction[] = [];
  for (const action of actions) {
    const name = `${prefix}_${action.name}`;
    if (pluginTools.has(name) || pluginActions.has(name) || seen.has(name)) {
      throw new Error(`plugin action "${name}" is already registered`);
    }
    seen.add(name);
    prepared.push({
      actionName: action.name,
      description: action.description,
      ...(action.execute === undefined ? {} : { execute: action.execute }),
      input: compileToolInput(action.input),
      name,
      pluginId,
      propose: action.propose,
    });
  }
  return prepared;
}

const isEventHandler = (
  value: unknown
): value is NonNullable<LifePlugin["onEvent"]> => typeof value === "function";

function asLifePlugin(raw: unknown, expectedId: string): LifePlugin {
  if (!isObject(raw)) {
    throw new Error("plugin module must export an object");
  }
  if (raw.id !== expectedId) {
    throw new Error(
      `exported id "${String(raw.id)}" does not match manifest id "${expectedId}"`
    );
  }
  if (typeof raw.name !== "string" || raw.name.length === 0) {
    throw new TypeError("plugin name must be a non-empty string");
  }
  if (raw.payments !== undefined && !isPaymentsBackendShape(raw.payments)) {
    throw new Error(
      "plugin payments must provide between, readSync and integration"
    );
  }
  if (raw.onEvent !== undefined && !isEventHandler(raw.onEvent)) {
    throw new TypeError("plugin onEvent must be a function");
  }
  const onEvent = isEventHandler(raw.onEvent) ? raw.onEvent : undefined;
  const actions =
    raw.actions === undefined ? undefined : parsePluginActions(raw.actions);
  const source =
    raw.source === undefined ? undefined : parsePluginSource(raw.source);
  const tools =
    raw.tools === undefined ? undefined : parsePluginTools(raw.tools);
  return {
    ...(actions === undefined ? {} : { actions }),
    id: expectedId,
    name: raw.name,
    ...(onEvent === undefined ? {} : { onEvent }),
    ...(raw.payments === undefined ? {} : { payments: raw.payments }),
    ...(source === undefined ? {} : { source }),
    ...(tools === undefined ? {} : { tools }),
  };
}

type PluginConfigureFn = (ctx: {
  dataDir: string;
  settings: Record<string, unknown>;
}) => void;

const isConfigureFn = (value: unknown): value is PluginConfigureFn =>
  typeof value === "function";

function assertDeclaredCapabilities(
  manifest: PluginManifest,
  plugin: LifePlugin
): void {
  if (manifest.capabilities === undefined) {
    return;
  }
  const allowed = new Set<PluginCapability>(manifest.capabilities);
  const attempted: PluginCapability[] = [];
  if (plugin.actions !== undefined) attempted.push("actions");
  if (plugin.onEvent !== undefined || manifest.events !== undefined) {
    attempted.push("events");
  }
  if (plugin.payments !== undefined) attempted.push("payments");
  if (plugin.source !== undefined) attempted.push("source");
  if (plugin.tools !== undefined) attempted.push("tools");
  const undeclared = attempted.filter((cap) => !allowed.has(cap));
  if (undeclared.length > 0) {
    throw new Error(
      `plugin "${manifest.id}" registers undeclared capability: ${undeclared.join(", ")}`
    );
  }
}

function registerLoadedPlugin(
  manifest: PluginManifest,
  plugin: LifePlugin,
  preparedTools: readonly RegisteredPluginTool[],
  preparedActions: readonly RegisteredPluginAction[],
  handle: { close: () => void } | undefined,
  dataRoot: string
): void {
  if (plugin.payments !== undefined) {
    registerPaymentsBackend(plugin.id, plugin.payments, plugin.name);
  }
  if (plugin.source !== undefined) {
    registerSource(descriptorOf(plugin.id, plugin.source));
  }
  for (const tool of preparedTools) {
    pluginTools.set(tool.name, tool);
  }
  for (const action of preparedActions) {
    pluginActions.set(action.name, action);
  }
  if (
    plugin.onEvent !== undefined &&
    manifest.events !== undefined &&
    manifest.events.length > 0
  ) {
    pluginEventListeners.set(plugin.id, {
      dataRoot,
      events: new Set(manifest.events),
      onEvent: plugin.onEvent,
      pluginId: plugin.id,
    });
  }
  if (handle !== undefined) {
    activeSubprocesses.add(handle);
    if (!exitHookRegistered) {
      exitHookRegistered = true;
      process.once("exit", closePlugins);
    }
  }
}

async function loadOnePlugin(dir: string, dirName: string): Promise<string> {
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
  const dataDir = join(LIFE_STATE_DIR, "plugin-data", manifest.id);
  const resolvedSettings = manifest.settings
    ? readPluginSettings(manifest.id, manifest.settings)
    : {};
  let handle: { close: () => void } | undefined;
  let raw: unknown;
  let configureFn: PluginConfigureFn | undefined;
  if (manifest.command !== undefined) {
    const created = await createSubprocessPlugin(
      manifest,
      realPluginDir,
      dataDir,
      resolvedSettings
    );
    handle = created.handle;
    raw = created.plugin;
  } else if (manifest.entry !== undefined) {
    const realEntry = realpathSync(resolve(realPluginDir, manifest.entry));
    const rel = pathInside(realPluginDir, realEntry);
    if (rel === null || rel === "") {
      throw new Error(`entry "${manifest.entry}" escapes plugin folder`);
    }
    const mod: unknown = await import(pathToFileURL(realEntry).href);
    raw = isObject(mod) ? (mod.default ?? mod.plugin) : undefined;
    if (isObject(mod) && isConfigureFn(mod.configure)) {
      configureFn = mod.configure;
    }
  }
  try {
    const plugin = asLifePlugin(raw, manifest.id);
    assertDeclaredCapabilities(manifest, plugin);
    const seenNames = new Set<string>();
    const preparedTools =
      plugin.tools === undefined
        ? []
        : preparePluginTools(plugin.id, plugin.tools, seenNames);
    const preparedActions =
      plugin.actions === undefined
        ? []
        : preparePluginActions(plugin.id, plugin.actions, seenNames);
    configureFn?.({ dataDir, settings: resolvedSettings });
    registerLoadedPlugin(
      manifest,
      plugin,
      preparedTools,
      preparedActions,
      handle,
      dirname(dataDir)
    );
    return plugin.id;
  } catch (error) {
    handle?.close();
    throw error;
  }
}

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
  let disabled: Set<string>;
  let pendingApproval: Set<string>;
  try {
    const state = readPluginState(dir);
    disabled = new Set(state.disabled);
    pendingApproval = new Set(Object.keys(state.pendingApproval ?? {}));
    const entries = readdirSync(dir, { withFileTypes: true }).toSorted((a, b) =>
      a.name.localeCompare(b.name)
    );
    dirs = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        const reason = "symlinked plugin folder is not allowed";
        log("plugins.skip", { dir: entry.name, reason });
        skipped.push({ dir: entry.name, reason });
      } else if (entry.isDirectory()) {
        dirs.push(entry.name);
      }
    }
  } catch (error) {
    const reason = reasonOf(error);
    log("plugins.skip", { dir, reason });
    return { loaded, skipped: [{ dir, reason }] };
  }

  for (const dirName of dirs) {
    if (pendingApproval.has(dirName)) {
      const reason = "pending approval";
      log("plugins.skip", { dir: dirName, reason });
      skipped.push({ dir: dirName, reason });
      continue;
    }
    if (disabled.has(dirName)) {
      const reason = "disabled";
      log("plugins.skip", { dir: dirName, reason });
      skipped.push({ dir: dirName, reason });
      continue;
    }
    try {
      const id = await loadOnePlugin(dir, dirName);
      loadedPluginIds.add(id);
      loaded.push(id);
    } catch (error) {
      const reason = reasonOf(error);
      log("plugins.skip", { dir: dirName, reason });
      skipped.push({ dir: dirName, reason });
    }
  }

  return { loaded, skipped };
}
