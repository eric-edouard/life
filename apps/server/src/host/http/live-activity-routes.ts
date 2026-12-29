import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";

import {
  clearVoiceLiveActivityTokens,
  registerVoiceLiveActivityToken,
} from "../../phone-push/voice-server-push";
import { text } from "../connector/connector-http";
import type { Admitted } from "./auth";
import { isHisPhone, signInBodyLimit, signInJsonOf } from "./sign-in-routes";

// `PUT /live-activity-token` & `DELETE /live-activity-token`: registers or clears a paired phone's Live Activity push
// tokens (push-to-start when `askId` is omitted, or one ask's activity token when given), his phone's app only.
// Derives `clientId` strictly from the verified OAuth token (never the body) and forwards to the voice server.

const BAD_REQUEST = 400;
const BAD_GATEWAY = 502;
const FORBIDDEN = 403;
const OK = 200;
const PUSH_TOKEN = /^[0-9a-f]{32,512}$/i;

const LiveActivityTokenBody = z
  .object({
    askId: z.uuid().optional(),
    token: z.string().regex(PUSH_TOKEN),
  })
  .strict();

export const liveActivityRoutes = (
  register: typeof registerVoiceLiveActivityToken = registerVoiceLiveActivityToken,
  clear: typeof clearVoiceLiveActivityTokens = clearVoiceLiveActivityTokens
): Hono<Admitted> =>
  new Hono<Admitted>()
    .put(
      "/live-activity-token",
      signInBodyLimit(),
      async (c: Context<Admitted>) => {
        if (!isHisPhone(c)) {
          return text("his phone's app only", FORBIDDEN);
        }
        const parsed = LiveActivityTokenBody.safeParse(await signInJsonOf(c));
        if (!parsed.success) {
          return text("not a live activity token", BAD_REQUEST);
        }
        const { clientId } = c.get("auth");
        try {
          const stored = await register({
            ...(parsed.data.askId === undefined
              ? {}
              : { askId: parsed.data.askId }),
            clientId,
            token: parsed.data.token,
          });
          if (!stored) {
            return text("voice server unavailable", BAD_GATEWAY);
          }
          return c.json({ stored: true }, OK);
        } catch {
          return text("voice server unavailable", BAD_GATEWAY);
        }
      }
    )
    .delete("/live-activity-token", async (c: Context<Admitted>) => {
      if (!isHisPhone(c)) {
        return text("his phone's app only", FORBIDDEN);
      }
      const { clientId } = c.get("auth");
      try {
        const cleared = await clear(clientId);
        if (!cleared) {
          return text("voice server unavailable", BAD_GATEWAY);
        }
        return c.json({ cleared: true }, OK);
      } catch {
        return text("voice server unavailable", BAD_GATEWAY);
      }
    });
