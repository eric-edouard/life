import type { Preferences } from "../../core/preferences";
import { readPreferences } from "../../core/settings";
import { readOwnerName } from "../../models/prompt-parts";

/** The longest a bad moment holds an agent's card's push (`gateVerdictOf`), and how soon a deadline pushes a card that asked no push. */
export const CARD_MAX_HOLD_HOURS = 12;

/** What each `push` of a card does at each of his interruption levels (`minInterruptImpact`), as its asker reads it: the gate's table (`gateVerdictOf`) in words. `medium` says no name: an agent reads "Life decides" as its own choice. */
const PUSH_AT: Record<Required<Preferences>["minInterruptImpact"], string> = {
  asked:
    " is Only what I ask: no `push` value pushes, not even near the deadline, unless the card answers an ask of his or his `interrupt` covers it",
  high: " is Urgent only: `now` pushes, `good_moment` pushes only once the deadline is near, `none` never pushes",
  medium:
    ": `now` pushes, `good_moment` pushes at the next good moment, `none` never pushes",
};

/** His interruption level now and what a card's `push` does at it: a fact for whoever asks him. */
export const interruptionLevelLine = () => {
  const { minInterruptImpact } = readPreferences();
  const name = readOwnerName();
  return [
    `${name}'s interruption level${PUSH_AT[minInterruptImpact]}.`,
    // At `medium` such a card pushes like any other: said there, it only made agents ask for more pushes.
    ...(minInterruptImpact === "medium"
      ? []
      : [
          `A card that answers an ask ${name} handed over names it in \`answersAsk\` (its \`ask.told\` id, which code checks): unless it asks \`none\`, it pushes at any level, \`good_moment\` at the next good moment.`,
        ]),
    `Near the deadline a ${minInterruptImpact === "asked" ? "push held for a good moment" : "waiting push"} goes out, in a bad moment or before a batch too; only quiet still holds it.`,
    `A follow-up to what ${name} just did pushes at once unless it asks \`none\`.`,
    "Either way the card is there at once, waiting quietly in Life.",
  ].join(" ");
};
