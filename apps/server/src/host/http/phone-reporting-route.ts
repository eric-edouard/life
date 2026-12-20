import type { Context } from "hono";
import { Hono } from "hono";

import { clock } from "../../core/clock";
import { PhoneEvent, reportToDeveloper } from "../../core/developer-reporting";
import { LIFE_STATE_DIR } from "../../core/paths";
import { text } from "../connector/connector-http";
import type { Admitted } from "./auth";
import { isHisPhone, signInBodyLimit, signInJsonOf } from "./sign-in-routes";

// `POST /reporting/phone`: setup, voice training, pairing and sync observations, his phone's app only (the `phone` claim),
// forwarded best effort to PostHog EU under his Share feature usage switch (`core/developer-reporting.ts`). Only the
// fixed categories, numeric versions and elapsed seconds of `PhoneEvent` pass; anything else is refused. Nothing is kept.

const BAD_REQUEST = 400;
const FORBIDDEN = 403;
const NO_CONTENT = 204;

const phoneReportingRoute = (): Hono<Admitted> =>
  new Hono<Admitted>().post(
    "/reporting/phone",
    signInBodyLimit(),
    async (c: Context<Admitted>) => {
      if (!isHisPhone(c)) {
        return text("his phone's app only", FORBIDDEN);
      }
      const report = PhoneEvent.safeParse(await signInJsonOf(c));
      if (!report.success) {
        return text("not a phone report", BAD_REQUEST);
      }
      reportToDeveloper(LIFE_STATE_DIR, report.data, clock().getTime());
      return new Response(null, { status: NO_CONTENT });
    }
  );

export { phoneReportingRoute };
