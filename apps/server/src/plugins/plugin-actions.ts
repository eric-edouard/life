import { randomBytes } from "node:crypto";
import { join } from "node:path";

import { z } from "zod";

import { clock, MIN } from "../core/clock";
import { readJsonIfThere, writeJson } from "../core/files";
import { newId } from "../core/hash";
import { LIFE_STATE_DIR } from "../core/paths";
import { PluginId } from "../core/plugin-id";
import { notDone } from "../core/refused";
import type { PluginActionProposal, PluginToolAnswer } from "./contract";
import { withPluginLock, assertPluginAuthority } from "./plugin-authority";

export const PLUGIN_ACTION_PROPOSAL_ID_RE = /^pp_[0-9a-f]{24}$/;

const PROPOSAL_TTL_MS = 30 * MIN;
const MAX_PROPOSALS = 100;

interface CachedPluginActionProposal extends PluginActionProposalEntry {
  mintedAt: number;
}
export interface PluginActionProposalEntry {
  installId?: string;
  actionName: string;
  payload: Record<string, unknown>;
  pluginId: PluginId;
  proposal: PluginActionProposal;
}

const PendingPluginActionSchema = z
  .object({
    actionName: z.string().min(1).max(80),
    installId: z.string().optional(),
    payload: z.record(z.string(), z.unknown()),
    pluginId: PluginId,
    requestedAt: z.string().min(1),
  })
  .strict();

const PendingPluginActionsMapSchema = z.record(
  z.string().min(1),
  PendingPluginActionSchema
);

export type PendingPluginAction = z.infer<typeof PendingPluginActionSchema>;

export type SettlePluginActionResult =
  | {
      actionName: string;
      executed: true;
      pluginId: PluginId;
      result: PluginToolAnswer;
    }
  | {
      actionName: string;
      executed: false;
      pluginId: PluginId;
    };

type PluginActionExecutor = (
  pluginId: PluginId,
  actionName: string,
  payload: Record<string, unknown>,
  installId?: string
) => Promise<PluginToolAnswer>;

const proposals = new Map<string, CachedPluginActionProposal>();
let actionExecutor: PluginActionExecutor | null = null;

const defaultPluginsDir = (): string => join(LIFE_STATE_DIR, "plugins");
const pendingActionsPathOf = (dir: string): string =>
  join(dir, "pending-actions.json");

/** Registers the loader's action executor without creating a module cycle. */
export function setPluginActionExecutor(executor: PluginActionExecutor): void {
  actionExecutor = executor;
}

function pruneExpiredProposals(nowMs: number): void {
  for (const [id, entry] of proposals) {
    if (nowMs - entry.mintedAt > PROPOSAL_TTL_MS) {
      proposals.delete(id);
    }
  }
}

/** Mints a single-use opaque proposal token (`pp_<24 hex>`) cached in memory for 30 minutes. */
export function mintPluginActionProposal(
  entry: PluginActionProposalEntry
): string {
  const nowMs = clock().getTime();
  pruneExpiredProposals(nowMs);
  while (proposals.size >= MAX_PROPOSALS) {
    const oldest = proposals.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    proposals.delete(oldest);
  }
  const proposalId = `pp_${randomBytes(12).toString("hex")}`;
  proposals.set(proposalId, {
    ...entry,
    mintedAt: nowMs,
  });
  return proposalId;
}

/** Validates, deletes (single-use), and returns a minted proposal entry, or throws `Not done`. */
export function consumePluginActionProposal(
  proposalId: string
): PluginActionProposalEntry {
  if (!PLUGIN_ACTION_PROPOSAL_ID_RE.test(proposalId)) {
    throw notDone("unknown or expired plugin action proposal");
  }
  const entry = proposals.get(proposalId);
  proposals.delete(proposalId);
  if (
    entry === undefined ||
    clock().getTime() - entry.mintedAt > PROPOSAL_TTL_MS
  ) {
    throw notDone("unknown or expired plugin action proposal");
  }
  return {
    actionName: entry.actionName,
    installId: entry.installId,
    payload: entry.payload,
    pluginId: entry.pluginId,
    proposal: entry.proposal,
  };
}

/** Clears all in-memory minted proposal tokens (called on plugin shutdown / test cleanup). */
export function clearPluginActionProposals(pluginId?: string): void {
  for (const [key, value] of proposals)
    if (pluginId === undefined || value.pluginId === pluginId)
      proposals.delete(key);
}

