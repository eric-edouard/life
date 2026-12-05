import { literalOf } from "./check-quotes";

// The words of a person check's ask: its question, and its context, why Life asks (a Contacts card's too), its recorded
// words literal.

/**
 * A guessed person's ask (his choice of 5 Dec 2026): who is messaging him about the open matter riding on it, on which
 * network; its context Life's guess (its name left out when it is only the name they go by) and what his answer changes.
 */
export const guessAskOf = (
  p: { name: string; namesAndHandles: string[]; relation: string },
  matter: string,
  channel: string | undefined
) => {
  const name = p.namesAndHandles.includes(p.name) ? "" : `${p.name}, `;
  return {
    context: `Life's guess: ${literalOf(`${name}${p.relation}`)}. Your answer files their messages under the right person; until then Life goes by its guess.`,
    question: `Who's messaging you${channel ? ` on ${channel}` : ""} about ${matter}?`,
  };
};

/** A Contacts card's ask: "Whose contact is this?", its context (which card) and the card's own name and handles; the people it may be are the options. */
export const cardAskOf = (name: string, handles: string[]) => ({
  contactsCard: { handles, name },
  context: `It is the Contacts card ${literalOf(name)}.`,
  question: "Whose contact is this?",
});
