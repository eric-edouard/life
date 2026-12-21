import { z } from "zod";

import { sliceWellFormedOf } from "../core/clip-words";
import { redact } from "../core/redact";
import type { IntegrationTerms } from "../wire/integration";

// The payments contract: what a payment is to Life (`Payment`) and where it comes from (`PaymentsBackend`). Money is
// the backend's to decide (whose money, what counts, the category); Life only places a payment in his day.
// `backend.ts` picks this install's one.

const ACCOUNT_CHARS = 40;

/** A payment's account label sanitized for reads and model payloads: single-line, redacted, clipped to `ACCOUNT_CHARS`. */
export const paymentAccountOf = (
  account: string | null | undefined
): string | undefined => {
  const clean = account?.replaceAll(/\s+/gu, " ").trim();
  if (clean === undefined || clean.length === 0) {
    return undefined;
  }
  const safe = redact(clean);
  return safe.length > ACCOUNT_CHARS
    ? `${sliceWellFormedOf(safe, ACCOUNT_CHARS - 1)}…`
    : safe;
};

/** A payment as every backend gives it: signed (negative is money out), money in included. */
export const Payment = z.object({
  /** The bank or wallet account the payment came from, when the backend names it (sanitized). */
  account: z
    .string()
    .transform((value) => paymentAccountOf(value))
    .nullable()
    .optional(),
  amount: z.number(),
  category: z.string().nullable(),
  currency: z.string(),
  /** Its booking day (YYYY-MM-DD), when no time is known. */
  date: z.iso.date(),
  /** The amount in EUR, at the backend's rate. */
  eur: z.number(),
  id: z.string(),
  merchant: z.string(),
  /** What it was, in words, as the backend knows it (his answer or a sure guess), or null: then Life's day is the clue. */
  note: z.string().nullable(),
  /** When it was paid (an instant with its offset), or null when the bank gives only the day. */
  paidAt: z.iso.datetime({ offset: true }).nullable(),
  /** Whether it counts in his spending (the backend's rule): not income, not money held for someone else. */
  spending: z.boolean(),
});
export type Payment = z.infer<typeof Payment>;

/** When a backend last read his banks without a failure (null: never yet), and its last bank error (null: it worked). */
export const PaymentsSync = z.object({
  error: z.string().nullable(),
  okAt: z.iso.datetime({ offset: true }).nullable(),
});
export type PaymentsSync = z.infer<typeof PaymentsSync>;

export interface PaymentsBackend {
  /** The payments booked from `from` to `to` (YYYY-MM-DD, both included); a read past `timeoutMs` fails. */
  between: (
    from: string,
    to: string,
    o?: { timeoutMs?: number }
  ) => Promise<Payment[]>;
  /** Its terms as the Payments integration: what it is good for and what leaves the computer. */
  integration: IntegrationTerms;
  /** Its last bank read (`PaymentsSync`): the Payments row's health; a read past `timeoutMs` fails. */
  readSync: (o?: { timeoutMs?: number }) => Promise<PaymentsSync>;
}

/** Copies a payment with its `account` redacted and clipped when present. */
export const sanitizePaymentAccount = (p: Payment): Payment =>
  p.account === undefined ? p : { ...p, account: paymentAccountOf(p.account) };

/** A payment as one line of its own record's words: its day, merchant and signed amount (and sanitized account when named). Pure. */
export const paymentLineOf = (p: Payment): string => {
  const account = paymentAccountOf(p.account);
  const suffix = account === undefined ? "" : ` (${account})`;
  return `${p.date} ${p.merchant} ${p.amount} ${p.currency}${suffix}`;
};
