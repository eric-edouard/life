import { rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { realTime } from "../../core/clock";
import { isThere, readJson, writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";

export const WHATSAPP_LINK_HEALTH = join(
  LIFE_STATE_DIR,
  "whatsapp-link-health.json"
);

const Failure = z.strictObject({
  at: z.number().int().positive(),
  state: z.enum(["down", "signed_out"]),
});

/** The Windows supervisor owns this transient signal. Never serialize setup status or a QR code. */
export function publishLinkFailure(
  state: "down" | "signed_out" | undefined,
  file = WHATSAPP_LINK_HEALTH,
  at = realTime()
) {
  try {
    if (state) {
      writeJson(file, { at, state });
    } else if (isThere(file)) {
      rmSync(file);
    }
  } catch {
    // An old observation expires on its own. Never interrupt the supervisor.
  }
}

export function readLinkFailure(file: string) {
  const result = Failure.safeParse(readJson(file));
  if (!result.success) {
    return undefined;
  }
  const { at, state } = result.data;
  const recovery =
    state === "signed_out"
      ? "Windows tray > Set up Life > Review setup (if shown) > WhatsApp > Link WhatsApp"
      : "Life retries automatically";
  return { at, state, recovery };
}
