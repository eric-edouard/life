import { expect, spyOn, test } from "bun:test";

import {
  clearRevokedPhonePush,
  clearVoicePushTokens,
  notifyLiveActivity,
  notifyPhone,
  readPhonePushFailing,
} from "./voice-server-push";

// 5-8 Dec 2026: the voice server took every card's push and sent none (no phone token); Life logged each as accepted.
test("phone-push-state-write-never-throws: a push the voice server took but couldn't send is no push: kept as failing from its first, cleared by one sent", async () => {
  const call = await import("../voice-server/voice-server-call");
  const missing = spyOn(call, "voiceServerMissing").mockReturnValue(undefined);
  const write = spyOn(call, "writeVoiceServer");
  const push = {
    kind: "requestForOwner.new",
    pushId: "0123456789abcdef",
  } as const;
  try {
    write.mockResolvedValue({ reason: "no_token", sent: false, stored: true });
    expect(await notifyPhone(push)).toBe(false);
    const since = readPhonePushFailing()?.since;
    expect(readPhonePushFailing()).toMatchObject({ reason: "no_token" });
    write.mockResolvedValue({
      reason: "BadDeviceToken",
      sent: false,
      stored: true,
    });
    expect(await notifyPhone(push)).toBe(false);
    expect(readPhonePushFailing()).toEqual({
      reason: "BadDeviceToken",
      since: since ?? "",
    });
    write.mockResolvedValue({ stored: true });
    expect(await notifyPhone({ ...push, kind: "thread.heard" })).toBe(false);
    write.mockResolvedValue({ sent: true, stored: true });
    expect(await notifyPhone(push)).toBe(true);
    expect(readPhonePushFailing()).toBeUndefined();
    expect(write.mock.calls.at(-1)?.[0].timeoutS).toBeUndefined();
    await notifyPhone({ ...push, kind: "thread.heard" });
    expect(write.mock.calls.at(-1)?.[0].timeoutS).toBe(2);
    const secret = await import("../core/secret");
    const persist = spyOn(secret, "writePrivate").mockImplementation(() => {
      throw new Error("synthetic state write failure");
    });
    try {
      write.mockResolvedValue({ sent: false });
      expect(await notifyPhone(push)).toBe(false);
    } finally {
      persist.mockRestore();
    }
  } finally {
    missing.mockRestore();
    write.mockRestore();
  }
});

// hey-life-final-pushed (route): the voice server's answer while Apple refuses the final is not taken, so Life
// keeps it owed; its answer once Apple takes it is.
test("hey-life-final-pushed: the voice server's `stored: false` is no state taken", async () => {
  const call = await import("../voice-server/voice-server-call");
  const missing = spyOn(call, "voiceServerMissing").mockReturnValue(undefined);
  const write = spyOn(call, "writeVoiceServer");
  const state = {
    around: { agentCount: 0, agents: [], agentsLead: false },
    ask: { wakeStart: "2026-10-19T10:00:00.000Z" },
    isEnd: true,
    isNews: true,
    phase: { answered: { entry: 9, firstLine: "Yes." } },
  };
  try {
    write.mockResolvedValue({ held: false, sent: false, stored: false });
    expect(await notifyLiveActivity(state)).toBe(false);
    write.mockResolvedValue({ held: false, sent: true, stored: true });
    expect(await notifyLiveActivity(state)).toBe(true);
    write.mockResolvedValue({ held: true, sent: false, stored: true });
    expect(await notifyLiveActivity(state)).toBe(true);
  } finally {
    missing.mockRestore();
    write.mockRestore();
  }
});

test("chat.message and chat.messages.removed failures do not raise phone-push-failing banner during relay rollout", async () => {
  const call = await import("../voice-server/voice-server-call");
  const missing = spyOn(call, "voiceServerMissing").mockReturnValue(undefined);
  const write = spyOn(call, "writeVoiceServer");
  try {
    write.mockResolvedValue({ sent: true, stored: true });
    await notifyPhone({
      kind: "requestForOwner.new",
      pushId: "0123456789abcdef",
    });
    expect(readPhonePushFailing()).toBeUndefined();

    write.mockResolvedValue({ reason: "BadRequest", sent: false });
    expect(
      await notifyPhone({
        kind: "chat.message",
        level: "active",
        pushId: "0123456789abcdef",
      })
    ).toBe(false);
    expect(
      await notifyPhone({
        kind: "chat.messages.removed",
        removed: ["0123456789abcdef"],
      })
    ).toBe(false);
    expect(readPhonePushFailing()).toBeUndefined();
  } finally {
    missing.mockRestore();
    write.mockRestore();
  }
});

test("clearVoicePushTokens is allowed by VOICE_SERVER_WRITES and clearRevokedPhonePush fails closed on voice-server outage", async () => {
  const call = await import("../voice-server/voice-server-call");
  expect(call.VOICE_SERVER_WRITES).toContain(
    "DELETE /notifications/push-tokens"
  );
  const missing = spyOn(call, "voiceServerMissing").mockReturnValue(undefined);
  const write = spyOn(call, "writeVoiceServer");
  try {
    // When voice server is down during revocation of a legacy/last phone, pendingClearAll blocks notifyPhone fail-closed.
    write.mockRejectedValue(new Error("voice down"));
    await clearRevokedPhonePush(["legacy-phone-1"], {}, false);
    expect(
      await notifyPhone({
        kind: "requestForOwner.new",
        pushId: "0123456789abcdef",
      })
    ).toBe(false);

    // Once voice server recovers, notifyPhone flushes DELETE /notifications/push-tokens before sending the push.
    const calls: { method?: string; path: string }[] = [];
    write.mockImplementation((req) => {
      calls.push({ method: req.method, path: req.path });
      if (req.path === "/notifications/push-tokens") {
        return Promise.resolve({ cleared: true, deleted: 1 });
      }
      return Promise.resolve({ sent: true, stored: true });
    });
    expect(
      await notifyPhone({
        kind: "requestForOwner.new",
        pushId: "0123456789abcdef",
      })
    ).toBe(true);
    expect(calls).toEqual([
      { method: "DELETE", path: "/notifications/push-tokens" },
      { method: "POST", path: "/notifications" },
    ]);
    expect(await clearVoicePushTokens({ tokens: ["aa".repeat(32)] })).toBe(
      true
    );
  } finally {
    missing.mockRestore();
    write.mockRestore();
  }
});
