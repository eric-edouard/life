import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";

import { HEADERS, text } from "../connector/connector-http";
import { handleBrowserTurn } from "../site-sign-in/owner-browser-turns";
import type { Admitted } from "./auth";
import {
  isOwnersApp,
  signInBodyLimit,
  signInJsonOf,
  signInRefusalOf,
} from "./sign-in-routes";

// Unified route for every moment the owner acts directly in a browser of Life's (`POST /browser-turn`), his phone or
// Mac app only (`isOwnersApp`). Replaces `POST /sign-in/captcha`; no agent, connector tool, satellite, or local key
// can reach it.

const BAD_REQUEST = 400;
const FORBIDDEN = 403;
const MAX_FIELD = 512;

const FiniteCoord = z.number().finite();

const BrowserTurnActionBody = z.discriminatedUnion("kind", [
  z
    .object({
      generation: z.string().min(1).max(MAX_FIELD),
      kind: z.literal("press"),
      x: FiniteCoord,
      y: FiniteCoord,
    })
    .strict(),
  z
    .object({
      fromX: FiniteCoord,
      fromY: FiniteCoord,
      generation: z.string().min(1).max(MAX_FIELD),
      kind: z.literal("drag"),
      toX: FiniteCoord,
      toY: FiniteCoord,
    })
    .strict(),
]);

const BrowserTurnBody = z
  .object({
    action: BrowserTurnActionBody.optional(),
    cardVersion: z.string().min(1).max(MAX_FIELD),
    ref: z.string().min(1).max(MAX_FIELD),
  })
  .strict();

/** `POST /browser-turn`: one owner-app-only route for all browser turns (sign-in CAPTCHA and public page CAPTCHA). */
export const browserTurnRoutes = (): Hono<Admitted> => {
  const limit = signInBodyLimit();
  return new Hono<Admitted>().post(
    "/browser-turn",
    limit,
    async (c: Context<Admitted>) => {
      if (!isOwnersApp(c)) {
        return text("his phone or Mac app only", FORBIDDEN);
      }
      const body = BrowserTurnBody.safeParse(await signInJsonOf(c));
      if (!body.success) {
        return text("not a browser turn", BAD_REQUEST);
      }
      try {
        return Response.json(await handleBrowserTurn(body.data), {
          headers: HEADERS,
        });
      } catch (error: unknown) {
        return signInRefusalOf(error);
      }
    }
  );
};
