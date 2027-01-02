import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";

import { HEADERS, text } from "../connector/connector-http";
import type { OpRunner } from "../site-sign-in/one-password-op";
import { defaultOpRunner } from "../site-sign-in/one-password-op";
import { readOnePasswordStatus } from "../site-sign-in/one-password-vault";
import {
  disconnectOnePasswordByHisWord,
  setAutoSignInByHisWord,
} from "../site-sign-in/sign-in-by-his-word";
import { type Admitted, requireOwnerRoute } from "./auth";
import {
  signInBodyLimit,
  signInJsonOf,
  signInRefusalOf,
} from "./sign-in-routes";

// Vault 1Password status, disconnect and auto sign-in switch routes: `GET /vault/1password`,
// `POST /vault/1password/disconnect`, and `POST /vault/1password/auto-sign-in`, his phone or Mac app only, never in `read_settings`.

const BAD_REQUEST = 400;
const AutoSignInBody = z.object({ enabled: z.boolean() }).strict();

/** `GET /vault/1password`, `POST /vault/1password/disconnect`, and `POST /vault/1password/auto-sign-in`, his phone or Mac app only. */
const vaultRoutes = (op: OpRunner = defaultOpRunner): Hono<Admitted> => {
  const owner = requireOwnerRoute("phoneOrMac");
  const limit = signInBodyLimit();
  return new Hono<Admitted>()
    .get("/vault/1password", owner, async () => {
      try {
        return Response.json(await readOnePasswordStatus(op), {
          headers: HEADERS,
        });
      } catch (error: unknown) {
        return signInRefusalOf(error);
      }
    })
    .post("/vault/1password/disconnect", owner, limit, async () => {
      try {
        return Response.json(await disconnectOnePasswordByHisWord(op), {
          headers: HEADERS,
        });
      } catch (error: unknown) {
        return signInRefusalOf(error);
      }
    })
    .post(
      "/vault/1password/auto-sign-in",
      owner,
      limit,
      async (c: Context<Admitted>) => {
        const body = AutoSignInBody.safeParse(await signInJsonOf(c));
        if (!body.success) {
          return text("not an auto sign-in setting", BAD_REQUEST);
        }
        try {
          return Response.json(
            await setAutoSignInByHisWord(body.data.enabled, op),
            { headers: HEADERS }
          );
        } catch (error: unknown) {
          return signInRefusalOf(error);
        }
      }
    );
};

export { vaultRoutes };
