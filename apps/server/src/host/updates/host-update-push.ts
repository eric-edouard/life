import { join } from "node:path";

import { z } from "zod";

import { HOUR, realTime } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { hostUpdateDirOf } from "../../core/host-update-dir";
import { LIFE_STATE_DIR } from "../../core/paths";
import { isOnlyWhatHeAsks } from "../../core/settings";
import { notifyPhone } from "../../phone-push/voice-server-push";
import { hasPairedPhone } from "../connector/oauth-store";
import { isUpdateChecksAllowed } from "../health/update-checks-policy";
import { readHostUpdateStatus } from "./host-update-status";

// Tells his phone once per version that a new Life for this computer is ready. It reads what the installed updater
// already found (`status.json`), never a feed of its own, and the push names no version (SECURITY.md, "What leaves the Mac").

const Announced = z.strictObject({
  at: z.number().int(),
  sent: z.boolean(),
  target: z.string(),
});

const local = {
  announced: join(LIFE_STATE_DIR, "watch", "host-update-push.json"),
  dir: hostUpdateDirOf(),
  isEnabled: () => isUpdateChecksAllowed(),
  isPaired: () => hasPairedPhone(),
  now: realTime,
  push: () => notifyPhone({ kind: "hostUpdate.available" }),
};

/** Pushes when an update waits on him and this version was not announced; a refused push is tried again an hour later. Never under his Only what I ask: the offer stays in his app, and is announced once he leaves it. */
export async function announceHostUpdate(host = local): Promise<boolean> {
  if (isOnlyWhatHeAsks() || !host.isEnabled() || !host.isPaired()) {
    return false;
  }
  const now = host.now();
  const status = readHostUpdateStatus(host.dir, now)?.status;
  if (
    status?.target === undefined ||
    status.target === status.current ||
    status.deferred === true ||
    !["available", "desktop"].includes(status.phase)
  ) {
    return false;
  }
  const last = Announced.safeParse(readJson(host.announced)).data;
  if (last?.target === status.target && (last.sent || now - last.at < HOUR)) {
    return false;
  }
  const sent = await host.push();
  writeJson(host.announced, { at: now, sent, target: status.target });
  return sent;
}
