import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";

import { clock } from "../../core/clock";
import { PhoneEvent, reportToDeveloper } from "../../core/developer-reporting";
import { LIFE_STATE_DIR } from "../../core/paths";
import { text } from "../connector/connector-http";
import type { Admitted } from "./auth";
import { isHisPhone, jsonBodyLimit, readJsonBody } from "./owner-route-helpers";

// `POST /reporting/phone`: setup, voice training, pairing and sync observations, his phone's app only (the `phone` claim),
// forwarded best effort to PostHog EU under his Share feature usage switch (`core/developer-reporting.ts`). Only the
// fixed categories, numeric versions and elapsed seconds of `PhoneEvent` pass; anything else is refused. Nothing is kept.

// The phone stamps the earliest contributing observation before dispatch. The
// timestamp stays on the paired link and never becomes a PostHog property.
const submission = z.strictObject({
  at: z.int().nonnegative(),
  report: PhoneEvent,
});

const BAD_REQUEST = 400;
const FORBIDDEN = 403;
const NO_CONTENT = 204;

const phoneReportingRoute = (): Hono<Admitted> =>
  new Hono<Admitted>().post(
    "/reporting/phone",
    jsonBodyLimit(),
    async (c: Context<Admitted>) => {
      if (!isHisPhone(c)) {
        return text("his phone's app only", FORBIDDEN);
      }
      const report = submission.safeParse(await readJsonBody(c));
      if (!report.success || report.data.at > clock().getTime()) {
        return text("not a phone report", BAD_REQUEST);
      }
      reportToDeveloper(LIFE_STATE_DIR, report.data.report, report.data.at);
      return new Response(null, { status: NO_CONTENT });
    }
  );

export { phoneReportingRoute };
