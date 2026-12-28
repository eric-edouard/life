import { existsSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { readJsonIfThere } from "../core/files";
import { oneAtATimeAcross } from "../core/lock";
import { LIFE_STATE_DIR } from "../core/paths";
import { PluginId } from "../core/plugin-id";

export const withPluginLock = <T>(dir: string, run: () => T) =>
  oneAtATimeAcross(join(dir, "state.lock"), 10)(() => Promise.try(run));

export const PendingApprovalSchema = z
  .object({
    installId: z.string().optional(),
    requestedAt: z.string().min(1),
    requestId: z.string().min(1),
  })
  .strict();

const PluginStateSchema = z
  .object({
    disabled: z.array(PluginId),
    installs: z.record(PluginId, z.string().min(1)).optional(),
    pendingApproval: z.record(PluginId, PendingApprovalSchema).optional(),
  })
  .strict();

export type PendingPluginApproval = z.infer<typeof PendingApprovalSchema>;
export type PluginState = z.infer<typeof PluginStateSchema>;

export function readPluginState(
  dir = join(LIFE_STATE_DIR, "plugins")
): PluginState {
  const raw = readJsonIfThere<unknown>(join(dir, "state.json"));
  return raw === undefined ? { disabled: [] } : PluginStateSchema.parse(raw);
}

/** The same check guards a request, a late result and a card crossing processes. */
export function assertPluginAuthority(
  id: string,
  installId?: string,
  dir = join(LIFE_STATE_DIR, "plugins")
) {
  const state = readPluginState(dir);
  if (
    !existsSync(join(dir, id)) ||
    state.disabled.includes(id) ||
    state.pendingApproval?.[id] ||
    state.installs?.[id] !== installId
  ) {
    throw new Error(`plugin "${id}" is disabled, pending or replaced`);
  }
}
