import { Hono } from "hono";
import { z } from "zod";

import { HEADERS } from "../connector/connector-http";
import {
  readGoogleAccountsShown,
  removeGoogleAccount,
} from "../setup/google-accounts";
import type { Admitted } from "./auth";
import { requireOwnerRoute } from "./auth";
import {
  jsonBodyLimit,
  jsonPost,
  refusalResponse,
} from "./owner-route-helpers";

// His Google accounts, listed and removed from his own apps (his pick of 31 Dec 2026: a page of their own):
// `GET /google-accounts`, `POST /google-accounts/remove`, his phone or Mac app only and over the Mac link only. Adding
// one is the sign-in of `computer-sign-in-routes.ts`. Never a connector tool, never an agent.

const RemoveBody = z.strictObject({
  address: z.string().trim().min(3).max(320),
});

export const googleAccountsRoutes = (
  read = readGoogleAccountsShown,
  remove = removeGoogleAccount
): Hono<Admitted> => {
  const ownersOnly = requireOwnerRoute("phoneOrMac", { macLink: true });
  return new Hono<Admitted>()
    .get("/google-accounts", ownersOnly, async () => {
      try {
        return Response.json(await read(), { headers: HEADERS });
      } catch (error: unknown) {
        return refusalResponse(error);
      }
    })
    .post(
      "/google-accounts/remove",
      ownersOnly,
      jsonBodyLimit(),
      jsonPost(RemoveBody, "not a Google account", async (b) => {
        await remove(b.address);
        return { done: true };
      })
    );
};
