import { literalOf } from "./check-quotes";

// The words of a person check's ask: its question, and its context, why Life asks (a Contacts card's too), its recorded
// words literal.

const NAMES_WHICH = /^(the|a|an|his|her|their|your)\s|^\S*['’]s\s/i;
/** A network's own id (`…@lid`, a bridge's `@…:server`, Life's `inf_…`) or bare digits: nothing he would read as a name. */
const NOT_A_NAME = /[@:]|^inf_|^\d+$/;
const VOWEL = /^[aeiou]/i;

/** A relation read as what someone is: "a friend", "an agent"; one that already names whose or which ("Sam's daughter", "the plumber") as it is. */
const asWhatOf = (relation: string) =>
  NAMES_WHICH.test(relation)
    ? relation
    : `${VOWEL.test(relation) ? "an" : "a"} ${relation}`;

/**
 * A guessed person's ask (his choice of 5 Dec 2026): Life's guess as a yes or no, "Is <the name they go by> <who Life
 * thinks they are>?"; one known only by a network's id is "this <network> contact".
 */
export const guessQuestionOf = (
  p: { namesAndHandles: string[]; relation: string },
  channel: string | undefined
) => {
  const who =
    p.namesAndHandles.find((h) => !NOT_A_NAME.test(h)) ??
    `this ${channel ? `${channel} ` : ""}contact`;
  return `Is ${who} ${asWhatOf(p.relation)}?`;
};

/** A Contacts card's ask: "Whose contact is this?", its context (which card) and the card's own name and handles; the people it may be are the options. */
export const cardAskOf = (name: string, handles: string[]) => ({
  contactsCard: { handles, name },
  context: `It is the Contacts card ${literalOf(name)}.`,
  question: "Whose contact is this?",
});
