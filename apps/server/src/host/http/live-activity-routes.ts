import type { Context } from "hono";
import { Hono } from "hono";
import type { z } from "zod";

import { oneAtATimePer } from "../../core/lock";
import {
  clearVoiceLiveActivityTokens,
  registerVoiceLiveActivityToken,
} from "../../phone-push/voice-server-push";
import {
  ActivityGeneration,
  ActivityRegistration,
  replaceActivityBinding,
} from "../connector/activity-binding";
import { HEADERS, text } from "../connector/connector-http";
import { isPairedToken, withOAuthState } from "../connector/oauth-store";
import type { Admitted } from "./auth";
import { requireOwnerRoute } from "./auth";
import { signInBodyLimit, signInJsonOf } from "./sign-in-routes";

const inOrder = oneAtATimePer();
const phone = requireOwnerRoute("phone", { macLink: true });

/** Recheck the grant under the revocation lock after reading the body. Voice may flush immediately on registration. */
function bind(
  c: Context<Admitted>,
  input:
    | z.infer<typeof ActivityRegistration>
    | z.infer<typeof ActivityGeneration>
) {
  const { clientId, extra } = c.get("auth");
  return withOAuthState<Response | undefined>((s) => {
    if (!extra || !isPairedToken(clientId, extra, s))
      return { result: text("phone revoked", 403) };
    const generation = replaceActivityBinding(
      clientId,
      s.grants?.[clientId]?.id,
      input
    );
    if (generation === undefined) return { result: undefined };
    return {
      result:
        "activityKey" in input
          ? Response.json({ generation }, { headers: HEADERS, status: 409 })
          : c.json({ cleared: true }, 200),
    };
  });
}

// Keep registration, immediate flush and clear ordered per phone. Never forward the key in voice's registration.
export const liveActivityRoutes = (
  register: typeof registerVoiceLiveActivityToken = registerVoiceLiveActivityToken,
  clear: typeof clearVoiceLiveActivityTokens = clearVoiceLiveActivityTokens
): Hono<Admitted> =>
  new Hono<Admitted>()
    .put(
      "/live-activity-token",
      phone,
      signInBodyLimit(),
      async (c: Context<Admitted>) => {
        const parsed = ActivityRegistration.safeParse(await signInJsonOf(c));
        if (!parsed.success) return text("not a live activity token", 400);
        const { clientId } = c.get("auth");
        return await inOrder(clientId, async () => {
          try {
            const refusal = bind(c, parsed.data);
            if (refusal) return refusal;
            const { askId, token } = parsed.data;
            if (
              await register({
                ...(askId === undefined ? {} : { askId }),
                clientId,
                token,
              })
            )
              return c.json({ stored: true }, 200);
          } catch {
            /* No request or secret in a refusal. */
          }
          return text("voice server unavailable", 502);
        });
      }
    )
    .delete(
      "/live-activity-token",
      phone,
      signInBodyLimit(),
      async (c: Context<Admitted>) => {
        const parsed = ActivityGeneration.safeParse(await signInJsonOf(c));
        if (!parsed.success) return text("not an activity generation", 400);
        const { clientId } = c.get("auth");
        return await inOrder(clientId, async () => {
          try {
            const refusal = bind(c, parsed.data);
            if (refusal) return refusal;
            if (await clear(clientId)) return c.json({ cleared: true }, 200);
          } catch {
            /* No request or secret in a refusal. */
          }
          return text("voice server unavailable", 502);
        });
      }
    );
