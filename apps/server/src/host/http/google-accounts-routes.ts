import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";

import { HEADERS, text } from "../connector/connector-http";
import {
  readGoogleAccountsShown,
  removeGoogleAccount,
} from "../setup/google-accounts";
import type { Admitted } from "./auth";
import { requireOwnerRoute } from "./auth";
import {
  signInBodyLimit,
  signInJsonOf,
  signInRefusalOf,
} from "./sign-in-routes";

// His Google accounts, listed and removed from his own apps (his pick of 31 Dec 2026: a page of their own):
// `GET /google-accounts`, `POST /google-accounts/remove`, his phone or Mac app only and over the Mac link only. Adding
// one is the sign-in of `computer-sign-in-routes.ts`. Never a connector tool, never an agent.

const BAD_REQUEST = 400;

const RemoveBody = z.strictObject({
  address: z.string().trim().min(3).max(320),
});

export const googleAccountsRoutes = (
  read = readGoogleAccountsShown,
  remove = removeGoogleAccount
): Hono<Admitted> => {
  const ownersOnly = requireOwnerRoute("phoneOrMac", { macLink: true });
  const shown = async () => Response.json(await read(), { headers: HEADERS });
  return new Hono<Admitted>()
    .get("/google-accounts", ownersOnly, async () => {
      try {
        return await shown();
      } catch (error: unknown) {
        return signInRefusalOf(error);
      }
    })
    .post(
      "/google-accounts/remove",
      ownersOnly,
      signInBodyLimit(),
      async (c: Context<Admitted>) => {
        const body = RemoveBody.safeParse(await signInJsonOf(c));
        if (!body.success) {
          return text("not a Google account", BAD_REQUEST);
        }
        try {
          await remove(body.data.address);
          return Response.json({ done: true }, { headers: HEADERS });
        } catch (error: unknown) {
          return signInRefusalOf(error);
        }
      }
    );
};
