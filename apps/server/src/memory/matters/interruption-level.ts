import type { Preferences } from "../../core/preferences";
import { readPreferences } from "../../core/settings";
import { readOwnerName } from "../../models/prompt-parts";

/** What each `push` of a card does at each of his interruption levels (`minInterruptImpact`), as its asker reads it: the gate's table (`gateVerdictOf`) in words. */
const PUSH_AT: Record<Required<Preferences>["minInterruptImpact"], string> = {
  high: "Urgent only: `now` pushes, `good_moment` pushes only once the deadline is near, `none` never pushes",
  low: "Everything: `now` pushes, `good_moment` and `none` push at the next good moment",
  medium:
    "Important: `now` pushes, `good_moment` pushes at the next good moment, `none` never pushes",
};

/** His interruption level now and what a card's `push` does at it: a fact for whoever asks him. */
export const interruptionLevelLine = () =>
  `${readOwnerName()}'s interruption level is ${PUSH_AT[readPreferences().minInterruptImpact]}. The card is in the inbox at once either way.`;
