import {
  lstatSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { log } from "../core/log";
import { LIFE_STATE_DIR } from "../core/paths";
import type { PluginId } from "../core/plugin-id";
import { registerSource } from "../memory/units/sources";
import {
  registerPaymentsBackend,
  unregisterPaymentsBackend,
} from "../payments/backend";
import { SourceEvent } from "../records/source";
import type { Descriptor, Holding, Newest } from "../sources/shared/contract";
import type {
  LifePlugin,
  PluginAction,
  PluginActionProposal,
  PluginCapability,
  PluginPillBlock,
  PluginDomainEvent,
  PluginDomainEventType,
  PluginSource,
  PluginTool,
  PluginToolAnswer,
} from "./contract";
import {
  HoldingSchema,
  NewestSchema,
  PluginManifest,
  parsePluginToolAnswer,
  pluginManifestErrorOf,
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
import { readPluginSecrets } from "./plugin-secrets";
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
  installId?: string;
  actionName: string;
  description: string;
  execute?: (payload: Record<string, unknown>) => Promise<PluginToolAnswer>;
  input: z.ZodObject;
  name: string;
  pluginId: PluginId;
  propose: (args: Record<string, unknown>) => Promise<PluginActionProposal>;
}

interface RegisteredPluginEventListener {
  events: ReadonlySet<PluginDomainEventType>;
  onEvent: (event: PluginDomainEvent) => Promise<void>;
  pluginId: PluginId;
}

const EMPTY_TOOL_INPUT = z.object({}).strict();
interface LoadedPlugin {
  readonly pillBlock: PluginPillBlock | null;
  inputs: string;
  close: () => void;
  isClosed: () => boolean;
  available: () => boolean;
  wakePill: () => Promise<void>;
}
const active = new Map<string, LoadedPlugin>();
/** Never call a plugin from a status read. Recheck installation authority before showing cached data. */
export function readPluginPillBlocks() {
  const blocks: (PluginPillBlock & { pluginId: string })[] = [];
  for (const [pluginId, plugin] of active) {
    const block = plugin.pillBlock;
    if (block && plugin.available()) blocks.push({ ...block, pluginId });
    if (blocks.length === 3) break;
  }
  return blocks;
}

const failures = new Map<
  string,
  { inputs: string; retryAt: number; delay: number }
>();
let timer: ReturnType<typeof setInterval> | undefined;
let generation = 0;
let running: Promise<PluginLoadResult> | undefined;
const pluginTools = new Map<string, RegisteredPluginTool>();
const pluginActions = new Map<string, RegisteredPluginAction>();
const pluginEventListeners = new Map<PluginId, RegisteredPluginEventListener>();

let exitHookRegistered = false;

/** The plugins that started in this process. */
export const readLoadedPluginIds = (): readonly string[] => [...active.keys()];

/** Registered read-only MCP tools contributed by loaded plugins. */
export const registeredPluginTools = (): readonly RegisteredPluginTool[] =>
  [...pluginTools.values()].filter(
    (item) => active.get(item.pluginId)?.available() === true
  );

/** Registered read-only card-draft action proposals contributed by loaded plugins. */
export const registeredPluginActions = (): readonly RegisteredPluginAction[] =>
  [...pluginActions.values()].filter(
    (item) => active.get(item.pluginId)?.available() === true
  );

/** Executes a loaded plugin action by plugin id and raw or namespaced action name. */
export async function executeRegisteredPluginAction(
  pluginId: PluginId,
  actionName: string,
  payload: Record<string, unknown>,
  installId?: string
): Promise<PluginToolAnswer> {
  const action = [...pluginActions.values()].find(
    (entry) =>
      entry.pluginId === pluginId &&
      installId !== undefined &&
      entry.installId === installId &&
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
      const allowed = readPluginAllowedChats(listener.pluginId, opts?.dataRoot);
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
  generation++;
  clearInterval(timer);
  timer = undefined;
  running = undefined;
  for (const plugin of active.values()) plugin.close();
  active.clear();
  failures.clear();
  clearPluginActionProposals();
  clearPluginSubmitCardRateLimits();
}

interface PluginLoadResult {
  loaded: string[];
  skipped: { dir: string; reason: string }[];
}

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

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

export function assertDeclaredCapabilities(
  manifest: PluginManifest,
  plugin: LifePlugin
): void {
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
  installId: string | undefined,
  available: () => boolean,
  undo: (() => void)[]
): void {
  assertDeclaredCapabilities(manifest, plugin);
  const seen = new Set<string>();
  const preparedTools = preparePluginTools(plugin.id, plugin.tools ?? [], seen);
  const preparedActions = preparePluginActions(
    plugin.id,
    plugin.actions ?? [],
    seen
  );
  if (plugin.payments !== undefined) {
    registerPaymentsBackend(plugin.id, plugin.payments, plugin.name, available);
    undo.push(() => unregisterPaymentsBackend(plugin.id));
  }
  if (plugin.source !== undefined) {
    undo.push(registerSource(descriptorOf(plugin.id, plugin.source)));
  }
  for (const tool of preparedTools) {
    pluginTools.set(tool.name, tool);
    undo.push(() => {
      pluginTools.delete(tool.name);
    });
  }
  if (installId !== undefined)
    for (const action of preparedActions) {
      pluginActions.set(action.name, { ...action, installId });
      undo.push(() => {
        pluginActions.delete(action.name);
      });
    }
  if (
    plugin.onEvent !== undefined &&
    manifest.events !== undefined &&
    manifest.events.length > 0
  ) {
    pluginEventListeners.set(plugin.id, {
      events: new Set(manifest.events),
      onEvent: plugin.onEvent,
      pluginId: plugin.id,
    });
  }
  undo.push(
    () => {
      pluginEventListeners.delete(plugin.id);
    },
    () => clearPluginActionProposals(plugin.id)
  );
}

const defaultDir = join(LIFE_STATE_DIR, "plugins");

interface LoadPluginsOptions {
  capabilities?: readonly PluginCapability[];
  dir?: string;
}

function resolveLoadOptions(
  dirOrOptions?: string | LoadPluginsOptions,
  extra?: Pick<LoadPluginsOptions, "capabilities">
): { capabilities: ReadonlySet<PluginCapability> | null; dir: string } {
  const dir =
    typeof dirOrOptions === "string"
      ? dirOrOptions
      : (dirOrOptions?.dir ?? defaultDir);
  const rawCaps =
    typeof dirOrOptions === "string"
      ? extra?.capabilities
      : dirOrOptions?.capabilities;
  return {
    capabilities: rawCaps ? new Set(rawCaps) : null,
    dir,
  };
}

async function reconcile(
  dir: string,
  epoch: number,
  capabilities: ReadonlySet<PluginCapability> | null
): Promise<PluginLoadResult> {
  const result: PluginLoadResult = { loaded: [], skipped: [] };
  const skip = (id: string, reason: string, inputs: string) => {
    result.skipped.push({ dir: id, reason });
    const previous = failures.get(id);
    const repeated = previous?.inputs === inputs;
    if (!repeated) log("plugins.skip", { dir: id, reason });
    const delay = repeated ? Math.min(previous.delay * 2, 15000) : 1000;
    failures.set(id, { inputs, delay, retryAt: performance.now() + delay });
  };
  const drop = (id: string) => {
    active.get(id)?.close();
    active.delete(id);
  };
  let state: ReturnType<typeof readPluginState>;
  let folders: string[];
  try {
    state = readPluginState(dir);
    folders = existsSync(dir)
      ? readdirSync(dir, { withFileTypes: true })
          .filter(
            (e) =>
              !e.name.startsWith(".") && (e.isDirectory() || e.isSymbolicLink())
          )
          .map((e) => e.name)
          .sort()
      : [];
    failures.delete(dir);
  } catch (error) {
    for (const id of active.keys()) drop(id);
    skip(dir, reasonOf(error), "unreadable");
    return result;
  }
  for (const id of [...active.keys(), ...failures.keys()]) {
    if (!folders.includes(id)) {
      drop(id);
      failures.delete(id);
    }
  }
  for (const id of folders) {
    const installId = state.installs?.[id];
    if (installId === undefined) {
      drop(id);
      skip(id, "not approved", "not approved");
      continue;
    }
    if (state.pendingApproval?.[id] || state.disabled.includes(id)) {
      drop(id);
      const reason = state.pendingApproval?.[id]
        ? "pending approval"
        : "disabled";
      skip(id, reason, reason);
      continue;
    }
    let inputs = JSON.stringify([installId]);
    const undo: (() => void)[] = [];
    const close = () => {
      for (const remove of undo.toReversed()) remove();
      undo.length = 0;
    };
    try {
      const path = join(dir, id);
      if (lstatSync(path).isSymbolicLink())
        throw new Error("symlinked plugin folder is not allowed");
      const manifest = PluginManifest.parse(
        JSON.parse(readFileSync(join(path, "plugin.json"), "utf8"))
      );
      if (manifest.id !== id)
        throw new Error(
          `manifest id "${manifest.id}" does not match folder "${id}"`
        );
      if (
        capabilities !== null &&
        !manifest.capabilities.some((cap) => capabilities.has(cap))
      ) {
        drop(id);
        continue;
      }
      if (!manifest.command) {
        drop(id);
        result.loaded.push(id);
        continue;
      }
      const settings = readPluginSettings(id, manifest.settings ?? []);
      const secrets = readPluginSecrets(id);
      inputs = JSON.stringify([installId, settings, secrets]);
      const prior = active.get(id);
      if (prior?.inputs === inputs && !prior.isClosed()) {
        await prior.wakePill();
        result.loaded.push(id);
        continue;
      }
      drop(id);
      const failure = failures.get(id);
      if (failure?.inputs === inputs && performance.now() < failure.retryAt)
        continue;
      const { handle, plugin } = await createSubprocessPlugin(
        manifest,
        realpathSync(path),
        join(LIFE_STATE_DIR, "plugin-data", id),
        settings,
        installId,
        secrets
      );
      undo.push(() => handle.close());
      if (epoch !== generation) {
        close();
        break;
      }
      handle.checkAuthority();
      const available = () => {
        try {
          handle.checkAuthority();
          return true;
        } catch {
          return false;
        }
      };
      registerLoadedPlugin(manifest, plugin, installId, available, undo);
      active.set(id, {
        get pillBlock() {
          return handle.pillBlock;
        },
        inputs,
        close,
        available,
        isClosed: () => handle.isClosed(),
        wakePill: () => handle.wakePill(),
      });
      failures.delete(id);
      result.loaded.push(id);
    } catch (error) {
      close();
      if (epoch !== generation) break;
      drop(id);
      skip(id, pluginManifestErrorOf(error), inputs);
    }
  }
  return result;
}

export function reconcilePlugins(
  dirOrOptions?: string | LoadPluginsOptions,
  extra?: Pick<LoadPluginsOptions, "capabilities">
): Promise<PluginLoadResult> {
  if (!running) {
    const epoch = generation;
    const { capabilities, dir } = resolveLoadOptions(dirOrOptions, extra);
    running = reconcile(dir, epoch, capabilities).finally(() => {
      if (epoch === generation) running = undefined;
    });
  }
  return running;
}

/** Start the same refresh loop in the host and each search worker. */
export function loadPlugins(
  dirOrOptions?: string | LoadPluginsOptions,
  extra?: Pick<LoadPluginsOptions, "capabilities">
): Promise<PluginLoadResult> {
  if (!exitHookRegistered) {
    exitHookRegistered = true;
    process.once("exit", closePlugins);
  }
  const { capabilities, dir } = resolveLoadOptions(dirOrOptions, extra);
  const options: LoadPluginsOptions = {
    ...(capabilities ? { capabilities: [...capabilities] } : {}),
    dir,
  };
  timer ??= setInterval(() => {
    void reconcilePlugins(options);
  }, 3000).unref();
  return reconcilePlugins(options);
}
