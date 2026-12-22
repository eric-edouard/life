import { rmSync } from "node:fs";
import { join } from "node:path";

import type { HeyLifePhase, Push } from "@life/push-relay/push";
import type { z } from "zod";

import { clock } from "../core/clock";
import { readJson } from "../core/files";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { LIFE_STATE_DIR } from "../core/paths";
import { writePrivate } from "../core/secret";
import {
  voiceServerMissing,
  writeVoiceServer,
} from "../voice-server/voice-server-call";

// An outcome follows its receipt in order. Bound both receipt attempts to four seconds total of HTTP waiting.
const RECEIPT_TIMEOUT_S = 2;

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
  if (answer.sent === true) {
    rmSync(PHONE_PUSH_FAILING, { force: true });
    return;
  }
  const since = readPhonePushFailing()?.since ?? clock().toISOString();
  const reason = answer.reason ?? "unknown";
  writePrivate(PHONE_PUSH_FAILING, JSON.stringify({ reason, since }));
}

/**
 * A push to his phone through the voice server (`POST /notifications`), logged like a correction; nothing without the
 * voice server set up. Never throws: a failure is its log line. Whether Apple accepted it (Apple took it, `sent`):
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
    ...(push.kind === "thread.heard" ? { timeoutS: RECEIPT_TIMEOUT_S } : {}),
  })
    .then((answer) => {
      const a = (answer ?? {}) as { reason?: string; sent?: boolean };
      // A relay behind this host refuses the newest kind while every other push still lands: no "notifications don't
      // reach your phone" from that one alone.
      if (a.sent === true || push.kind !== "hostUpdate.available") {
        recordPhonePush(a);
      }
      if (a.sent !== true) {
        log("voice.write", { phase: "not-sent", reason: a.reason ?? null });
      }
      return a.sent === true;
    })
    .catch((e: unknown) => {
      log("voice.write", { ...errorOf(e), phase: "failed" });
      return false;
    });
}

/**
 * A Hey Life ask's state for its Live Activity on his phone, through the voice server (`POST /notifications/hey-life`),
 * which sends it to that wake's activity or holds it until the phone hands the activity's token over. The words he
 * asked, Life's step, the answer's first line or its end's line leave the Mac this way (the owner's ruling of 21 Dec
 * 2026; SECURITY.md, "What leaves the Mac"). Whether the voice server took it (sent or held): false is retried by the
 * caller. Never throws.
 */
export async function notifyHeyLife(state: {
  asked?: string;
  phase: z.infer<typeof HeyLifePhase>;
  wakeStart: string;
}) {
  if (voiceServerMissing() !== undefined) {
    return false;
  }
  return await writeVoiceServer({
    body: state,
    method: "POST",
    path: "/notifications/hey-life",
  })
    .then(
      (answer) =>
        typeof answer === "object" &&
        answer !== null &&
        "stored" in answer &&
        answer.stored === true
    )
    .catch((e: unknown) => {
      log("voice.write", { ...errorOf(e), phase: "failed", what: "heyLife" });
      return false;
    });
}

/**
 * Registers one verified paired phone's Live Activity push token with the voice server (`PUT /notifications/live-activity-token`).
 * Throws when the voice server is missing or refuses the write so the phone knows to retry.
 */
export async function registerVoiceLiveActivityToken(input: {
  askId?: string;
  clientId: string;
  token: string;
}): Promise<boolean> {
  if (voiceServerMissing() !== undefined) {
    return false;
  }
  const answer = await writeVoiceServer({
    body: input,
    method: "PUT",
    path: "/notifications/live-activity-token",
  });
  return (
    typeof answer === "object" &&
    answer !== null &&
    "stored" in answer &&
    answer.stored === true
  );
}

/**
 * Clears stored Live Activity push tokens on the voice server (`DELETE /notifications/live-activity-tokens`) for one
 * revoked phone `clientId` (or all when omitted). Never throws: revocation has already ended the phone's OAuth client,
 * and fail-closed delivery blocks pushes if the voice server was unreachable.
 */
export async function clearVoiceLiveActivityTokens(
  clientId?: string,
  { clearAsks = false }: { clearAsks?: boolean } = {}
): Promise<boolean> {
  if (voiceServerMissing() !== undefined) {
    return false;
  }
  const params = new URLSearchParams();
  if (clientId !== undefined) {
    params.set("clientId", clientId);
  }
  if (clearAsks) {
    params.set("clearAsks", "1");
  }
  const query = params.toString();
  return await writeVoiceServer({
    method: "DELETE",
    path: `/notifications/live-activity-tokens${query === "" ? "" : `?${query}`}`,
  })
    .then(
      (answer) =>
        typeof answer === "object" &&
        answer !== null &&
        "cleared" in answer &&
        answer.cleared === true
    )
    .catch((e: unknown) => {
      log("voice.write", {
        ...errorOf(e),
        phase: "failed",
        what: "clearLiveActivityTokens",
      });
      return false;
    });
}

/** The relay limits a removal to 100 ids to fit Apple's payload. Send every batch in order and return any ids whose batch failed. */
const REMOVED_MAX = 100;
export const notifyRemovals = async (
  ids: readonly string[],
  push: typeof notifyPhone
): Promise<string[]> => {
  const failed: string[][] = await Array.fromAsync(
    { length: Math.ceil(ids.length / REMOVED_MAX) },
    async (_, i): Promise<string[]> => {
      const removed = ids.slice(i * REMOVED_MAX, (i + 1) * REMOVED_MAX);
      return (await push({ kind: "requestsForOwner.removed", removed }))
        ? []
        : removed;
    }
  );
  return failed.flat();
};
