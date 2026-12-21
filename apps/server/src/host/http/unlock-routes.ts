import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";

import { settings } from "../../core/settings";
import { HEADERS, text } from "../connector/connector-http";
import {
  keepPendingKey,
  unlockChallenge,
  unlockWithGrant,
} from "../platform/unlock-mac";
import { recordOwnerChange } from "../settings/owner-changes";
import type { Admitted } from "./auth";
import {
  isHisPhone,
  signInBodyLimit,
  signInJsonOf,
  signInRefusalOf,
} from "./sign-in-routes";

// Unlock from iPhone's routes (his yes of 21 Dec 2026, "remote unlock, yes"; plan/2026-12-21-your-host-and-your-data.md,
// Part 4): his phone's app only (the `phone` claim), never a connector tool, never an agent. They are defence in depth:
// unlocking rests on his phone's Secure Enclave signature, checked at the lock screen by Life's plug-in.

const BAD_REQUEST = 400;
const FORBIDDEN = 403;
const CONFLICT = 409;

const KeyBody = z.object({ publicKey: z.string().max(130) }).strict();
const GrantBody = z.object({ signature: z.string().max(256) }).strict();

const isOn = () => settings().host?.unlockFromPhone === true;

/** `POST /unlock/key`, `/unlock/challenge` and `/unlock/grant`, his phone's app only, while his switch is on. */
export const unlockRoutes = (): Hono<Admitted> => {
  const limit = signInBodyLimit();
  const refusalOf = (c: Context<Admitted>) =>
    !isHisPhone(c)
      ? text("his phone's app only", FORBIDDEN)
      : isOn()
        ? undefined
        : text("Unlock from iPhone is off", CONFLICT);
  return new Hono<Admitted>()
    .post("/unlock/key", limit, async (c: Context<Admitted>) => {
      const refused = refusalOf(c);
      if (refused) {
        return refused;
      }
      const body = KeyBody.safeParse(await signInJsonOf(c));
      if (!body.success) {
        return text("not a key", BAD_REQUEST);
      }
      try {
        return Response.json(keepPendingKey(body.data.publicKey), {
          headers: HEADERS,
        });
      } catch (error: unknown) {
        return signInRefusalOf(error);
      }
    })
    .post("/unlock/challenge", limit, async (c: Context<Admitted>) => {
      const refused = refusalOf(c);
      if (refused) {
        return refused;
      }
      try {
        return Response.json(await unlockChallenge(), { headers: HEADERS });
      } catch (error: unknown) {
        return signInRefusalOf(error);
      }
    })
    .post("/unlock/grant", limit, async (c: Context<Admitted>) => {
      const refused = refusalOf(c);
      if (refused) {
        return refused;
      }
      const body = GrantBody.safeParse(await signInJsonOf(c));
      if (!body.success) {
        return text("not a signature", BAD_REQUEST);
      }
      try {
        const done = await unlockWithGrant(body.data.signature);
        recordOwnerChange({
          act: "host",
          allowedBy: "his Face ID in his app",
          from: "tap",
          ref: "unlock",
          what:
            "isAlready" in done
              ? "the Mac was already unlocked"
              : done.unlocked
                ? "unlocked the Mac"
                : "tried to unlock the Mac; it stayed locked",
        });
        return Response.json(done, { headers: HEADERS });
      } catch (error: unknown) {
        return signInRefusalOf(error);
      }
    });
};
