import { lstatSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { MIN, realTime } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { isUpdateChecksAllowed } from "../health/update-checks-policy";

const MAX_STATUS_BYTES = 16 * 1024;
const MAX_NOTES = 2000;
const VERSION = z
  .string()
  .max(64)
  .regex(/^\d+\.\d+\.\d+$/u);
export const OFFER = z.uuidv4().lowercase();
export const HOST_UPDATE_CAPABILITIES = [
  "cancel",
  "check",
  "retry",
  "skip",
] as const;
/** Closed `HostUpdate.Phase` enum decoded by shipped iOS clients: never add values here (use optional refinement fields). */
export const HOST_UPDATE_PHASES = [
  "current",
  "available",
  "desktop",
  "downloading",
  "waiting",
  "installing",
  "checking",
  "updated",
  "rolledBack",
  "failed",
  "manual",
] as const;
const RECOVERABLE_PHASES = new Set<string>(["failed", "rolledBack", "manual"]);
const Progress = z.strictObject({
  completed: z.number().int().nonnegative(),
  total: z.number().int().positive().optional(),
  unit: z.enum(["bytes", "steps"]),
});
const Status = z.strictObject({
  at: z.number().int().positive(),
  attemptId: OFFER.optional(),
  capabilities: z.array(z.enum(HOST_UPDATE_CAPABILITIES)).max(8).optional(),
  current: VERSION,
  dataState: z.string().max(64).optional(),
  deferred: z.boolean().optional(),
  lastCheckedAt: z.number().int().positive().optional(),
  notes: z.string().max(MAX_NOTES).optional(),
  offerId: OFFER.optional(),
  phase: z.enum(HOST_UPDATE_PHASES),
  platform: z.enum(["mac", "windows"]),
  progress: Progress.optional(),
  reason: z.string().max(64).optional(),
  recoveryOfferId: OFFER.optional(),
  requiredBytes: z.number().int().positive().optional(),
  stage: z.string().max(64).optional(),
  stageAt: z.number().int().positive().optional(),
  startedAt: z.number().int().positive().optional(),
  target: VERSION.optional(),
});
export type HostUpdateStatus = Omit<z.infer<typeof Status>, "at">;
/** Only a fresh publication by this machine's updater, never phone-supplied release metadata. */
export function readHostUpdateStatus(dir: string, now: number) {
  const file = join(dir, "status.json");
  const stat = statSync(file, { throwIfNoEntry: false });
  if (stat?.isFile() !== true || stat.size > MAX_STATUS_BYTES) {
    return undefined;
  }
  const parsed = Status.safeParse(readJson(file));
  if (!parsed.success) {
    return undefined;
  }
  const { at, ...status } = parsed.data;
  if (at > now || now - at >= MIN) {
    return undefined;
  }
  if (status.phase === "available") {
    if (
      status.offerId === undefined ||
      status.target === undefined ||
      status.target === status.current
    ) {
      return undefined;
    }
  } else if (status.offerId !== undefined) {
    return undefined;
  }
  if (
    status.recoveryOfferId !== undefined &&
    !RECOVERABLE_PHASES.has(status.phase)
  ) {
    return undefined;
  }
  return { at, status };
}

// A single local timestamp coalesces requests. The updater alone owns offers and decisions.
const folder = join(LIFE_STATE_DIR, "host-update");
export function requestHostUpdate(
  dir = folder,
  now = realTime(),
  enabled = isUpdateChecksAllowed()
) {
  if (!enabled) {
    return { error: "Update checks are turned off on this computer." };
  }
  const current = readHostUpdateStatus(dir, now)?.status;
  if (!current) {
    return { error: "The installed updater is not responding." };
  }
  if (current.phase === "manual") {
    return { error: "Recovery needs attention on this computer." };
  }
  if (
    ![
      "current",
      "desktop",
      "available",
      "updated",
      "rolledBack",
      "failed",
    ].includes(current.phase)
  ) {
    return { error: "An update is already in progress." };
  }
  writeJson(join(dir, "check.json"), now);
  // A Mac offers a version it put back only at the computer (`isSuppressed`).
  const isAtComputer =
    current.phase === "desktop" ||
    (current.platform === "mac" && current.phase === "rolledBack");
  return {
    state: "check_queued",
    confirmOn: isAtComputer ? "computer" : "phone or computer",
  };
}

export function takeHostUpdateCheck(dir = folder, now = realTime()) {
  const file = join(dir, "check.json");
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat?.isFile() !== true) {
    return false;
  }
  const at = stat.size <= 32 ? readJson(file) : undefined;
  unlinkSync(file);
  return (
    typeof at === "number" &&
    Number.isSafeInteger(at) &&
    at <= now &&
    now - at < MIN
  );
}
