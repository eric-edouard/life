import { expect, test } from "bun:test";
import { join } from "node:path";

import type { JobState } from "../../memory/runs/schedule";
import {
  readState,
  recordNightlyDelivery,
  recordState,
  reserveNightlyDelivery,
  scheduleAt,
} from "../../memory/runs/schedule";
import { reportDeliveryOf, settleReportSignIn } from "./report-delivery";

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

test("nightly-report-by-email: the last email is the current account's alone, and says whether it needs his sign-in", () => {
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
  // Gmail never said: not a failure, and no sign-in settles it.
  expect(reportDeliveryOf(failed("may have gone: read Sent"), ADA)).toEqual({
    at: AT,
    state: "unsure",
  });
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

test("nightly-report-by-email: one try a day, unsure until it is answered, and only that account's sign-in mends a refused one", () => {
  const tick = scheduleAt(new Date(AT));
  const last = () => reportDeliveryOf(readState(tick), ADA);
  recordState(tick, true);
  expect(reserveNightlyDelivery(tick, "2026-12-27", ADA)).toBe(true);
  expect(last()?.state).toBe("unsure");
  settleReportSignIn(ADA);
  expect(last()?.state).toBe("unsure");
  // A second night of the same day, forced or not.
  recordState(tick, true);
  expect(reserveNightlyDelivery(tick, "2026-12-27", ADA)).toBe(false);
  recordNightlyDelivery(tick, {
    error: "not sent: Sign in with Google again: `x`",
    ok: false,
  });
  settleReportSignIn("bob@example.com");
  expect(last()?.state).toBe("failed");
  settleReportSignIn("Ada@example.com");
  expect(last()).toBeUndefined();
  expect(reserveNightlyDelivery(tick, "2026-12-27", ADA)).toBe(false);
  expect(reserveNightlyDelivery(tick, "2026-12-28", ADA)).toBe(true);
  // The computer's date went back, then forward again.
  expect(reserveNightlyDelivery(tick, "2026-12-27", ADA)).toBe(false);
  expect(reserveNightlyDelivery(tick, "2026-12-28", ADA)).toBe(false);
});

test("nightly-report-by-email: a sign-in settling in another process never writes over the night's try", async () => {
  const tick = scheduleAt(new Date(AT));
  recordState(tick, true);
  reserveNightlyDelivery(tick, "2027-01-01", ADA);
  recordNightlyDelivery(tick, { error: "not sent: x", ok: false });
  // It has read the night's record, and is about to write it back.
  const settling = Bun.spawn(
    [
      process.execPath,
      "-e",
      `import { forgetNightlyDeliveryFailure, scheduleAt } from ${JSON.stringify(join(import.meta.dir, "../../memory/runs/schedule.ts"))};
       forgetNightlyDeliveryFailure(scheduleAt(new Date(${JSON.stringify(AT)})), () => {
         require("node:fs").writeSync(1, "read");
         Bun.sleepSync(300);
         return true;
       });`,
    ],
    {
      // Not a test of its own: it works on this one's state folder.
      env: { ...process.env, NODE_ENV: "production" },
      stderr: "inherit",
      stdout: "pipe",
    }
  );
  const said = await settling.stdout.getReader().read();
  expect(new TextDecoder().decode(said.value)).toBe("read");
  expect(reserveNightlyDelivery(tick, "2027-01-02", ADA)).toBe(true);
  expect(await settling.exited).toBe(0);
  expect(readState(tick)?.deliveryTriedFor).toBe("2027-01-02");
  expect(reserveNightlyDelivery(tick, "2027-01-02", ADA)).toBe(false);
});
