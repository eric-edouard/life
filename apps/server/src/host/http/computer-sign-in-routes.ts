import { Hono } from "hono";
import { z } from "zod";

import { HEADERS } from "../connector/connector-http";
import type { PhoneSignIn } from "../setup/phone-sign-in";
import { createPhoneSignIn } from "../setup/phone-sign-in";
import type { Admitted } from "./auth";
import { requireOwnerRoute } from "./auth";
import {
  jsonBodyLimit,
  jsonPost,
  refusalResponse,
} from "./owner-route-helpers";

// The computer's own AI and Google sign-ins finished on his phone (his "Yes, to all" of 23 Dec 2026, power 5):
// `GET /computer-sign-in`, `POST /computer-sign-in/start`, `/finish` and `/cancel`, his phone or Mac app only and over the
// Mac link only. Never a connector tool, never an agent. The page's address and where it ended are never logged, kept
// or put in an error.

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

export const computerSignInRoutes = (
  signIn: PhoneSignIn = createPhoneSignIn()
): Hono<Admitted> => {
  const limit = jsonBodyLimit(BODY_BYTES);
  const ownersOnly = requireOwnerRoute("phoneOrMac", { macLink: true });
  return new Hono<Admitted>()
    .get("/computer-sign-in", ownersOnly, async () => {
      try {
        return Response.json(await signIn.offer(), { headers: HEADERS });
      } catch (error: unknown) {
        return refusalResponse(error);
      }
    })
    .post(
      "/computer-sign-in/start",
      ownersOnly,
      limit,
      jsonPost(StartBody, "not a sign-in", (body) => signIn.start(body))
    )
    .post(
      "/computer-sign-in/finish",
      ownersOnly,
      limit,
      jsonPost(FinishBody, "not a sign-in", async ({ callback, flow }) => {
        await signIn.finish(flow, callback);
        return { done: true };
      })
    )
    .post(
      "/computer-sign-in/cancel",
      ownersOnly,
      limit,
      jsonPost(CancelBody, "not a sign-in", async ({ flow }) => {
        await signIn.cancel(flow);
        return { done: true };
      })
    );
};
