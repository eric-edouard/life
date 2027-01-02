import { dirname } from "node:path";

import { isObject } from "../core/settings-schema";
import type { LifePlugin, PluginManifest, PluginPillBlock } from "./contract";
import {
  buildSubprocessActions,
  buildSubprocessPayments,
  buildSubprocessSource,
  buildSubprocessTools,
} from "./plugin-adapters";
import { PluginProcess, type SubprocessHandle } from "./plugin-rpc-client";
import {
  buildPluginEnv,
  prepareRunDir,
  resolveCommand,
} from "./plugin-sandbox";
import { readPluginSecrets } from "./plugin-secrets";

export { trackWorkerChildren } from "./plugin-sandbox";

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Spawns an out-of-process stdio JSON-RPC plugin, runs `initialize`, and adapts its declared
 * capabilities (`actions`, `payments`, `source`, `tools`) to the `LifePlugin` contract.
 */
export async function createSubprocessPlugin(
  manifest: PluginManifest,
  realPluginDir: string,
  dataDir: string,
  settings: Record<string, unknown> = {},
  installId?: string,
  secrets = readPluginSecrets(manifest.id)
): Promise<{
  handle: SubprocessHandle & { readonly pillBlock: PluginPillBlock | null };
  plugin: LifePlugin;
}> {
  if (!manifest.command) throw new Error("This plugin has no command.");
  const resolvedCmd = resolveCommand(manifest.command, realPluginDir);
  // Run from an isolated temp copy so replacing or removing state/plugins/<id> never hits EBUSY on Windows.
  const { cmd, cwd, runDir } = prepareRunDir(
    manifest.id,
    realPluginDir,
    resolvedCmd
  );
  const env = buildPluginEnv(manifest, dataDir, secrets);
  const proc = new PluginProcess(
    manifest.id,
    cmd,
    cwd,
    dirname(realPluginDir),
    env,
    manifest.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    {
      dataDir: manifest.permissions?.dataDir === false ? null : dataDir,
      id: manifest.id,
      settings,
    },
    manifest.permissions,
    manifest.capabilities,
    dirname(dataDir),
    installId,
    runDir
  );

  try {
    const init = await proc.initialize();
    if (!isObject(init)) {
      throw new TypeError("plugin initialize must return an object");
    }
    if (init.id !== manifest.id) {
      throw new Error(
        `plugin initialize id "${String(init.id)}" does not match manifest id "${manifest.id}"`
      );
    }
    if (typeof init.name !== "string" || init.name.length === 0) {
      throw new TypeError("plugin initialize name must be a non-empty string");
    }

    const payments =
      init.payments === undefined
        ? undefined
        : buildSubprocessPayments(proc, init.payments);
    const actions =
      init.actions === undefined
        ? undefined
        : buildSubprocessActions(proc, init.actions);
    const source =
      init.source === undefined
        ? undefined
        : buildSubprocessSource(proc, init.source);
    const tools =
      init.tools === undefined
        ? undefined
        : buildSubprocessTools(proc, init.tools);

    const onEvent =
      manifest.events !== undefined && manifest.events.length > 0
        ? (event: Parameters<NonNullable<LifePlugin["onEvent"]>>[0]) =>
            proc.call("events.notify", event).then(() => undefined)
        : undefined;

    return {
      handle: proc,
      plugin: {
        ...(actions === undefined ? {} : { actions }),
        id: manifest.id,
        name: init.name,
        ...(onEvent === undefined ? {} : { onEvent }),
        ...(payments === undefined ? {} : { payments }),
        ...(source === undefined ? {} : { source }),
        ...(tools === undefined ? {} : { tools }),
      },
    };
  } catch (error) {
    proc.close();
    throw error;
  }
}
