import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  clearPendingPushClear,
  markPendingPushClear,
  readPendingPushClear,
  recordPairedPhonePushToken,
  takeRevokedPhonePushTokens,
} from "./phone-push-tokens";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-phone-push-tokens-"));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (let dir = dirs.pop(); dir !== undefined; dir = dirs.pop()) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("phone-push-tokens store", () => {
  test("binds Apple and Android push tokens per clientId, clears sibling removed IDs, and keeps still-paired phones", () => {
    const dir = tempDir();
    const iosTokenA = "aa".repeat(32);
    const androidTokenB = "fcmTokenDeviceB12345:APA91bExampleAndroidTokenValue";
    const reminderTokenSibling = "bb".repeat(32);

    recordPairedPhonePushToken("phone-a", iosTokenA, dir);
    recordPairedPhonePushToken("phone-b", androidTokenB, dir);

    expect(statSync(join(dir, "phone-push-tokens.json")).mode % 0o1000).toBe(
      0o600
    );

    // Revoking phone-a + a sibling registration clears both tokens while keeping phone-b.
    const taken = takeRevokedPhonePushTokens(
      ["phone-a", "phone-a-sibling"],
      { "phone-a-sibling": reminderTokenSibling },
      dir
    );
    expect(taken.tokens.toSorted()).toEqual(
      [iosTokenA, reminderTokenSibling].toSorted()
    );
    expect(taken.stillPairedTokens).toEqual([androidTokenB]);
    expect(taken.anyUnknown).toBe(false);

    // If one sibling has a reminder token and another sibling has no recorded token, anyUnknown stays true.
    const mixedSiblings = takeRevokedPhonePushTokens(
      ["phone-c-known", "phone-c-legacy"],
      { "phone-c-known": "dd".repeat(32) },
      dir
    );
    expect(mixedSiblings.anyUnknown).toBe(true);
    expect(mixedSiblings.tokens).toEqual(["dd".repeat(32)]);
    expect(mixedSiblings.stillPairedTokens).toEqual([androidTokenB]);
  });

  test("persists pendingClearAll and pendingRevoked when voice server is down and clears them on flush", () => {
    const dir = tempDir();
    const iosToken = "cc".repeat(32);
    markPendingPushClear([iosToken], true, dir);
    expect(readPendingPushClear(dir)).toEqual({
      pendingClearAll: true,
      pendingRevoked: [iosToken],
      stillPairedTokens: [],
    });

    clearPendingPushClear([iosToken], true, dir);
    expect(readPendingPushClear(dir)).toEqual({
      pendingClearAll: false,
      pendingRevoked: [],
      stillPairedTokens: [],
    });
  });
});
