import { afterEach, expect, spyOn, test } from "bun:test";

import { clock } from "../../core/clock";
import { createSetupActions } from "./setup/setup-actions.js";
import { phoneOriginProblem, S } from "./setup/setup-state.js";
import { createStepsUI } from "./setup/setup-steps.js";

const before = structuredClone(S);
const phones = [
  { clientId: "first-private-id", lastUsedAt: "2026-12-01T10:00:00Z" },
  { clientId: "second-private-id" },
];
const state = (
  activityConfirmations?: typeof phones,
  phonePairProblem = ""
) => {
  Object.assign(S, {
    app: { started: true, activityConfirmations, phonePairProblem },
  });
};
const actions = createSetupActions({ S, draw: () => undefined });
const view = () => createStepsUI({ S, phoneOriginProblem }).pair();
const qr = (expiresAt = new Date(clock().getTime() + 300_000).toISOString()) =>
  Response.json({ svg: "<svg>synthetic</svg>", expiresAt });
afterEach(() => {
  actions.clearActivityScan();
  Object.assign(S, structuredClone(before));
});

test("Existing pair only. A scan preserves the normal pairing QR, hides phone IDs and ends only on a successful status read", async () => {
  Object.assign(S, {
    link: "life://pair?code=ABC123",
    code: "ABC123",
    pairEpoch: 3,
    codeTimer: 4,
    pairedAtEntry: false,
  });
  state(phones);
  expect(view()).not.toContain("Lock Screen updates");
  Object.assign(S, { pairedAtEntry: true });
  state(phones, "Check address");
  expect(view()).not.toContain("Lock Screen updates");
  state(phones);
  expect(view()).toContain("Show code");
  using network = spyOn(globalThis, "fetch").mockResolvedValue(qr());
  await actions.activityScanTap("show");
  expect(view()).toContain("Which iPhone?");
  expect(view()).toContain("Last connected");
  expect(view()).toContain("Last connection unknown");
  expect(view()).not.toContain("private-id");
  expect(network).not.toHaveBeenCalled();
  state(phones.toReversed());
  await actions.activityScanTap("1");
  expect(network).toHaveBeenCalledWith(
    "/activity-confirm",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ clientId: phones[1]?.clientId }),
    })
  );
  expect(view()).toContain('id="activity-qr"');
  expect(view()).not.toContain('id="qr"');
  expect(view()).not.toContain("Copy");
  expect(view()).not.toContain("private-id");
  expect(JSON.stringify(S)).not.toContain("<svg>synthetic");
  await actions.activityScanTap("other");
  expect(view()).toContain("Which iPhone?");
  network.mockResolvedValue(qr());
  await actions.activityScanTap("0");
  state();
  actions.syncActivityScan("pair");
  expect(view()).toContain('id="activity-qr"');
  state([]);
  Object.assign(S, { lost: true });
  actions.syncActivityScan("pair");
  expect(view()).not.toContain("No code needed");
  Object.assign(S, { lost: false });
  actions.syncActivityScan("pair");
  expect(view()).toContain("No code needed");
  await actions.activityScanTap("back");
  expect(view()).not.toContain("Lock Screen updates");
  expect(view()).toContain('id="qr"');
  expect(S).toMatchObject({ code: "ABC123", pairEpoch: 3, codeTimer: 4 });
});

test("Single phone retry and expiry. Leaving cancels even a late response", async () => {
  Object.assign(S, { pairedAtEntry: true });
  state(phones.slice(0, 1));
  using network = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(null, { status: 503 })
  );
  await actions.activityScanTap("show");
  expect(view()).toContain("Try again");
  network.mockResolvedValue(qr("2020-01-01T00:00:00Z"));
  await actions.activityScanTap("retry");
  expect(view()).toContain("Show new code");
  const pending = Promise.withResolvers<Response>();
  network.mockReturnValue(pending.promise);
  const retry = actions.activityScanTap("retry");
  expect(view()).toContain("Preparing code");
  actions.syncActivityScan("done");
  pending.resolve(qr());
  await retry;
  expect(view()).not.toContain('id="activity-qr"');
  expect(view()).toContain("Show code");
});
