import { Command } from "commander";

import type { PluginManifest } from "../../plugins/contract";
import {
  installPluginFromDir,
  listInstalledPlugins,
  removeInstalledPlugin,
  setPluginEnabled,
} from "../../plugins/plugin-state";
import type { ExitSlot } from "./cli-output";
import { addSub, refusingCommand } from "./cli-output";

function formatPermissions(permissions: PluginManifest["permissions"]): string {
  if (!permissions) {
    return "none";
  }
  const parts: string[] = [];
  if (permissions.dataDir !== undefined) {
    parts.push(`dataDir=${String(permissions.dataDir)}`);
  }
  if (permissions.memoryRead && permissions.memoryRead.length > 0) {
    parts.push(`memoryRead=[${permissions.memoryRead.join(", ")}]`);
  }
  if (permissions.network && permissions.network.length > 0) {
    parts.push(`network=[${permissions.network.join(", ")}]`);
  }
  if (permissions.secrets && permissions.secrets.length > 0) {
    parts.push(`secrets=[${permissions.secrets.join(", ")}]`);
  }
  return parts.length > 0 ? parts.join(", ") : "none";
}

function formatCapabilities(
  capabilities: PluginManifest["capabilities"]
): string {
  return capabilities && capabilities.length > 0
    ? `  capabilities: [${capabilities.join(", ")}]`
    : "";
}

const writeLine = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

function printPluginList(): number {
  const plugins = listInstalledPlugins();
  if (plugins.length === 0) {
    writeLine("No plugins installed.");
    return 0;
  }
  for (const plugin of plugins) {
    const state = plugin.enabled ? "enabled" : "disabled";
    if (plugin.mode === "invalid") {
      writeLine(
        `${plugin.dir}  invalid  ${state}  error: ${plugin.error ?? "unknown"}`
      );
    } else {
      writeLine(
        `${plugin.id ?? plugin.dir}  ${plugin.mode}  ${state}${formatCapabilities(plugin.capabilities)}  permissions: ${formatPermissions(plugin.permissions)}`
      );
    }
  }
  return 0;
}

/** Builds `bun life plugin` (`list|status|install|enable|disable|remove`). Zero options on `plugin` itself. */
export function buildPluginCommand(slot: ExitSlot): Command {
  const cmd = new Command("plugin");
  addSub(cmd, "list", slot, printPluginList);
  addSub(cmd, "status", slot, printPluginList);
  addSub(
    cmd,
    "install <path>",
    slot,
    (sourcePath: string, opts: { force?: boolean }) =>
      refusingCommand(() => {
        const info = installPluginFromDir(sourcePath, {
          force: Boolean(opts.force),
        });
        writeLine(
          `installed ${info.id ?? info.dir} (${info.mode})${formatCapabilities(info.capabilities)}  permissions: ${formatPermissions(info.permissions)}`
        );
        return 0;
      }),
    { options: ["--force"] }
  );
  addSub(cmd, "enable <id>", slot, (id: string) =>
    refusingCommand(() => {
      setPluginEnabled(id, true);
      writeLine(`enabled ${id}`);
      return 0;
    })
  );
  addSub(cmd, "disable <id>", slot, (id: string) =>
    refusingCommand(() => {
      setPluginEnabled(id, false);
      writeLine(`disabled ${id}`);
      return 0;
    })
  );
  addSub(
    cmd,
    "remove <id>",
    slot,
    (id: string, opts: { purgeData?: boolean }) =>
      refusingCommand(() => {
        const purgeData = opts.purgeData === true;
        const removed = removeInstalledPlugin(id, { purgeData });
        if (!removed) {
          throw new Error(`plugin "${id}" is not installed`);
        }
        writeLine(`removed ${id}${purgeData ? " (data purged)" : ""}`);
        return 0;
      }),
    { options: ["--purge-data"] }
  );
  return cmd;
}
