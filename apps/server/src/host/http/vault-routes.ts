import type { Context } from "hono";
import { Hono } from "hono";

import { HEADERS, text } from "../connector/connector-http";
import type { OpRunner } from "../site-sign-in/one-password-op";
import { defaultOpRunner } from "../site-sign-in/one-password-op";
import { readOnePasswordStatus } from "../site-sign-in/one-password-vault";
import { disconnectOnePasswordByHisWord } from "../site-sign-in/sign-in-by-his-word";
import type { Admitted } from "./auth";
import {
  isOwnersApp,
  signInBodyLimit,
  signInRefusalOf,
} from "./sign-in-routes";

// Vault 1Password status and disconnect routes (slice 3a): `GET /vault/1password` and
// `POST /vault/1password/disconnect`, his phone or Mac app only, never in `read_settings`.

const FORBIDDEN = 403;

/** `GET /vault/1password` and `POST /vault/1password/disconnect`, his phone or Mac app only. */
const vaultRoutes = (op: OpRunner = defaultOpRunner): Hono<Admitted> => {
  const limit = signInBodyLimit();
  return new Hono<Admitted>()
    .get("/vault/1password", async (c: Context<Admitted>) => {
      if (!isOwnersApp(c)) {
        return text("his phone or Mac app only", FORBIDDEN);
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
        if (!isOwnersApp(c)) {
          return text("his phone or Mac app only", FORBIDDEN);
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