function readPendingPluginActions(
  dir: string
): Record<string, PendingPluginAction> {
  const raw = readJsonIfThere<unknown>(pendingActionsPathOf(dir));
  if (raw === undefined) {
    return {};
  }
  return PendingPluginActionsMapSchema.parse(raw);
}

function writePendingPluginActions(
  dir: string,
  entries: Readonly<Record<string, PendingPluginAction>>
): void {
  const sorted = Object.entries(entries).toSorted(([a], [b]) =>
    a.localeCompare(b)
  );
  writeJson(pendingActionsPathOf(dir), Object.fromEntries(sorted));
}

/** Persists a card-bound pending plugin action atomically in `<dir>/pending-actions.json`. */
export async function registerPendingPluginAction(
  requestId: string,
  entry: PendingPluginAction,
  dir = defaultPluginsDir()
): Promise<void> {
  const validated = PendingPluginActionSchema.parse(entry);
  await withPluginLock(dir, () => {
    if (entry.installId === undefined)
      throw new Error(
        "Enable this plugin to give its actions an installation id."
      );
    assertPluginAuthority(entry.pluginId, entry.installId, dir);
    const current = readPendingPluginActions(dir);
    writePendingPluginActions(dir, { ...current, [requestId]: validated });
  });
}

/** Reserve the id and persist the action before any other process can answer the card. */
export async function submitPluginAction<T extends Record<string, unknown>>(
  entry: PendingPluginAction,
  publish: (id: string) => Promise<T>
): Promise<T> {
  const id = newId("dec");
  await registerPendingPluginAction(id, entry);
  assertPluginAuthority(entry.pluginId, entry.installId);
  // A throw may come after the card was stored (a receipt that failed): the action stays, or his approval would run
  // nothing. An id no card ever took is never answered.
  const result = await publish(id);
  if (result.id !== id) {
    await settlePluginAction(id, []);
  }
  assertPluginAuthority(entry.pluginId, entry.installId);
  return result;
}

/** Removes all pending plugin actions belonging to `pluginId` (called when a plugin is removed). */
export function purgePendingPluginActions(
  pluginId: PluginId,
  dir = defaultPluginsDir()
): void {
  const raw = readJsonIfThere<unknown>(pendingActionsPathOf(dir));
  if (raw === undefined) {
    return;
  }
  const current = PendingPluginActionsMapSchema.parse(raw);
  const remaining = Object.fromEntries(
    Object.entries(current).filter(([, entry]) => entry.pluginId !== pluginId)
  );
  if (Object.keys(remaining).length !== Object.keys(current).length) {
    writePendingPluginActions(dir, remaining);
  }
}

/** Whether `requestId` is a card-bound pending plugin action waiting for owner confirmation. */
export function isPendingPluginAction(
  requestId: string,
  dir = defaultPluginsDir()
): boolean {
  return Object.hasOwn(readPendingPluginActions(dir), requestId);
}

/**
 * Settles a card-bound pending plugin action strictly once on owner answer.
 * Deletes the persisted entry before executing so a failed or repeated call never retries.
 */
export async function settlePluginAction(
  requestId: string,
  chosenOptions: readonly string[],
  dir = defaultPluginsDir()
): Promise<SettlePluginActionResult | null> {
  if (!Object.hasOwn(readPendingPluginActions(dir), requestId)) return null;
  const entry = await withPluginLock(dir, () => {
    const current = readPendingPluginActions(dir);
    const entry = current[requestId];
    if (entry === undefined) {
      return null;
    }
    const remaining = Object.fromEntries(
      Object.entries(current).filter(([id]) => id !== requestId)
    );
    // Delete atomically before execution so a plugin error or duplicate tap never retries.
    writePendingPluginActions(dir, remaining);
    return entry;
  });
  if (!entry) return null;
  if (entry.installId === undefined)
    throw new Error(
      "This action has no matching plugin installation. Request it again."
    );

  if (!chosenOptions.includes("allow")) {
    return {
      actionName: entry.actionName,
      executed: false,
      pluginId: entry.pluginId,
    };
  }
  if (actionExecutor === null) {
    throw new Error(
      `plugin action "${entry.pluginId}/${entry.actionName}" is not loaded`
    );
  }
  const result = await actionExecutor(
    entry.pluginId,
    entry.actionName,
    entry.payload,
    entry.installId
  );
  return {
    actionName: entry.actionName,
    executed: true,
    pluginId: entry.pluginId,
    result,
  };
}
