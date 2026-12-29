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
  while (dirs.length > 0) {
    rmSync(dirs.pop() as string, { force: true, recursive: true });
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

    expect(statSync(join(dir, "phone-push-tokens.json")).mode & 0o777).toBe(
      0o600
    );

    // Revoking phone-a + a sibling registration clears both tokens while keeping phone-b.
    const taken = takeRevokedPhonePushTokens(
      ["phone-a", "phone-a-sibling"],
      [reminderTokenSibling],
      dir
    );
    expect(taken.tokens.toSorted()).toEqual(
      [iosTokenA, reminderTokenSibling].toSorted()
    );
    expect(taken.stillPairedTokens).toEqual([androidTokenB]);
    expect(taken.anyUnknown).toBe(false);

    // Revoking a legacy phone whose token was never recorded sets anyUnknown = true.
    const legacy = takeRevokedPhonePushTokens(["legacy-phone"], [], dir);
    expect(legacy.anyUnknown).toBe(true);
    expect(legacy.stillPairedTokens).toEqual([androidTokenB]);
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
