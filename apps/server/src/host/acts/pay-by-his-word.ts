import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import { readOpenAssignmentWork } from "../../agent-service-reads/assignment-power";
import { clock, MIN } from "../../core/clock";
import { notDone } from "../../core/refused";
import { answerRequestForOwner } from "../../memory/needs-owner/answer-owner-request";
import { withdrawChangedCheckout } from "../../memory/needs-owner/submit-owner-request";
import { recordPurchaseResult } from "../../memory/owner-requests/owner-request-after-answer";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { SubmittedRequestId } from "../../memory/refs/refs";
import { readOpenRequestForOwner } from "../open-requests/open-requests";
import {
  CheckoutChanged,
  withPaymentBrowser,
} from "../platform/browser-sessions";
import { CardPart, typeCard } from "../platform/card-field";
import { checkCheckout, readReceipt } from "../platform/checkout";

export const Approval = z.strictObject({
  ref: SubmittedRequestId,
  cardVersion: z.string().regex(/^[0-9a-f]{16}$/u),
  parts: z
    .array(CardPart)
    .min(2)
    .max(4)
    .refine(
      (parts) =>
        new Set(parts.map((p) => p.part)).size === parts.length &&
        ["number", "expiry"].every((name) => parts.some((p) => p.part === name))
    ),
});
export { CheckoutChanged } from "../platform/browser-sessions";
let running = false;
const unknown = { outcome: "unknown" as const };
export function payByHisWord(approval: z.infer<typeof Approval>) {
  const bank = Promise.withResolvers<{ outcome: "bankCheck" }>();
  return Promise.race([
    runPurchase(approval, () => bank.resolve({ outcome: "bankCheck" })),
    bank.promise,
  ]);
}
async function runPurchase(
  { cardVersion, parts, ref }: z.infer<typeof Approval>,
  onBank: () => void
) {
  if (running) throw notDone("Another purchase is in progress.");
  running = true;
  const attempt = { recorded: false };
  try {
    const card = await readOpenRequestForOwner(ref);
    const stored = readAll().get(ref);
    const need = stored?.needs?.find((n) => n.kind === "purchase");
    const option = stored?.options.find((o) => o.pays);
    const assignment = stored?.assignment;
    const number = parts.find((p) => p.part === "number");
    if (
      !stored ||
      !need?.checkout ||
      !option ||
      assignment === undefined ||
      !number ||
      card.cardVersion !== cardVersion
    )
      throw notDone("Open the current purchase on your phone.");
    const checkout = need.checkout;
    const deadline = Date.parse(stored.deadline);
    const current = async () => {
      if (
        deadline <= clock().getTime() ||
        (await readOpenAssignmentWork(assignment))?.power !== "full"
      )
        throw notDone("The purchase expired or its task ended.");
    };
    await current();
    return await withPaymentBrowser(
      need.browser,
      assignment,
      async (b, hand, alive) => {
        const check = async () => {
          await current();
          if (!alive()) throw notDone("The browser closed.");
          await checkCheckout(b, need).catch(() => {
            throw new CheckoutChanged(need.total);
          });
        };
        const purchase = {
          assignment,
          kind: "automatic" as const,
          browser: need.browser,
          item: need.item,
          seller: checkout.seller,
          amount: need.amount,
          currency: need.currency,
          lastFour: number.value.slice(-4),
        };
        const record = async (kind: "automatic" | "hand") => {
          await check();
          await answerRequestForOwner(
            card,
            { cardVersion, options: [option.id] },
            "connector",
            {
              onStep: (step) => {
                if (step === "recorded") attempt.recorded = true;
              },
              purchase:
                kind === "automatic"
                  ? purchase
                  : {
                      kind,
                      browser: need.browser,
                      assignment,
                      seller: checkout.seller,
                    },
            }
          );
          if (!attempt.recorded) throw notDone("The payment could not start.");
          await check();
        };
        const result = async () => {
          await check();

          const until = Math.min(deadline, clock().getTime() + 30000);
          const mayGoOn = () =>
            alive() && !b.shopping.isBlocked() && clock().getTime() < until;
          const filled = await typeCard(b.send, parts, mayGoOn, {
            beforeValue: async () =>
              attempt.recorded ? await check() : await record("automatic"),
            origin: new URL(checkout.address).origin,
            local: b.shopping.local,
          });
          if (!attempt.recorded && mayGoOn()) {
            await record("hand");
            await hand();
            return { outcome: "hand" as const, attempt: need.browser };
          }
          if (
            !mayGoOn() ||
            !filled.includes("number") ||
            !filled.includes("expiry") ||
            (parts.some((p) => p.part === "code") && !filled.includes("code"))
          )
            return unknown;
          await delay(500);
          await check();
          if (!mayGoOn()) return unknown;
          await checkCheckout(b, need, true, async () => {
            await current();
            return mayGoOn();
          });
          const receipt = async () =>
            await readReceipt(b, need).catch(() => unknown);
          let bank = false;
          let end = clock().getTime() + 45000;
          while (alive() && clock().getTime() < end) {
            await delay(bank ? 1000 : 250);
            const read = await receipt();
            if (read.outcome === "paid") return read;
            if (!bank && read.outcome === "bankCheck") {
              await recordPurchaseResult(ref, "bankCheck");
              onBank();
              bank = true;
              end = clock().getTime() + 10 * MIN;
            }
          }
          return unknown;
        };
        const final = await result().catch(async (error: unknown) => {
          if (!attempt.recorded && error instanceof CheckoutChanged) {
            await current();
            await withdrawChangedCheckout(ref, cardVersion);
            throw error;
          }
          return unknown;
        });
        if (!attempt.recorded) throw notDone("The payment could not start.");
        await recordPurchaseResult(
          ref,
          final.outcome === "hand" ? "unknown" : final.outcome
        );
        return final;
      }
    );
  } catch (error) {
    // Once the attempt is durable, even a failed result write or browser shutdown cannot prove nonpayment.
    if (attempt.recorded) return unknown;
    throw error;
  } finally {
    running = false;
  }
}
