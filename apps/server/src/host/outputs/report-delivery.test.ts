import { expect, test } from "bun:test";

import type { JobState } from "../../memory/runs/schedule";
import { reportDeliveryOf } from "./report-delivery";

const ADA = "ada@example.com";
const AT = "2026-12-28T05:32:00.000Z";
const night = (over: Partial<JobState>): JobState => ({
  attempts: 0,
  date: "2026-12-28",
  deliveryTo: ADA,
  lastAt: AT,
  status: "ok",
  ...over,
});
const failed = (deliveryError: string) =>
  night({ deliveryError, deliveryFailedAt: AT });

test("nightly-report-by-email: the last email is the current account's alone, and a failure ends at his next sign-in", () => {
  expect(reportDeliveryOf(night({ deliveryOkAt: AT }), ADA)).toEqual({
    at: AT,
    state: "sent",
  });
  const refused = failed("not sent: Sign in with Google again: `x`");
  expect(reportDeliveryOf(refused, ADA)).toEqual({
    at: AT,
    needsSignIn: true,
    state: "failed",
  });
  expect(
    reportDeliveryOf(refused, ADA, new Date("2026-12-28T04:00:00.000Z"))?.state
  ).toBe("failed");
  expect(
    reportDeliveryOf(refused, ADA, new Date("2026-12-28T09:00:00.000Z"))
  ).toBeUndefined();
  // Gmail never said: not a failure, and no sign-in settles it.
  expect(
    reportDeliveryOf(failed("may have gone: read Sent"), ADA, new Date(AT))
  ).toEqual({ at: AT, state: "unsure" });
});

test("nightly-report-by-email: email off, another account and a failure from before it was Google's say nothing", () => {
  const sent = night({ deliveryOkAt: AT });
  expect(reportDeliveryOf(sent, undefined)).toBeUndefined();
  expect(reportDeliveryOf(sent, "bob@example.com")).toBeUndefined();
  expect(
    reportDeliveryOf(
      night({
        deliveryError: "the mail key is not set",
        deliveryFailedAt: AT,
        deliveryTo: undefined,
      }),
      ADA
    )
  ).toBeUndefined();
  expect(reportDeliveryOf(undefined, ADA)).toBeUndefined();
});
