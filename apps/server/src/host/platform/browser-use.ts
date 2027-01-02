import { z } from "zod";

// What `life browser` asks of a browser that stays open between its commands. The browser lives in the gateway
// (`browser-sessions.ts`), since an agent's shell ends every process a command leaves: `POST /browser/use`.

const SessionId = z.string().regex(/^web_[0-9a-f]{16}$/u);
/** An element's id in the page's tree, as Stagehand gives it. */
const ElementRef = z.string().regex(/^\d+-\d+$/u);
const WebUrl = z.url({ protocol: /^https?$/u });

export const BrowserUse = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("start"),
      url: WebUrl,
    })
    .strict(),
  z
    .object({
      checkoutUrl: z.string().optional(),
      id: SessionId,
      inAppCheckout: z.literal(true).optional(),
      kind: z.literal("hand"),
    })
    .strict()
    .refine(
      (u) => u.checkoutUrl === undefined || u.inAppCheckout === undefined,
      "pass either checkoutUrl or inAppCheckout, not both"
    ),
  z
    .object({
      expectedItems: z.array(z.string()).optional(),
      expectedTotal: z.string().optional(),
      id: SessionId,
      kind: z.literal("verifyCheckout"),
    })
    .strict(),
  /** The page shows a CAPTCHA: the owner solves it from a card, then the browser is the agent's again. */
  z.object({ id: SessionId, kind: z.literal("captcha") }).strict(),
  z
    .object({
      from: z.number().int().positive().optional(),
      id: SessionId,
      kind: z.literal("look"),
    })
    .strict(),
  z
    .object({ id: SessionId, kind: z.literal("click"), ref: ElementRef })
    .strict(),
  z
    .object({
      id: SessionId,
      kind: z.literal("type"),
      ref: ElementRef,
      text: z.string(),
    })
    .strict(),
  z
    .object({
      id: SessionId,
      kind: z.literal("select"),
      option: z.string().min(1),
      ref: ElementRef,
    })
    .strict(),
  z
    .object({ id: SessionId, key: z.string().min(1), kind: z.literal("press") })
    .strict(),
  z.object({ id: SessionId, kind: z.literal("goto"), url: WebUrl }).strict(),
  z.object({ id: SessionId, kind: z.literal("back") }).strict(),
  z.object({ id: SessionId, kind: z.literal("screenshot") }).strict(),
  z.object({ id: SessionId, kind: z.literal("close") }).strict(),
]);
export type BrowserUse = z.infer<typeof BrowserUse>;

/** What a use gives back: the page in words, or its picture. */
export const BrowserUseAnswer = z.union([
  z.object({ error: z.string() }),
  z.object({ image: z.base64() }),
  z.object({ text: z.string() }),
]);
export type BrowserUseAnswer = z.infer<typeof BrowserUseAnswer>;
