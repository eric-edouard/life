import { Hono } from "hono";
import { z } from "zod";

import { HEADERS } from "../connector/connector-http";
import type { OpRunner } from "../site-sign-in/one-password-op";
import { defaultOpRunner } from "../site-sign-in/one-password-op";
import { readOnePasswordStatus } from "../site-sign-in/one-password-vault";
import {
  disconnectOnePasswordByHisWord,
  setAutoSignInByHisWord,
} from "../site-sign-in/sign-in-by-his-word";
import { type Admitted, requireOwnerRoute } from "./auth";
import {
  jsonBodyLimit,
  jsonPost,
  refusalResponse,
} from "./owner-route-helpers";

// Vault 1Password status, disconnect and auto sign-in switch routes: `GET /vault/1password`,
// `POST /vault/1password/disconnect`, and `POST /vault/1password/auto-sign-in`, his phone or Mac app only, never in `read_settings`.

const AutoSignInBody = z.object({ enabled: z.boolean() }).strict();

/** `GET /vault/1password`, `POST /vault/1password/disconnect`, and `POST /vault/1password/auto-sign-in`, his phone or Mac app only. */
const vaultRoutes = (op: OpRunner = defaultOpRunner): Hono<Admitted> => {
  const owner = requireOwnerRoute("phoneOrMac");
  const limit = jsonBodyLimit();
  return new Hono<Admitted>()
    .get("/vault/1password", owner, async () => {
      try {
        return Response.json(await readOnePasswordStatus(op), {
          headers: HEADERS,
        });
      } catch (error: unknown) {
        return refusalResponse(error);
      }
    })
    .post("/vault/1password/disconnect", owner, limit, async () => {
      try {
        return Response.json(await disconnectOnePasswordByHisWord(op), {
          headers: HEADERS,
        });
      } catch (error: unknown) {
        return refusalResponse(error);
      }
    })
    .post(
      "/vault/1password/auto-sign-in",
      owner,
      limit,
      jsonPost(AutoSignInBody, "not an auto sign-in setting", (b) =>
        setAutoSignInByHisWord(b.enabled, op)
      )
    );
};

export { vaultRoutes };
