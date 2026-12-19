import { expect, spyOn, test } from "bun:test";

import { notifyPhone, readPhonePushFailing } from "./voice-server-push";

// 5-8 Dec 2026: the voice server took every card's push and sent none (no phone token); Life logged each as accepted.
test("phone-push-state-write-never-throws: a push the voice server took but couldn't send is no push: kept as failing from its first, cleared by one sent", async () => {
  const call = await import("./voice-server-call");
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
    const secret = await import("../../core/secret");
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
