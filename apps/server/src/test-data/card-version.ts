import "./only-in-tests";
import { clock } from "../core/clock";
import { agentQuestionVersionOf } from "../memory/needs-owner/submitted-request-summary";
import { readAll } from "../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../memory/owner-requests/submitted-requests";

/** A made-up version, for a card with no stored line (a guess, a made-up open request). */
export const MADE_UP_VERSION = "0000000000000000";

/** Card `ref` as his app reads it now (its read-time voids worked out), else as stored. */
const cardNow = (ref: string) =>
  agentQuestionsNow(clock(), { includeOwnerComposedMessages: true }).find(
    (d) => d.id === ref
  ) ?? readAll().get(ref);

/** Card `ref`'s `cardVersion` as his app reads it, else `MADE_UP_VERSION`: for a card with no `ends: "matter"` option (no matter read). An answer naming any other is refused in its own turn. */
export const storedCardVersionNow = (ref: string) => {
  const d = cardNow(ref);
  return d ? agentQuestionVersionOf(d) : MADE_UP_VERSION;
};
