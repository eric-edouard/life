import { rmSync } from "node:fs";
import { join } from "node:path";

import {
  ACTIVITY_HEARTBEAT_MS,
  activityWordsOf,
  pushTokenDigest,
} from "@life/push-relay/apns-request";
import type { ActivityAround, EntryPhase, Push } from "@life/push-relay/push";
import { AGENT_WORDS_MAX } from "@life/push-relay/push";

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
import {
  clearPendingPushClear,
  markPendingPushClear,
  readPendingPushClear,
  takeRevokedPhonePushTokens,
} from "./phone-push-tokens";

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
 * `except`: the push tokens of the phones it doesn't go to; with none left it is done.
 */
export async function notifyPhone(push: Push, except: string[] = []) {
  if (voiceServerMissing() !== undefined) {
    return false;
  }
  const flushed = await flushPendingPushClears();
  if (!flushed) {
    // A clear-all for a legacy or last revoked phone could not reach the voice server yet: fail closed.
    return false;
  }
  const { pendingRevoked } = readPendingPushClear();
  const allExcept =
    pendingRevoked.length === 0
      ? except
      : [...new Set([...except, ...pendingRevoked])];
  return await writeVoiceServer({
    body: push,
    method: "POST",
    path:
      allExcept.length === 0
        ? "/notifications"
        : `/notifications?except=${allExcept.map(pushTokenDigest).join(",")}`,
    ...(push.kind === "thread.heard" ? { timeoutS: RECEIPT_TIMEOUT_S } : {}),
  })
    .then((answer) => {
      const a = (answer ?? {}) as { reason?: string; sent?: boolean };
      // Every phone was excepted: nothing owed, and nothing learned about whether pushes reach him.
      if (a.reason === "excepted") {
        return true;
      }
      // A relay behind this host refuses the newest kinds while every other push still lands: no "notifications don't
      // reach your phone" from those alone.
      if (
        a.sent === true ||
        ![
          "chat.message",
          "chat.messages.removed",
          "hostMove.started",
          "hostUpdate.available",
          "notifications.test",
        ].includes(push.kind)
      ) {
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

/** What the relay's contract lets a Live Activity's state hold, for what composes it. */
export const LIVE_ACTIVITY_LIMITS = {
  agentWords: AGENT_WORDS_MAX,
  heartbeatMs: ACTIVITY_HEARTBEAT_MS,
  /** Words as the activity shows them: one line, cut. */
  wordsOf: activityWordsOf,
};

/** The first line of an answer as he reads it: its words without Markdown's marks or a link's address, never code or a table. */
export const activityAnswerLineOf = (answer: string): string | undefined => {
  // A line of its own on both sides: a list's item holds its nested list.
  const line = (words: string): string => `\n${words}\n`;
  return activityWordsOf(
    Bun.markdown
      .render(answer.trim(), {
        code: () => "\n",
        heading: line,
        listItem: line,
        paragraph: line,
        table: () => "\n",
      })
      .split("\n")
      .find((words) => words.trim() !== "")
  );
};

/** What his Live Activity is told of one ask: by voice, named by a wake's start; typed in the app, by his phone's id. */
export interface LiveActivityUpdate {
  around: ActivityAround;
  ask: { wakeStart: string } | { askedAt: string; id: string };
  asked?: string;
  isDeleted?: true;
  isEnd: boolean;
  /** Worth Apple's budget: a new step or an outcome, never agents alone or a sign of life. */
  isNews: boolean;
  phase: EntryPhase;
}

/**
 * What Life is doing about an ask, for its Live Activity on his phone, through the voice server
 * (`POST /notifications/live-activity`), which sends it to that ask's activity or holds it until the phone hands the
 * activity's token over. The words he asked, Life's step, the answer's first line or its end's line, and his agents'
 * steps, titles and providers leave the Mac this way (the owner's rulings of 21 and 22 Dec 2026; SECURITY.md, "What
 * leaves the Mac"). Whether the voice server took it (sent or held): false is retried by the caller. Never throws.
 */
export async function notifyLiveActivity(update: LiveActivityUpdate) {
  if (voiceServerMissing() !== undefined) {
    return false;
  }
  return await writeVoiceServer({
    body: update,
    method: "POST",
    path: "/notifications/live-activity",
  })
    .then(
      (answer) =>
        typeof answer === "object" &&
        answer !== null &&
        "stored" in answer &&
        answer.stored === true
    )
    .catch((e: unknown) => {
      log("voice.write", {
        ...errorOf(e),
        phase: "failed",
        what: "liveActivity",
      });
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

/**
 * Deletes alert push tokens (Apple APNs and Android FCM) on the voice server (`DELETE /notifications/push-tokens`).
 * Never throws.
 */
export async function clearVoicePushTokens(input: {
  all?: boolean;
  keep?: readonly string[];
  tokens?: readonly string[];
}): Promise<boolean> {
  if (voiceServerMissing() !== undefined) {
    return false;
  }
  return await writeVoiceServer({
    body: input,
    method: "DELETE",
    path: "/notifications/push-tokens",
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
        what: "clearPushTokens",
      });
      return false;
    });
}

/**
 * Flushes any pending push-token clears owed from an earlier revocation while the voice server was unreachable.
 * Returns false only when a fail-closed `pendingClearAll` is still active and could not be flushed.
 */
export async function flushPendingPushClears(): Promise<boolean> {
  const { pendingClearAll, pendingRevoked, stillPairedTokens } =
    readPendingPushClear();
  if (!pendingClearAll && pendingRevoked.length === 0) {
    return true;
  }
  if (pendingClearAll) {
    const ok = await clearVoicePushTokens({
      all: true,
      ...(stillPairedTokens.length > 0 ? { keep: stillPairedTokens } : {}),
    });
    if (ok) {
      clearPendingPushClear(pendingRevoked, true);
      return true;
    }
    return false;
  }
  const ok = await clearVoicePushTokens({ tokens: pendingRevoked });
  if (ok) {
    clearPendingPushClear(pendingRevoked, false);
  }
  return true;
}

/**
 * Clears both Live Activity tokens and alert push tokens (Apple APNs, push relay, and Android FCM) for every
 * `clientId` removed by `revokePairedApp`. Persists pending clears if the voice server is temporarily unreachable.
 */
export async function clearRevokedPhonePush(
  removedClientIds: readonly string[],
  forgottenTokens: Readonly<Record<string, string>>,
  hasRemainingPairedPhone: boolean
): Promise<void> {
  for (const id of removedClientIds) {
    await clearVoiceLiveActivityTokens(id, {
      clearAsks: !hasRemainingPairedPhone,
    });
  }
  const { anyUnknown, stillPairedTokens, tokens } = takeRevokedPhonePushTokens(
    removedClientIds,
    forgottenTokens
  );
  const needsClearAll = !hasRemainingPairedPhone || anyUnknown;
  if (needsClearAll) {
    const ok = await clearVoicePushTokens({
      all: true,
      ...(hasRemainingPairedPhone && stillPairedTokens.length > 0
        ? { keep: stillPairedTokens }
        : {}),
    });
    if (!ok) {
      markPendingPushClear(tokens, true);
    }
    return;
  }
  if (tokens.length === 0) {
    return;
  }
  const ok = await clearVoicePushTokens({ tokens });
  if (!ok) {
    markPendingPushClear(tokens, false);
  }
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

export const notifyChatRemovals = async (
  ids: readonly string[],
  push: typeof notifyPhone
): Promise<string[]> => {
  const failed: string[][] = await Array.fromAsync(
    { length: Math.ceil(ids.length / REMOVED_MAX) },
    async (_, i): Promise<string[]> => {
      const removed = ids.slice(i * REMOVED_MAX, (i + 1) * REMOVED_MAX);
      return (await push({ kind: "chat.messages.removed", removed }))
        ? []
        : removed;
    }
  );
  return failed.flat();
};
