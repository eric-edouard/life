import type { Push } from "@life/push-relay/push";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { notifyPhone } from "../../phone-push/voice-server-push";

// Best-effort zero-PII push sent before parking a computer for a host move.
// Privacy: sends only `{ kind: "hostMove.started" }` through Life's push path (no names, hostnames, paths, or secrets;
// off when no phone is paired or phone notifications are disabled; SECURITY.md "What leaves the Mac").

export const HOST_MOVE_STARTED_PUSH = {
  kind: "hostMove.started",
} as const satisfies Push;

/**
 * Notifies paired phones that this computer is being moved, using an opaque zero-PII event kind.
 * Never throws or blocks a move if the voice server or push relay is unreachable.
 */
export async function notifyPhoneHostMoving(
  push: typeof notifyPhone = notifyPhone
): Promise<boolean> {
  try {
    const sent = await push(HOST_MOVE_STARTED_PUSH);
    log("voice.write", { phase: "host-move-started", sent });
    return sent;
  } catch (error: unknown) {
    log("voice.write", {
      ...errorOf(error),
      phase: "host-move-started-failed",
    });
    return false;
  }
}
