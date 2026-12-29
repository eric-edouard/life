import { expect, test } from "bun:test";

import { expectWire } from "../../test-data/connector/wire-fixture";
import {
  PHONE_REMOVE_REFUSAL,
  removeMessagingNetworkFromApp,
} from "./network-sign-in";

test("removeMessagingNetworkFromApp refuses non-owner callers and removes bridge even when logout fails", async () => {
  await expect(
    removeMessagingNetworkFromApp(
      { confirmed: true, network: "whatsapp" },
      { isOwnersApp: false }
    )
  ).rejects.toThrow(PHONE_REMOVE_REFUSAL);

  const calls: string[] = [];
  const res = await removeMessagingNetworkFromApp(
    { confirmed: true, network: "whatsapp" },
    { isOwnersApp: true },
    {
      changeSource: (n, on) => {
        calls.push(`source:${n.name}:${String(on)}`);
        return true;
      },
      forgetChecks: () => {
        calls.push("forgetChecks");
      },
      forgetForm: (name) => {
        calls.push(`forgetForm:${name}`);
      },
      forgetIntegration: () => {
        calls.push("forgetIntegration");
      },
      forgetSignIn: (name) => {
        calls.push(`forgetSignIn:${name}`);
      },
      inTurn: (fn) => fn(),
      removeBridge: (n) => {
        calls.push(`removeBridge:${n.name}`);
        return Promise.resolve();
      },
      unlink: () => Promise.reject(new Error("bridge unreachable")),
    }
  );
  expect(res).toEqual({
    label: "WhatsApp",
    logoutWarning: "bridge unreachable",
    network: "whatsapp",
    removed: true,
  });
  expectWire("remove_messaging_network", res);
  expect(calls).toEqual([
    "forgetForm:whatsapp",
    "source:whatsapp:false",
    "forgetSignIn:whatsapp",
    "removeBridge:whatsapp",
    "forgetChecks",
    "forgetIntegration",
  ]);
});
