// Unlock from iPhone's two routes (his yes of 23 Dec 2026): his phone's app alone (the `phone` claim) and over the Mac
// link alone, checked before a body is read. Never a connector tool, never an agent, never another paired app.

import { Hono } from "hono";
import { z } from "zod";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { HEADERS, liftIdleLimit, text } from "../connector/connector-http";
import { withdrawOpenUnlockAsks } from "../owner-requests/unlock-host-ask";
import { createUnlockSession } from "../remote-control/unlock-session";
import type { Admitted } from "./auth";
import { requireOwnerRoute } from "./auth";
import { jsonBodyLimit, readJsonBody } from "./owner-route-helpers";

const BAD_REQUEST = 400;
const BODY_BYTES = 1024;
/** The phone's sealed password, always this size (`UnlockSeal.sealedBytes`, Swift): 32 of key, 256 padded, 16 of tag. */
export const SEALED_BYTES = 304;

const Sealed = z
  .object({ sealed: z.base64() })
  .strict()
  .transform(({ sealed }) => Buffer.from(sealed, "base64"))
  .refine((bytes) => bytes.length === SEALED_BYTES);

/** `POST /unlock/start` and `POST /unlock/finish`. */
export const unlockRoutes = (
  session = createUnlockSession(),
  settleAlreadyUnlocked: () => Promise<unknown> = withdrawOpenUnlockAsks
): Hono<Admitted> => {
  const limit = jsonBodyLimit(BODY_BYTES);
  const phoneOnly = requireOwnerRoute("phone", { macLink: true });
  const settleIfNotLocked = async (why: string | undefined) => {
    if (why !== "not-locked") {
      return;
    }
    await settleAlreadyUnlocked().catch((error: unknown) =>
      log("run.error", { ...errorOf(error), step: "unlock.settle-open" })
    );
  };
  return new Hono<Admitted>()
    .post("/unlock/start", phoneOnly, async () => {
      const answer = await session.start();
      if (answer.status === "refused") {
        await settleIfNotLocked(answer.why);
      }
      return Response.json(answer, { headers: HEADERS });
    })
    .post("/unlock/finish", phoneOnly, limit, async (c) => {
      const sealed = Sealed.safeParse(await readJsonBody(c));
      if (!sealed.success) {
        return text("not a sealed password", BAD_REQUEST);
      }
      // The answer may take as long as the helper's own limit.
      liftIdleLimit(c);
      const answer = await session.finish(sealed.data);
      if (answer.outcome === "refused") {
        await settleIfNotLocked(answer.why);
      }
      return Response.json(answer, { headers: HEADERS });
    });
};
