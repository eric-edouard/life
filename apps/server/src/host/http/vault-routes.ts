import type { Context } from "hono";
import { Hono } from "hono";

import { HEADERS, text } from "../connector/connector-http";
import type { OpRunner } from "../owner-requests/one-password-op";
import { defaultOpRunner } from "../owner-requests/one-password-op";
import { readOnePasswordStatus } from "../owner-requests/one-password-vault";
import { disconnectOnePasswordByHisWord } from "../owner-requests/sign-in-by-his-word";
import type { Admitted } from "./auth";
import { isHisPhone, signInBodyLimit, signInRefusalOf } from "./sign-in-routes";

// Vault 1Password status and disconnect routes (slice 3a): `GET /vault/1password` and
// `POST /vault/1password/disconnect`, his phone's app only (the `phone` claim), never in `read_settings`.

const FORBIDDEN = 403;

/** `GET /vault/1password` and `POST /vault/1password/disconnect`, his phone's app only. */
const vaultRoutes = (op: OpRunner = defaultOpRunner): Hono<Admitted> => {
  const limit = signInBodyLimit();
  return new Hono<Admitted>()
    .get("/vault/1password", async (c: Context<Admitted>) => {
      if (!isHisPhone(c)) {
        return text("his phone's app only", FORBIDDEN);
      }
      try {
        return Response.json(await readOnePasswordStatus(op), {
          headers: HEADERS,
        });
      } catch (error: unknown) {
        return signInRefusalOf(error);
      }
    })
    .post(
      "/vault/1password/disconnect",
      limit,
      async (c: Context<Admitted>) => {
        if (!isHisPhone(c)) {
          return text("his phone's app only", FORBIDDEN);
        }
        try {
          return Response.json(await disconnectOnePasswordByHisWord(op), {
            headers: HEADERS,
          });
        } catch (error: unknown) {
          return signInRefusalOf(error);
        }
      }
    );
};

export { vaultRoutes };
