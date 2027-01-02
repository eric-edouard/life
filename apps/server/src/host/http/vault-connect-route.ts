import { Hono } from "hono";
import { z } from "zod";

import type { OpRunner } from "../site-sign-in/one-password-op";
import { defaultOpRunner } from "../site-sign-in/one-password-op";
import { connectOnePasswordByHisWord } from "../site-sign-in/sign-in-by-his-word";
import { type Admitted, requireOwnerRoute } from "./auth";
import { jsonBodyLimit, jsonPost } from "./owner-route-helpers";

// The Connect route (`POST /vault/1password/connect`): owner-app, his ruling D4 of 18 Dec 2026: the token is pasted in his app.
// The token is verified with `op vault list`, written only to `SECRETS.onePassword` (0600) on success, and scrubbed
// from every error.

const MAX_TOKEN = 4096;

const ConnectBody = z
  .object({
    token: z.string().min(1).max(MAX_TOKEN),
  })
  .strict();

/** `POST /vault/1password/connect`, his phone or Mac app only (his ruling D4). */
const vaultConnectRoute = (op: OpRunner = defaultOpRunner): Hono<Admitted> =>
  new Hono<Admitted>().post(
    "/vault/1password/connect",
    requireOwnerRoute("phoneOrMac"),
    jsonBodyLimit(),
    jsonPost(
      ConnectBody,
      "not a 1Password token",
      (b) => connectOnePasswordByHisWord(b.token, op),
      { secretsOf: (b) => [b.token, b.token.trim()] }
    )
  );

export { vaultConnectRoute };
