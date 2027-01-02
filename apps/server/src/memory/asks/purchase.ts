import { z } from "zod";

const words = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const browser = z.string().regex(/^web_[0-9a-f]{16}$/u);
const price = {
  amount: z.int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/u),
};

/** The worker names visible evidence. Only the gateway supplies the checkout. */
export const Purchase = z.strictObject({
  ...price,
  browser,
  kind: z.literal("purchase"),
  item: words,
  variant: words.optional(),
  quantity: words,
  row: z.string().regex(/^\d+-\d+$/u),
  total: words,
  button: z.string().regex(/^\d+-\d+$/u),
  checkout: z
    .strictObject({
      earlierTotal: words.optional(),
      seller: words,
      address: z.url(),
      amounts: z.array(words),
      button: words,
      picture: z.base64().min(1).max(800000),
      document: z.number(),
      path: z.string().min(1),
      rowPath: z.string().min(1),
      orderLine: words,
    })
    .optional(),
});
export type Purchase = z.infer<typeof Purchase>;
export const PurchaseAttempt = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("hand"),
    browser,
    assignment: words,
    seller: words,
  }),
  z.strictObject({
    kind: z.literal("automatic"),
    browser,
    assignment: words,
    seller: words,
    ...price,
    item: words,
    lastFour: z.string().regex(/^\d{4}$/u),
  }),
]);
export type PurchaseAttempt = z.infer<typeof PurchaseAttempt>;
export const PurchaseReport = z.strictObject({
  attempt: browser,
  outcome: z.enum(["paid", "notPaid"]),
});
export type PurchaseReport = z.infer<typeof PurchaseReport>;
