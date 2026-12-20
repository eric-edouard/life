import { statSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { MIN } from "../../core/clock";
import { readJson } from "../../core/files";

const MAX_STATUS_BYTES = 16 * 1024;
const MAX_NOTES = 2000;
const VERSION = z
  .string()
  .max(64)
  .regex(/^\d+\.\d+\.\d+$/u);
export const OFFER = z.uuidv4().lowercase();
const Status = z.strictObject({
  at: z.number().int().positive(),
  current: VERSION,
  deferred: z.boolean().optional(),
  notes: z.string().max(MAX_NOTES).optional(),
  offerId: OFFER.optional(),
  phase: z.enum([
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
  ]),
  platform: z.enum(["mac", "windows"]),
  target: VERSION.optional(),
});
/** Only a fresh publication by this machine's updater, never phone-supplied release metadata. */
export function readHostUpdateStatus(dir: string, now: number) {
  const file = join(dir, "status.json");
  const stat = statSync(file, { throwIfNoEntry: false });
  if (stat?.isFile() !== true || stat.size > MAX_STATUS_BYTES) return undefined;
  const parsed = Status.safeParse(readJson(file));
  if (!parsed.success) return undefined;
  const { at, ...status } = parsed.data;
  if (at > now || now - at >= MIN) return undefined;
  if (status.phase === "available") {
    if (
      status.offerId === undefined ||
      status.target === undefined ||
      status.target === status.current
    )
      return undefined;
  } else if (status.offerId !== undefined) return undefined;
  return { at, status };
}
