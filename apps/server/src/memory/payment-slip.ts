import { MIN } from "../core/clock";
import type { PaymentSlipCandidate } from "../sources/contract";
import type { AgentQuestion } from "./decisions/agent-question-lines";
import {
  isPaidDecisionOf,
  settledAtOf,
} from "./decisions/agent-question-state";
import { readAgentQuestionById } from "./decisions/agent-questions";
import { amountOf } from "./needs";
import { isSourceOn, sourceOf } from "./sources";

// A payment card's slip (`payment-slip:<dec_id>`, `fetch`): the images in his Photos library that may be its bank's
// slip, for the asker to put on a draft to whoever asked for proof. Read when fetched, never stored.

/** The ref `fetch` opens for `card`'s slip, which `decision.answered` carries beside a paid card's `doneSeen`. */
export const slipRefOf = (card: string) => `payment-slip:${card}`;

/** A slip is saved from when the card was asked until this long after it was paid. */
const AFTER_PAID = 15 * MIN;

/** `card`'s slips, newest first, or why there are none (yet); a card that isn't a paid payment card is refused. */
export function readPaymentSlip(
  card: string,
  library?: string,
  decisions?: readonly AgentQuestion[]
): { slips: PaymentSlipCandidate[]; why?: string } | { refused: string } {
  const d = decisions
    ? decisions.find((x) => x.id === card)
    : readAgentQuestionById(card);
  const amount = d && amountOf(d.needs);
  const paidAt = d && isPaidDecisionOf(d) && settledAtOf(d);
  if (!(amount && paidAt)) {
    return { refused: `${card} is not a paid payment card` };
  }
  const { photos } = sourceOf("photos");
  if (!(isSourceOn("photos") && photos)) {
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
    return { slips: [], why: `Photos can't be read: ${(e as Error).message}` };
  }
}
