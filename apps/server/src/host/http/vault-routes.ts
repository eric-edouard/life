import { Hono } from "hono";

import { HEADERS } from "../connector/connector-http";
import type { OpRunner } from "../site-sign-in/one-password-op";
import { defaultOpRunner } from "../site-sign-in/one-password-op";
import { readOnePasswordStatus } from "../site-sign-in/one-password-vault";
import { disconnectOnePasswordByHisWord } from "../site-sign-in/sign-in-by-his-word";
import { type Admitted, requireOwnerRoute } from "./auth";
import { signInBodyLimit, signInRefusalOf } from "./sign-in-routes";

// Vault 1Password status and disconnect routes (slice 3a): `GET /vault/1password` and
// `POST /vault/1password/disconnect`, his phone or Mac app only, never in `read_settings`.

/** `GET /vault/1password` and `POST /vault/1password/disconnect`, his phone or Mac app only. */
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
    });
};

export { vaultRoutes };
