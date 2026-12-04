import { MIN } from "../core/clock";
import { LIBRARY, readSlips, type Slip } from "../sources/photos";
import type { Decision } from "./decision-lines";
import { decisionsNow, settledAtOf } from "./decisions";
import { amountOf } from "./needs";
import { enabledSources } from "./sources";

// A payment card's slip (`payment-slip:<dec_id>`, `fetch`): the images in his Photos library that may be its bank's
// slip, for the asker to put on a draft to whoever asked for proof. Read when fetched, never stored.

/** The ref `fetch` opens for `card`'s slip, which `decision.answered` carries beside a paid card's `doneSeen`. */
export const slipRefOf = (card: string) => `payment-slip:${card}`;

/** A slip is saved from when the card was asked until this long after it was paid. */
const AFTER_PAID = 15 * MIN;

/** Whether `d` is a payment card he paid: Life saw the payment, or (payments off) he answered with its `looks` option alone. */
export const isPaidCardOf = (d: Decision) =>
  d.doneSeenBy === "payment" &&
  (d.state === "seen" ||
    (d.state === "answered" &&
      !d.answer?.note &&
      d.answer?.options.length === 1 &&
      d.options.some((o) => o.id === d.answer?.options[0] && o.looks)));

/** `card`'s slips, newest first, or why there are none (yet); a card that isn't a paid payment card is refused. */
export function readPaymentSlip(
  card: string,
  library = LIBRARY,
  decisions = decisionsNow()
): { slips: Slip[]; why?: string } | { refused: string } {
  const d = decisions.find((x) => x.id === card);
  if (!d) {
    return { refused: `no card ${card}` };
  }
  const amount = amountOf(d.needs);
  if (!(amount && d.doneSeenBy === "payment")) {
    return { refused: `${card} is not a payment card` };
  }
  const paidAt = settledAtOf(d);
  if (!(isPaidCardOf(d) && paidAt)) {
    return { refused: `${card} is not paid yet` };
  }
  if (!enabledSources().some((s) => s.name === "photos")) {
    return { slips: [], why: "the Photos source is off" };
  }
  try {
    const slips = readSlips(
      {
        amount: amount.value,
        from: new Date(d.at),
        until: new Date(Date.parse(paidAt) + AFTER_PAID),
      },
      library
    );
    return slips.length > 0
      ? { slips }
      : {
          slips,
          why: "none in Photos yet: the phone's photos may not have reached this Mac; fetch again in a while",
        };
  } catch (e) {
    return { slips: [], why: `Photos can't be read: ${(e as Error).message}` };
  }
}
