import { join } from "node:path";

import { z } from "zod";

import { readJsonIfThere } from "../core/files";
import { withSyncLock } from "../core/lock";
import { LIFE_STATE_DIR } from "../core/paths";
import { writePrivate } from "../core/secret";

// Maps each paired phone's OAuth `clientId` to its registered alert push tokens (Apple APNs or Android FCM), plus any
// pending revocation clears owed when the voice server was unreachable at revoke time. Stored privately (0600) in
// `LIFE_STATE_DIR/phone-push-tokens.json` under a cross-process file lock so revoking a phone drops its push tokens
// without a voice-db schema migration.

const PhonePushTokensStateSchema = z
  .object({
    paired: z.record(z.string().min(1), z.array(z.string().min(1))),
    pendingClearAll: z.boolean().optional(),
    pendingRevoked: z.array(z.string().min(1)),
  })
  .strict();

type PhonePushTokensState = z.infer<typeof PhonePushTokensStateSchema>;

const statePathOf = (dir: string) => join(dir, "phone-push-tokens.json");
const lockPathOf = (dir: string) => join(dir, "phone-push-tokens.lock");

function readState(dir: string): PhonePushTokensState {
  const raw = readJsonIfThere<unknown>(statePathOf(dir));
  if (raw === undefined) {
    return { paired: {}, pendingRevoked: [] };
  }
  const parsed = PhonePushTokensStateSchema.safeParse(raw);
  return parsed.success ? parsed.data : { paired: {}, pendingRevoked: [] };
}

function writeState(dir: string, state: PhonePushTokensState): void {
  const paired = Object.fromEntries(
    Object.entries(state.paired)
      .filter(([, tokens]) => tokens.length > 0)
      .toSorted(([a], [b]) => a.localeCompare(b))
  );
  const next: PhonePushTokensState = {
    paired,
    ...(state.pendingClearAll === true ? { pendingClearAll: true } : {}),
    pendingRevoked: [...new Set(state.pendingRevoked)],
  };
  writePrivate(statePathOf(dir), `${JSON.stringify(next, null, 2)}\n`);
}

/** Records a verified paired phone's Apple or Android push token under its OAuth `clientId`. */
export function recordPairedPhonePushToken(
  clientId: string,
  token: string,
  dir = LIFE_STATE_DIR
): void {
  withSyncLock(lockPathOf(dir), () => {
    const state = readState(dir);
    const existing = state.paired[clientId] ?? [];
    state.paired[clientId] = existing.includes(token)
      ? existing
      : [...existing, token];
    state.pendingRevoked = state.pendingRevoked.filter((t) => t !== token);
    writeState(dir, state);
  });
}

/**
 * Removes every revoked `clientId` from the paired map and returns:
 * - `tokens`: every known push token belonging to those revoked clients (including `forgottenTokens` from reminder-phones)
 * - `stillPairedTokens`: every known push token of remaining paired phones
 * - `anyUnknown`: true if any removed `clientId` had neither a recorded token in `paired[id]` nor `forgottenTokens[id]`
 */
export function takeRevokedPhonePushTokens(
  removedClientIds: readonly string[],
  forgottenTokens: Readonly<Record<string, string>> = {},
  dir = LIFE_STATE_DIR
): {
  anyUnknown: boolean;
  stillPairedTokens: string[];
  tokens: string[];
} {
  return withSyncLock(lockPathOf(dir), () => {
    const state = readState(dir);
    const tokens = new Set<string>();
    let anyUnknown = false;
    for (const id of removedClientIds) {
      const known = state.paired[id] ?? [];
      const forgotten = forgottenTokens[id];
      if (known.length === 0 && (forgotten === undefined || forgotten === "")) {
        anyUnknown = true;
      } else {
        for (const t of known) {
          tokens.add(t);
        }
        if (forgotten !== undefined && forgotten !== "") {
          tokens.add(forgotten);
        }
      }
      const { [id]: _removed, ...rest } = state.paired;
      state.paired = rest;
    }
    const stillPairedTokens = [...new Set(Object.values(state.paired).flat())];
    writeState(dir, state);
    return {
      anyUnknown,
      stillPairedTokens,
      tokens: [...tokens],
    };
  });
}

/** Persists pending revocation clears when the voice server was unreachable at revoke time. */
export function markPendingPushClear(
  tokens: readonly string[],
  clearAll: boolean,
  dir = LIFE_STATE_DIR
): void {
  withSyncLock(lockPathOf(dir), () => {
    const state = readState(dir);
    state.pendingRevoked = [...new Set([...state.pendingRevoked, ...tokens])];
    if (clearAll) {
      state.pendingClearAll = true;
    }
    writeState(dir, state);
  });
}

/** Clears flushed revocation entries once the voice server has confirmed deletion. */
export function clearPendingPushClear(
  clearedTokens: readonly string[],
  clearedAll: boolean,
  dir = LIFE_STATE_DIR
): void {
  withSyncLock(lockPathOf(dir), () => {
    const state = readState(dir);
    const removed = new Set(clearedTokens);
    state.pendingRevoked = state.pendingRevoked.filter((t) => !removed.has(t));
    if (clearedAll) {
      delete state.pendingClearAll;
    }
    writeState(dir, state);
  });
}

/** Reads any pending push token clears and the currently known tokens of still-paired phones. */
export function readPendingPushClear(dir = LIFE_STATE_DIR): {
  pendingClearAll: boolean;
  pendingRevoked: string[];
  stillPairedTokens: string[];
} {
  const state = readState(dir);
  return {
    pendingClearAll: state.pendingClearAll === true,
    pendingRevoked: state.pendingRevoked,
    stillPairedTokens: [...new Set(Object.values(state.paired).flat())],
  };
}
