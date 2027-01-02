import { type Context, Hono } from "hono";
import { z } from "zod";

import { clock } from "../../core/clock";
import { HEADERS, liftIdleLimit, text } from "../connector/connector-http";
import { isOverMacLink } from "../connector/mac-link";
import { isPairedClient } from "../connector/oauth-store";
import { BROWSER_TURN_KEYS } from "../platform/browser-view";
import { CardPart } from "../platform/card-field";
import {
  fillBrowserTurnCard,
  handleBrowserTurn,
  handoffBrowserTurn,
  openBrowserTurnStream,
} from "../site-sign-in/owner-browser-turns";
import { type Admitted, requireOwnerRoute } from "./auth";
import {
  isHisPhone,
  jsonBodyLimit,
  jsonPost,
  refusalResponse,
} from "./owner-route-helpers";

// Unified routes for every moment the owner acts directly in a browser of Life's:
// - `POST /browser-turn` (`requireOwnerRoute("phoneOrMac")`, 8 KiB): sign-in CAPTCHAs, public CAPTCHAs, and one-way
//   full-page hand-overs.
// - `POST /browser-turn/card` (phone over Mac link ONLY, 1 KiB): types his saved card into that exact card's open
//   `mode: "page"` browser alone, with 4-point `mayGoOn` and secret scrubbing.

const BAD_REQUEST = 400;
const MAX_FIELD = 512;
const MAX_TEXT = 500;
const CARD_BYTES = 1024;
/** Phone waits ~8 s for card fill; the last CDP call may take 2 s past this. */
const CARD_MS = 5500;

const FiniteCoord = z.number().finite();
const SafeText = z
  .string()
  .min(1)
  .max(MAX_TEXT)
  // No NUL or C0/C1 control characters except newline (`\n`).
  .regex(/^[^\p{Cc}\n]*(?:\n[^\p{Cc}\n]*)*$/u);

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
  z
    .object({
      dx: FiniteCoord.min(-4000).max(4000),
      dy: FiniteCoord.min(-4000).max(4000),
      generation: z.string().min(1).max(MAX_FIELD),
      kind: z.literal("scroll"),
      x: FiniteCoord,
      y: FiniteCoord,
    })
    .strict(),
  z
    .object({
      generation: z.string().min(1).max(MAX_FIELD),
      kind: z.literal("text"),
      text: SafeText,
    })
    .strict(),
  z
    .object({
      generation: z.string().min(1).max(MAX_FIELD),
      key: z.enum(BROWSER_TURN_KEYS),
      kind: z.literal("key"),
    })
    .strict(),
  z
    .object({
      generation: z.string().min(1).max(MAX_FIELD),
      index: z.number().int().min(0).max(5000),
      kind: z.literal("select"),
    })
    .strict(),
  z
    .object({
      accept: z.boolean(),
      generation: z.string().min(1).max(MAX_FIELD),
      kind: z.literal("dialog"),
      promptText: z.string().max(MAX_TEXT).optional(),
    })
    .strict(),
  z
    .object({
      generation: z.string().min(1).max(MAX_FIELD),
      kind: z.literal("back"),
    })
    .strict(),
  z
    .object({
      generation: z.string().min(1).max(MAX_FIELD),
      kind: z.literal("closeTab"),
    })
    .strict(),
]);

const BrowserViewportBody = z
  .object({
    height: z.number().finite().min(320).max(1600),
    width: z.number().finite().min(280).max(800),
  })
  .strict();

const BrowserTurnBody = z
  .object({
    action: BrowserTurnActionBody.optional(),
    cardVersion: z.string().min(1).max(MAX_FIELD),
    ref: z.string().min(1).max(MAX_FIELD),
    viewport: BrowserViewportBody.optional(),
  })
  .strict();

const BrowserTurnCardBody = z
  .object({
    cardVersion: z.string().min(1).max(MAX_FIELD),
    isTapped: z.literal(true).optional(),
    parts: z.array(CardPart).min(1).max(4),
    ref: z.string().min(1).max(MAX_FIELD),
  })
  .strict()
  .refine(
    ({ isTapped, parts }) =>
      new Set(parts.map((p) => p.part)).size === parts.length &&
      (isTapped !== true || parts.length === 1)
  );

