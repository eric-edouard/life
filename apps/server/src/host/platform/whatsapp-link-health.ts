import { rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { MIN, realTime } from "../../core/clock";
import { isThere, readJson, writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { MACHINE_DIR } from "../../core/platform";

export const WHATSAPP_LINK_HEALTH = join(
  LIFE_STATE_DIR,
  "whatsapp-link-health.json"
);

/** What he chose for the linked device, as the supervisor keeps it: `sync` while linked, `lost` once WhatsApp ended it. */
export const WHATSAPP_LINK_CHOICE = join(
  MACHINE_DIR,
  "whatsapp-link",
  "live.json"
);

export type LinkFailure = "down" | "down_stopped" | "signed_out";

const Failure = z.strictObject({
  at: z.number().int().positive(),
  state: z.enum(["down", "down_stopped", "signed_out"]),
});

/** The Windows supervisor owns this transient signal. Never serialize setup status or a QR code. */
export function publishLinkFailure(
  state: LinkFailure | undefined,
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
  if (state === "signed_out") {
    return {
      at,
      state,
      recovery:
        "Windows tray > Set up Life > Review setup (if shown) > WhatsApp > Link WhatsApp",
    };
  }
  return {
    at,
    state: "down" as const,
    recovery:
      state === "down"
        ? "Life retries automatically"
        : "Windows tray > Set up Life > Review setup (if shown) > WhatsApp",
  };
}

/** The linked device now: none while he has not linked it, paused it or unlinked it. A failure seen over a minute ago says nothing. */
export function readWhatsappLink({
  choice = WHATSAPP_LINK_CHOICE,
  health = WHATSAPP_LINK_HEALTH,
  now = realTime(),
} = {}): "down" | "linked" | "signed_out" | undefined {
  const chosen = readJson<string>(choice);
  if (chosen === "lost") {
    return "signed_out";
  }
  if (chosen !== "sync") {
    return undefined;
  }
  const failure = readLinkFailure(health);
  return failure !== undefined && now - failure.at < MIN
    ? failure.state
    : "linked";
}
