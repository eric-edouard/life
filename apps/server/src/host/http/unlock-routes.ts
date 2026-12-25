// Unlock from iPhone's two routes (his yes of 23 Dec 2026): his phone's app alone (the `phone` claim) and over the Mac
// link alone, checked before a body is read. Never a connector tool, never an agent, never another paired app.

import type { Context } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

import { HEADERS, liftIdleLimit, text } from "../connector/connector-http";
import { isOverMacLink } from "../connector/mac-link";
import { createUnlockSession } from "../connector/unlock-session";
import type { Admitted } from "./auth";
import { isHisPhone, signInJsonOf } from "./sign-in-routes";

const BAD_REQUEST = 400;
const FORBIDDEN = 403;
const TOO_LARGE = 413;
const BODY_BYTES = 1024;
/** The phone's sealed password, always this size (`UnlockSeal.sealedBytes`, Swift): 32 of key, 256 padded, 16 of tag. */
export const SEALED_BYTES = 304;

const Sealed = z
  .object({ sealed: z.base64() })
  .strict()
  .transform(({ sealed }) => Buffer.from(sealed, "base64"))
  .refine((bytes) => bytes.length === SEALED_BYTES);

const refusalOf = (c: Context<Admitted>) =>
  !isHisPhone(c)
    ? text("his phone's app only", FORBIDDEN)
    : isOverMacLink(c.env, c.req.raw)
      ? undefined
      : text("over the Mac link only", FORBIDDEN);

/** `POST /unlock/start` and `POST /unlock/finish`. */
export const unlockRoutes = (
  session = createUnlockSession()
): Hono<Admitted> => {
  const limit = bodyLimit({
    maxSize: BODY_BYTES,
    onError: (): Response => text("too large", TOO_LARGE),
  });
  return new Hono<Admitted>()
    .post("/unlock/start", async (c) => {
      const refused = refusalOf(c);
      if (refused) {
        return refused;
      }
      return Response.json(await session.start(), { headers: HEADERS });
    })
    .post(
      "/unlock/finish",
      async (c, next) => refusalOf(c) ?? (await next()),
      limit,
      async (c) => {
        const sealed = Sealed.safeParse(await signInJsonOf(c));
        if (!sealed.success) {
          return text("not a sealed password", BAD_REQUEST);
        }
        // The answer may take as long as the helper's own limit.
        liftIdleLimit(c);
        return Response.json(await session.finish(sealed.data), {
          headers: HEADERS,
        });
      }
    );
};
