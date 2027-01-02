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
import { directIPhoneOf } from "../connector/activity-confirmation";
import {
  needsActivityProof,
  openActivityRequest,
} from "../connector/activity-direct";
import { HEADERS, text } from "../connector/connector-http";
import { isOverMacLink } from "../connector/mac-link";
import { isPairedToken, withOAuthState } from "../connector/oauth-store";
import type { Admitted } from "./auth";
import { requireOwnerRoute } from "./auth";
import { jsonBodyLimit, readJsonBody } from "./owner-route-helpers";

const inOrder = oneAtATimePer();

/** Check the grant, consume any direct request counter and persist the binding before Voice can flush. */
function bind(c: Context<Admitted>, raw: unknown) {
  const { clientId, extra } = c.get("auth");
  const method = c.req.method;
  const linked = isOverMacLink(c.env, c.req.raw);
  return withOAuthState<
    | Response
    | {
        input: z.infer<typeof ActivityRegistration | typeof ActivityGeneration>;
        reply: (status: number, body: object) => Response;
      }
  >((s) => {
    if (!extra || !isPairedToken(clientId, extra, s))
      return { result: text("phone revoked", 403) };
    const grant = s.grants?.[clientId]?.id;
    const confirmation =
      method === "POST" ? directIPhoneOf(s, clientId) : undefined;
    if (method === "POST" && (linked || !confirmation))
      return { result: text("not a direct phone", 403) };
    const direct =
      !linked && grant !== undefined
        ? openActivityRequest(
            grant,
            clientId,
            method,
            raw,
            confirmation?.origin
          )
        : undefined;
    if (!linked && !direct)
      return { result: text("protected registration required", 403) };
    const reply = (status: number, body: object) =>
      Response.json(direct ? direct.seal(status, body) : body, {
        headers: HEADERS,
        status,
      });
    if (method === "POST")
      return {
        result:
          direct?.expired === true
            ? reply(410, { expired: true })
            : reply(200, { confirmed: true }),
      };
    const schema = method === "PUT" ? ActivityRegistration : ActivityGeneration;
    const parsed = schema.safeParse(direct ? direct.input : raw);
    if (!parsed.success) return { result: reply(400, {}) };
    const input = parsed.data;
    const generation = replaceActivityBinding(clientId, grant, input);
    if (generation !== undefined)
      return {
        result:
          "activityKey" in input
            ? reply(409, { generation })
            : reply(200, { cleared: true }),
      };
    return { result: { input, reply } };
  });
}

// Keep registration, immediate flush and clear ordered per phone. Never forward the key in voice's registration.
export const liveActivityRoutes = (
  register: typeof registerVoiceLiveActivityToken = registerVoiceLiveActivityToken,
  clear: typeof clearVoiceLiveActivityTokens = clearVoiceLiveActivityTokens
): Hono<Admitted> =>
  new Hono<Admitted>()
    .get("/live-activity-token", requireOwnerRoute("phone"), (c) => {
      const { clientId, extra } = c.get("auth");
      return withOAuthState((s) => {
        if (!extra || !isPairedToken(clientId, extra, s))
          return { result: text("phone revoked", 403) };
        const phone = directIPhoneOf(s, clientId);
        const confirmationRequired =
          phone !== undefined && needsActivityProof(phone.grant);
        return {
          result:
            confirmationRequired === undefined
              ? text("confirmation unavailable", 503)
              : Response.json({ confirmationRequired }, { headers: HEADERS }),
        };
      });
    })
    .on(
      ["PUT", "DELETE", "POST"],
      "/live-activity-token",
      requireOwnerRoute("phone"),
      jsonBodyLimit(),
      async (c: Context<Admitted>) => {
        const raw = await readJsonBody(c);
        const { clientId } = c.get("auth");
        return await inOrder(clientId, async () => {
          try {
            const bound = bind(c, raw);
            if (bound instanceof Response) return bound;
            const { input, reply } = bound;
            try {
              if ("activityKey" in input) {
                const { askId, token } = input;
                if (
                  await register({
                    ...(askId === undefined ? {} : { askId }),
                    clientId,
                    token,
                  })
                )
                  return reply(200, { stored: true });
              } else if (await clear(clientId)) {
                return reply(200, { cleared: true });
              }
            } catch {
              // Voice failures must also be authenticated.
            }
            return reply(502, {});
          } catch {
            return text("voice server unavailable", 502);
          }
        });
      }
    );
