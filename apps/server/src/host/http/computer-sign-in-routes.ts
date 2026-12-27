import type { Context } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

import { HEADERS, text } from "../connector/connector-http";
import { isOverMacLink } from "../connector/mac-link";
import type { PhoneSignIn } from "../setup/phone-sign-in";
import { createPhoneSignIn } from "../setup/phone-sign-in";
import type { Admitted } from "./auth";
import { isOwnersApp, signInJsonOf, signInRefusalOf } from "./sign-in-routes";

// The computer's own AI and Google sign-ins finished on his phone (his "Yes, to all" of 23 Dec 2026, power 5):
// `GET /computer-sign-in`, `POST /computer-sign-in/start`, `/finish` and `/cancel`, his phone or Mac app only and over the
// Mac link only. Never a connector tool, never an agent. The page's address and where it ended are never logged, kept
// or put in an error.

const BAD_REQUEST = 400;
const FORBIDDEN = 403;
const TOO_LARGE = 413;
/** Google's redirect carries its long `scope`; the callback itself is capped where it is checked. */
const BODY_BYTES = 32_768;

const StartBody = z.union([
  z.strictObject({
    address: z.string().trim().min(3).max(320),
    what: z.literal("google"),
  }),
  z.strictObject({
    account: z.string().min(1).max(256),
    what: z.literal("agents"),
  }),
]);
const FinishBody = z.strictObject({
  callback: z.string().min(1).max(BODY_BYTES),
  flow: z.string().min(1).max(64),
});
const CancelBody = z.strictObject({ flow: z.string().min(1).max(64) });

const refusalOf = (c: Context<Admitted>): Response | undefined => {
  if (!isOwnersApp(c)) {
    return text("his phone or Mac app only", FORBIDDEN);
  }
  return isOverMacLink(c.env, c.req.raw)
    ? undefined
    : text("over the Mac link only", FORBIDDEN);
};

/** One POST of this file's: refused for anyone else, its body checked, what it did or Life's own words why not. */
const post =
  <T>(schema: z.ZodType<T>, run: (body: T) => Promise<object>) =>
  async (c: Context<Admitted>): Promise<Response> => {
    const refused = refusalOf(c);
    if (refused) {
      return refused;
    }
    const body = schema.safeParse(await signInJsonOf(c));
    if (!body.success) {
      return text("not a sign-in", BAD_REQUEST);
    }
    try {
      return Response.json(await run(body.data), { headers: HEADERS });
    } catch (error: unknown) {
      return signInRefusalOf(error);
    }
  };

export const computerSignInRoutes = (
  signIn: PhoneSignIn = createPhoneSignIn()
): Hono<Admitted> => {
  const limit = bodyLimit({
    maxSize: BODY_BYTES,
    onError: (): Response => text("too large", TOO_LARGE),
  });
  return new Hono<Admitted>()
    .get("/computer-sign-in", async (c) => {
      const refused = refusalOf(c);
      if (refused) {
        return refused;
      }
      try {
        return Response.json(await signIn.offer(), { headers: HEADERS });
      } catch (error: unknown) {
        return signInRefusalOf(error);
      }
    })
    .post(
      "/computer-sign-in/start",
      limit,
      post(StartBody, (body) => signIn.start(body))
    )
    .post(
      "/computer-sign-in/finish",
      limit,
      post(FinishBody, async ({ callback, flow }) => {
        await signIn.finish(flow, callback);
        return { done: true };
      })
    )
    .post(
      "/computer-sign-in/cancel",
      limit,
      post(CancelBody, async ({ flow }) => {
        await signIn.cancel(flow);
        return { done: true };
      })
    );
};
