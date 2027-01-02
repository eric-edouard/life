import { MIN } from "../../core/clock";
import { thrownErrorOf } from "../../core/thrown-error";
import type { PaymentSlipCandidate } from "../../sources/shared/contract";
import { amountOf } from "../asks/needs";
import { enabledSources } from "../units/sources";
import type { SubmittedRequestForOwner } from "./submitted-request-events";
import { isPaidRequestOf } from "./submitted-request-state";
import { settledAtOf } from "./submitted-request-windows";
import { readSubmittedRequestById } from "./submitted-requests";

// A payment card's slip (`payment-slip:<dec_id>`, `fetch`): the images in his Photos library that may be its bank's
// slip, for the asker to put on a draft to whoever asked for proof. Read when fetched, never stored.

/** The ref `fetch` opens for `card`'s slip, which `requestForOwner.answered` carries beside a paid card's `doneSeen`. */
export const slipRefOf = (card: string) => `payment-slip:${card}`;

/** A slip is saved from when the card was asked until this long after it was paid. */
const AFTER_PAID = 15 * MIN;

/** `card`'s slips, newest first, or why there are none (yet); a card that isn't a paid payment card is refused. */
export function readPaymentSlip(
  card: string,
  library?: string,
  requestsForOwner?: readonly SubmittedRequestForOwner[]
): { slips: PaymentSlipCandidate[]; why?: string } | { refused: string } {
  const d = requestsForOwner
    ? requestsForOwner.find((x) => x.id === card)
    : readSubmittedRequestById(card);
  const amount = d && amountOf(d.needs);
  const paidAt = d && isPaidRequestOf(d) && settledAtOf(d);
  if (
    !(
      d !== undefined &&
      amount !== undefined &&
      typeof paidAt === "string" &&
      paidAt !== ""
    )
  ) {
    return { refused: `${card} is not a paid payment card` };
  }
  const photos = enabledSources().find((s) => s.photos)?.photos;
  if (!photos) {
    return { slips: [], why: "the Photos source is off" };
  }
  try {
    const slips = photos.readSlips(
      {
        amount: amount.value,
        from: new Date(d.at),
        until: new Date(Date.parse(paidAt) + AFTER_PAID),
      },
      library ?? photos.libraryDir
    );
    return slips.length > 0
      ? { slips }
      : {
          slips,
          why: "none in Photos yet: the phone's photos may not have reached this Mac; fetch again in a while",
        };
  } catch (e) {
    return {
      slips: [],
      why: `Photos can't be read: ${thrownErrorOf(e).message}`,
    };
  }
}