const BrowserTurnHandoffBody = z
  .object({
    cardVersion: z.string().min(1).max(MAX_FIELD),
    ref: z.string().min(1).max(MAX_FIELD),
  })
  .strict();

const BrowserTurnStreamDim = (min: number, max: number) =>
  z
    .string()
    .regex(/^\d+(?:\.\d+)?$/u)
    .transform(Number)
    .pipe(z.number().finite().min(min).max(max));

const BrowserTurnStreamQuery = z
  .object({
    cardVersion: z.string().min(1).max(MAX_FIELD),
    height: BrowserTurnStreamDim(320, 1600).optional(),
    ref: z.string().min(1).max(MAX_FIELD),
    width: BrowserTurnStreamDim(280, 800).optional(),
  })
  .strict();

/** `GET /browser-turn/stream`, `POST /browser-turn`, and `POST /browser-turn/card`: unified owner browser-turn routes. */
export const browserTurnRoutes = (
  deps: { isPaired?: (clientId: string) => boolean } = {}
): Hono<Admitted> => {
  const isPaired = deps.isPaired ?? isPairedClient;
  const owner = requireOwnerRoute("phoneOrMac");
  const limit = jsonBodyLimit();
  const phoneOverMacLink = requireOwnerRoute("phone", { macLink: true });
  return new Hono<Admitted>()
    .get("/browser-turn/stream", owner, async (c: Context<Admitted>) => {
      const query = BrowserTurnStreamQuery.safeParse(c.req.query());
      if (!query.success) {
        return text("not a browser turn stream", BAD_REQUEST);
      }
      const canFillCard = isHisPhone(c) && isOverMacLink(c.env, c.req.raw);
      const { clientId, expiresAt } = c.get("auth");
      const mayGoOn = (): boolean =>
        !c.req.raw.signal.aborted &&
        (expiresAt === undefined || clock().getTime() < expiresAt * 1000) &&
        isPaired(clientId);
      const { cardVersion, height, ref, width } = query.data;
      const viewport =
        width !== undefined || height !== undefined
          ? { height: height ?? 760, width: width ?? 400 }
          : undefined;
      try {
        const stream = await openBrowserTurnStream({
          canFillCard,
          cardVersion,
          mayGoOn,
          ref,
          signal: c.req.raw.signal,
          viewport,
        });
        liftIdleLimit(c);
        return new Response(stream.body, {
          headers: {
            ...HEADERS,
            "content-type": "application/octet-stream",
          },
        });
      } catch (error: unknown) {
        return refusalResponse(error);
      }
    })
    .post(
      "/browser-turn",
      owner,
      limit,
      jsonPost(BrowserTurnBody, "not a browser turn", (b, c) =>
        handleBrowserTurn({
          ...b,
          canFillCard: isHisPhone(c) && isOverMacLink(c.env, c.req.raw),
        })
      )
    )
    .post(
      "/browser-turn/card",
      phoneOverMacLink,
      jsonBodyLimit(CARD_BYTES),
      jsonPost(BrowserTurnCardBody, "not a card", async (b, c) => {
        const { clientId, expiresAt } = c.get("auth");
        const until = performance.now() + CARD_MS;
        const mayGoOn = (): boolean =>
          performance.now() < until &&
          !c.req.raw.signal.aborted &&
          (expiresAt === undefined || clock().getTime() < expiresAt * 1000) &&
          isPaired(clientId);
        const filled = await fillBrowserTurnCard({
          cardVersion: b.cardVersion,
          isTapped: b.isTapped === true,
          mayGoOn,
          parts: b.parts,
          ref: b.ref,
        });
        return { filled };
      })
    )
    .post(
      "/browser-turn/handoff",
      phoneOverMacLink,
      jsonBodyLimit(CARD_BYTES),
      jsonPost(
        BrowserTurnHandoffBody,
        "not a checkout handoff",
        async (b, c) => {
          const { clientId, expiresAt } = c.get("auth");
          const mayGoOn = (): boolean =>
            !c.req.raw.signal.aborted &&
            (expiresAt === undefined || clock().getTime() < expiresAt * 1000) &&
            isPaired(clientId);
          return await handoffBrowserTurn({
            cardVersion: b.cardVersion,
            mayGoOn,
            ref: b.ref,
          });
        }
      )
    );
};
