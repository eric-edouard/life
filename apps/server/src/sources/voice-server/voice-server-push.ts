import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Push } from "@life/push-relay/push";
import { clock } from "../../core/clock";
import { readJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { writePrivate } from "../../core/secret";
import { voiceServerMissing, writeVoiceServer } from "./voice-server-call";

/** Since when his phone gets none of Life's pushes, and why (the voice server's `reason`): none while one reaches it. */
export interface PhonePushFailing {
  reason: string;
  since: string;
}

const PHONE_PUSH_FAILING = join(LIFE_STATE_DIR, "phone-push-failing.json");

/** Whether his phone gets Life's pushes, as the last push found: the fix ask's read (`fixesOf`). */
export const readPhonePushFailing = () =>
  readJson<PhonePushFailing>(PHONE_PUSH_FAILING);

/** One push's outcome kept: a failure keeps its first `since`, a push that reached the phone clears it. */
function recordPhonePush(answer: { reason?: string; sent?: boolean }) {
  if (answer.sent !== false) {
    rmSync(PHONE_PUSH_FAILING, { force: true });
    return;
  }
  const since = readPhonePushFailing()?.since ?? clock().toISOString();
  const reason = answer.reason ?? "unknown";
  writePrivate(PHONE_PUSH_FAILING, JSON.stringify({ reason, since }));
}

/**
 * A push to his phone through the voice server (`POST /notifications`), logged like a correction; nothing without the
 * voice server set up. Never throws: a failure is its log line. Whether it reached the phone (Apple took it, `sent`):
 * the voice server takes a push it can't send too (no phone token, Apple's refusal), and says so (5-8 Dec 2026).
 */
export async function notifyPhone(push: Push) {
  if (voiceServerMissing() !== undefined) {
    return false;
  }
  return await writeVoiceServer({
    body: push,
    method: "POST",
    path: "/notifications",
  })
    .then((answer) => {
      const a = (answer ?? {}) as { reason?: string; sent?: boolean };
      recordPhonePush(a);
      if (a.sent === false) {
        log("voice.write", { phase: "not-sent", reason: a.reason ?? null });
      }
      return a.sent !== false;
    })
    .catch((e) => {
      log("voice.write", { ...errorOf(e), phase: "failed" });
      return false;
    });
}
