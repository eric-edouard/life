import { Command } from "commander";

import { sliceWellFormedOf } from "../../core/clip-words";
import { clock, HOUR } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import { PluginId } from "../../core/plugin-id";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import type { PluginManifest } from "../../plugins/contract";
import { pluginCardOf } from "../../plugins/plugin-card-facts";
import {
  listPluginSecretNames,
  setPluginSecret,
  unsetPluginSecret,
} from "../../plugins/plugin-secrets";
import type { InstalledPluginInfo } from "../../plugins/plugin-state";
import {
  installPluginFromDir,
  listInstalledPlugins,
  removeInstalledPlugin,
  setPluginEnabled,
  setPluginPendingApproval,
} from "../../plugins/plugin-state";
import type { ExitSlot } from "./cli-output";
import { addSub, refusingCommand } from "./cli-output";

const APPROVAL_DEADLINE_MS = 24 * HOUR;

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
  capabilities: InstalledPluginInfo["capabilities"]
): string {
  return capabilities && capabilities.length > 0
    ? `  capabilities: [${capabilities.join(", ")}]`
    : "";
}

const writeLine = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

function clipOneLine(text: string, max: number): string {
  const flat = text.replaceAll(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${sliceWellFormedOf(flat, max - 1)}…`;
}

const MAX_APPROVAL_CONTEXT_CHARS = 1200;

function approvalContextOf(info: InstalledPluginInfo): string {
  const id = info.id ?? info.dir;
  const caps =
    info.capabilities && info.capabilities.length > 0
      ? info.capabilities.join(", ")
      : "none declared";
  const perms = info.permissions;
  const lines = [
    ...(info.chat
      ? [
          `Chat messages and any context you choose go to ${new URL(info.chat.url).host}.`,
        ]
      : []),
    ...(info.capabilities?.includes("live_voice") === true
      ? [
          "During a voice conversation, receives microphone audio, your recent Life messages and those that come meanwhile, Life's answers and the names a name you say sounds like.",
        ]
      : []),
    `Plugin: ${info.name ?? id} (${id})`,
    `Capabilities: ${caps}`,
    `Permissions: ${formatPermissions(perms)}`,
  ];
  const text = lines.join("\n");
  return text.length <= MAX_APPROVAL_CONTEXT_CHARS
    ? text
    : `${sliceWellFormedOf(text, MAX_APPROVAL_CONTEXT_CHARS - 1)}…`;
}

/** Builds the plain phone `Ask` card payload for approving a plugin install/enable. */
export function pluginApprovalAskOf(
  info: InstalledPluginInfo,
  verb: "enable" | "install",
  now: Date
) {
  const pluginId = PluginId.parse(info.id ?? info.dir);
  const label = info.name ?? pluginId;
  return {
    ask: clipOneLine(`Approve plugin ${pluginId} (${verb})`, 80),
    context: approvalContextOf(info),
    deadline: new Date(now.getTime() + APPROVAL_DEADLINE_MS).toISOString(),
    onSilence: null,
    options: [
      { id: "allow", label: verb === "install" ? "Add plugin" : "Turn on" },
      // Never "Not now": Life reads those words as Later, and hides a Later its own button gives.
      {
        icon: "no" as const,
        id: "deny",
        label: verb === "install" ? "Don’t add" : "Keep off",
      },
    ],
    push: "now" as const,
    question: `${clipOneLine(`${verb === "install" ? "Add" : "Turn on"} ${label}`, 119)}?`,
    recommended: "allow",
    title: clipOneLine(
      `${verb === "install" ? "Add" : "Turn on"} ${label}`,
      80
    ),
  };
}

async function requestPluginApproval(
  info: InstalledPluginInfo,
  verb: "enable" | "install"
): Promise<string> {
  const pluginId = PluginId.parse(info.id ?? info.dir);
  const now = clock();
  if (verb === "enable")
    info.installId = await setPluginEnabled(
      pluginId,
      false,
      undefined,
      info,
      true
    );
  const submitted = await submitOwnerRequest(
    OWNER_ASKER,
    pluginApprovalAskOf(info, verb, now),
    now,
    undefined,
    {
      plugin: pluginCardOf(
        info,
        pluginId,
        verb === "install" ? "add" : "turnOn"
      ),
    }
  );
  setPluginPendingApproval(
    pluginId,
    submitted.id,
    now.toISOString(),
    undefined,
    info.installId
  );
  return submitted.id;
}

function printPluginList(): number {
  const plugins = listInstalledPlugins();
  if (plugins.length === 0) {
    writeLine("No plugins installed.");
    return 0;
  }
  for (const plugin of plugins) {
    const state =
      plugin.pendingApproval === true
        ? `pending-approval${plugin.requestId === undefined ? "" : ` (${plugin.requestId})`}`
        : plugin.needsApproval === true
          ? "needs-approval"
          : plugin.enabled
            ? "enabled"
            : "disabled";
    if (plugin.error !== undefined) {
      writeLine(
        `${plugin.dir}  invalid  ${state}  error: ${plugin.error ?? "unknown"}`
      );
    } else {
      writeLine(
        `${plugin.id ?? plugin.dir}  ${state}${formatCapabilities(plugin.capabilities)}  permissions: ${formatPermissions(plugin.permissions)}`
      );
    }
  }
  return 0;
}

/** Builds `bun life plugin` (`list|status|install|enable|disable|remove|secret`). Zero options on `plugin` and `secret`. */
export function buildPluginCommand(slot: ExitSlot): Command {
  const cmd = new Command("plugin");
  addSub(cmd, "list", slot, printPluginList);
  addSub(cmd, "status", slot, printPluginList);
  addSub(
    cmd,
    "install <path>",
    slot,
    (sourcePath: string, opts: { force?: boolean; yes?: boolean }) =>
      refusingCommand(async () => {
        const directApprove = opts.yes === true;
        const info = installPluginFromDir(sourcePath, {
          enabled: directApprove,
          force: Boolean(opts.force),
        });
        if (directApprove) {
          writeLine(
            `installed ${info.id ?? info.dir}${formatCapabilities(info.capabilities)}  permissions: ${formatPermissions(info.permissions)}`
          );
          return 0;
        }
        const requestId = await requestPluginApproval(info, "install");
        writeLine(
          `installed ${info.id ?? info.dir} — pending approval (request ${requestId}) — answer it on your phone, or re-run with --yes`
        );
        return 0;
      }),
    { options: ["--force", "--yes"] }
  );
  addSub(
    cmd,
    "enable <id>",
    slot,
    (id: string, opts: { yes?: boolean }) =>
      refusingCommand(async () => {
        const pluginId = PluginId.parse(id);
        if (opts.yes === true) {
          await setPluginEnabled(pluginId, true);
          writeLine(`enabled ${pluginId}`);
          return 0;
        }
        const info = listInstalledPlugins().find(
          (p) => (p.id ?? p.dir) === pluginId
        );
        if (info === undefined) {
          throw new Error(`plugin "${pluginId}" is not installed`);
        }
        if (info.error !== undefined) {
          throw new Error(
            `plugin "${pluginId}" is invalid: ${info.error ?? "unknown"}`
          );
        }
        const requestId = await requestPluginApproval(info, "enable");
        writeLine(
          `pending approval (request ${requestId}) — answer it on your phone, or re-run with --yes`
        );
        return 0;
      }),
    { options: ["--yes"] }
  );
  addSub(cmd, "disable <id>", slot, (id: string) =>
    refusingCommand(async () => {
      await setPluginEnabled(id, false);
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
  const secretCmd = new Command("secret");
  addSub(
    secretCmd,
    "set <id> <key> [value]",
    slot,
    (
      id: string,
      key: string,
      value: string | undefined,
      opts: { stdin?: boolean }
    ) =>
      refusingCommand(async () => {
        let secretValue = value;
        if (opts.stdin === true) {
          secretValue = (await new Response(Bun.stdin.stream()).text()).replace(
            /\r?\n$/,
            ""
          );
        }
        if (secretValue === undefined) {
          throw new Error("provide a secret value or pass --stdin");
        }
        setPluginSecret(id, key, secretValue);
        writeLine(`set ${key} for ${id}`);
        return 0;
      }),
    { options: ["--stdin"] }
  );
  addSub(secretCmd, "unset <id> <key>", slot, (id: string, key: string) =>
    refusingCommand(() => {
      const removed = unsetPluginSecret(id, key);
      writeLine(
        removed
          ? `unset ${key} for ${id}`
          : `secret ${key} was not set for ${id}`
      );
      return 0;
    })
  );
  addSub(secretCmd, "list <id>", slot, (id: string) =>
    refusingCommand(() => {
      const names = listPluginSecretNames(id);
      if (names.length === 0) {
        writeLine(`No secrets set for ${id}.`);
      } else {
        for (const name of names) {
          writeLine(name);
        }
      }
      return 0;
    })
  );
  cmd.addCommand(secretCmd);
  return cmd;
}
