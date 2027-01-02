import type { Context } from "hono";
import { Hono } from "hono";

import { notifyPhone } from "../../phone-push/voice-server-push";
import { HEADERS, text } from "../connector/connector-http";
import type { Admitted } from "./auth";
import { isHisPhone } from "./owner-route-helpers";

// `POST /notifications-test`, his phone's app only (his "Yes, to all" of 23 Dec 2026; plan/2026-12-23-phone-onboarding.md,
// power 6): one real notification with fixed words, down the path every other takes, so setup proves they arrive.

const FORBIDDEN = 403;

/** Answers whether Apple took it (`sent`): never proof that the phone showed it. */
export const notificationsTestRoute = (
  push: () => Promise<boolean> = () =>
    notifyPhone({ kind: "notifications.test" })
): Hono<Admitted> =>
  new Hono<Admitted>().post(
    "/notifications-test",
    async (c: Context<Admitted>) =>
      isHisPhone(c)
        ? Response.json({ sent: await push() }, { headers: HEADERS })
        : text("his phone's app only", FORBIDDEN)
  );
