import { z } from "zod";
import type { IntegrationTerms } from "../records/integration";

// The payments contract: what a payment is to Life (`Payment`) and where it comes from (`PaymentsBackend`). Money is
// the backend's to decide (whose money, what counts, the category); Life only places a payment in his day.
// `backend.ts` picks this install's one.

/** A payment as every backend gives it: signed (negative is money out), money in included. */
export const Payment = z.object({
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

/** A payment as one line of its own record's words: its day, merchant and signed amount. Pure. */
export const paymentLineOf = (p: Payment) =>
  `${p.date} ${p.merchant} ${p.amount} ${p.currency}`;
