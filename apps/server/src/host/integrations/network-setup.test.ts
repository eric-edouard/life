import { expect, test } from "bun:test";

import type { BridgeCheck } from "../bridges/bridge-check";
import { networkSetupOf } from "./network-setup";

// What the phone's setup offers for each messaging app, for every state a computer can hold one in.

const check = (more: Partial<BridgeCheck>): BridgeCheck => ({
  ok: false,
  text: "",
  ...more,
});
/** What `readBridgeCheck` answers in each case. */
const NOT_ADDED = check({ needsSignIn: true, signedIn: false });
const NO_KEYS = check({
  isAdded: true,
  needsKeys: true,
  needsSignIn: true,
  signedIn: false,
});
const NOT_LINKED = check({
  canReconnectFromPhone: true,
  isAdded: true,
  needsSignIn: true,
  signedIn: false,
});
const RUNNING = check({ isAdded: true, ok: true, signedIn: true });
const DOWN_BUT_LINKED = check({ isAdded: true, signedIn: true });
const FAILED = check({ isAdded: true });

const facts = {
  check: undefined,
  hasMessages: false,
  isLinkedDevice: false,
  isOn: false,
  takesOwnKeys: false,
};

test("network-setup-bridge: each state of a bridged app is one word", () => {
  const cases = [
    ["never touched", {}, "offered"],
    ["on without a bridge", { check: NOT_ADDED, isOn: true }, "offered"],
    ["started, never linked", { check: NOT_LINKED }, "finish"],
    [
      "signed out by the app",
      { check: NOT_LINKED, hasMessages: true, isOn: true },
      "sign_in_again",
    ],
    ["linked", { check: RUNNING, isOn: true }, "connected"],
    [
      "linked, its bridge down",
      { check: DOWN_BUT_LINKED, isOn: true },
      "connected",
    ],
    ["turned off, still linked", { check: RUNNING }, "off"],
    [
      "turned off and signed out",
      { check: NOT_LINKED, hasMessages: true },
      "off",
    ],
    ["removed, its messages kept", { hasMessages: true }, "off"],
    ["its check failed", { check: FAILED, isOn: true }, "unknown"],
  ] as const;
  for (const [name, more, setup] of cases) {
    expect([name, networkSetupOf({ ...facts, ...more })]).toEqual([
      name,
      setup,
    ]);
  }
});

test("network-setup-own-keys: Telegram is never offered while it can't work, and never lost once started", () => {
  const telegram = { ...facts, takesOwnKeys: true };
  expect(networkSetupOf(telegram)).toBeUndefined();
  expect(
    networkSetupOf({ ...telegram, check: NOT_ADDED, isOn: true })
  ).toBeUndefined();
  expect(networkSetupOf({ ...telegram, check: NO_KEYS })).toBe("needs_keys");
  expect(networkSetupOf({ ...telegram, check: NOT_LINKED })).toBe("finish");
  // A build that carries Life's own registration offers it like any other app.
  expect(networkSetupOf(facts)).toBe("offered");
  expect(networkSetupOf({ ...facts, check: NO_KEYS })).toBe("finish");
  expect(networkSetupOf({ ...telegram, check: RUNNING, isOn: true })).toBe(
    "connected"
  );
});

test("network-setup-linked-device: WhatsApp on Windows, which no bridge checks", () => {
  const device = { ...facts, isLinkedDevice: true };
  expect(networkSetupOf(device)).toBe("offered");
  // A chat import turns the source on and holds messages, with nothing linked.
  expect(networkSetupOf({ ...device, hasMessages: true, isOn: true })).toBe(
    "offered"
  );
  expect(
    networkSetupOf({
      ...device,
      check: check({ needsSignIn: true, signedIn: false }),
      isOn: true,
    })
  ).toBe("sign_in_again");
  expect(
    networkSetupOf({
      ...device,
      check: check({ ok: true, signedIn: true }),
      isOn: true,
    })
  ).toBe("connected");
});
