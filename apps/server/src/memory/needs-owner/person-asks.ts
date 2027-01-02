import { isReadableHandle } from "../identity/readable-handle";
import { relationWordOf } from "../identity/relation-words";
import { literalOf } from "./owner-request-quotes";

// The words of a person check's ask: its question, and its context, why Life asks (a Contacts card's too), its recorded
// words literal.

const NAMES_WHICH = /^(the|a|an|his|her|their|your)\s|^\S*['’]s\s/i;
const VOWEL = /^[aeiou]/i;

/**
 * A relation read as what someone is, in the question's English: a relation word Life knows by its English name ("ami"
 * is "a friend"), one that already names whose or which ("Sam's daughter", "the plumber") as it is, any other with "a"
 * or "an" only when his memory is in English, else as written: no English article before his language's words.
 */
const asWhatOf = (relation: string, memoryLanguage: string) => {
  const word = relationWordOf(relation);
  if (
    NAMES_WHICH.test(relation) ||
    !((typeof word === "string" && word !== "") || memoryLanguage === "English")
  ) {
    return relation;
  }
  const what = word ?? relation;
  return `${VOWEL.test(what) ? "an" : "a"} ${what}`;
};

/**
 * A guessed person's ask (his choice of 5 Dec 2026): Life's guess as a yes or no, "Is <the name they go by> <who Life
 * thinks they are>?"; one known only by a network's id (`isReadableHandle`) is "this <network> contact".
 */
export const guessQuestionOf = (
  p: { namesAndHandles: string[]; relation: string },
  channel: string | undefined,
  memoryLanguage: string
) => {
  const who =
    p.namesAndHandles.find(isReadableHandle) ??
    `this ${typeof channel === "string" && channel !== "" ? `${channel} ` : ""}contact`;
  return `Is ${who} ${asWhatOf(p.relation, memoryLanguage)}?`;
};

/** A Contacts card's ask: "Whose contact is this?", its context (which card) and the card's own name and handles; the people it may be are the options. */
export const ownerRequestAskOf = (name: string, handles: string[]) => ({
  contactsCard: { handles, name },
  context: `It is the Contacts card ${literalOf(name)}.`,
  question: "Whose contact is this?",
});
