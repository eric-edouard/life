import { describe, expect, spyOn, test } from "bun:test";

import {
  PHONE_RECONNECT_REFUSAL,
  PhoneNetworkReconnect,
  reconnectMessagingNetwork,
} from "./network-sign-in";

const NOT_PHONE = { isOwnersApp: false };

describe("phone bridge reconnect schema and auth", () => {
  test("schema rejects app_keys and path traversal before any call", (): void => {
    expect(
      PhoneNetworkReconnect.safeParse({
        loginId: "app_keys",
        network: "telegram",
        stepId: "app_keys",
        type: "app_keys",
      }).success
    ).toBe(false);
    expect(
      PhoneNetworkReconnect.safeParse({
        loginId: "../escape",
        network: "whatsapp",
        stepId: "s1",
        type: "user_input",
      }).success
    ).toBe(false);
  });

  test("non-phone callers are refused before touching any bridge", async (): Promise<void> => {
    const fetchSpy = spyOn(globalThis, "fetch");
    try {
      await expect(
        reconnectMessagingNetwork({ network: "whatsapp" }, NOT_PHONE)
      ).rejects.toThrow(PHONE_RECONNECT_REFUSAL);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
