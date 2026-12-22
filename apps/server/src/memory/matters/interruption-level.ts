import type { Preferences } from "../../core/preferences";
import { readPreferences } from "../../core/settings";
import { readOwnerName } from "../../models/prompt-parts";

/** The longest a bad moment holds an agent's card's push (`gateVerdictOf`), and how soon a deadline pushes a card that asked no push. */
export const CARD_MAX_HOLD_HOURS = 12;

/** What each `push` of a card does at each of his interruption levels (`minInterruptImpact`), as its asker reads it: the gate's table (`gateVerdictOf`) in words. */
const PUSH_AT: Record<Required<Preferences>["minInterruptImpact"], string> = {
  high: "Urgent only: `now` pushes, `good_moment` pushes only once the deadline is near, `none` never pushes",
  low: "Everything: `now` pushes, `good_moment` and `none` push at the next good moment",
  medium:
    "Important: `now` pushes, `good_moment` pushes at the next good moment, `none` never pushes",
};

/** His interruption level now and what a card's `push` does at it: a fact for whoever asks him. */
export const interruptionLevelLine = () => {
  const { minInterruptImpact } = readPreferences();
  const name = readOwnerName();
  return [
    `${name}'s interruption level is ${PUSH_AT[minInterruptImpact]}.`,
    `No \`push\` counts as \`now\` within ${CARD_MAX_HOLD_HOURS} h of the deadline, else as \`none\`.`,
    "Near the deadline a waiting push goes out, in a bad moment or before a batch too; only quiet still holds it.",
    `A follow-up to what ${name} just did pushes at once unless it asks \`none\`.`,
    "The card is in the inbox at once either way.",
  ].join(" ");
};
