import { expect, test } from "bun:test";
import { cardAskOf, guessAskOf } from "./check-asks";

test("a guess asks who is messaging about the matter, and says what the answer changes", () => {
  const plumber = {
    name: "Kit Moreau",
    namesAndHandles: ["+33600000001"],
    relation: "the plumber",
  };
  expect(guessAskOf(plumber, "the sink repair", "WhatsApp")).toEqual({
    context:
      "Life's guess: Kit Moreau, the plumber. Your answer files their messages under the right person; until then Life goes by its guess.",
    question: "Who's messaging you on WhatsApp about the sink repair?",
  });
  // A guess named only by the name they go by never asks "Is this <that name>?": the relation is the guess.
  expect(
    guessAskOf(
      { ...plumber, name: "Pipes 24h", namesAndHandles: ["Pipes 24h"] },
      "the sink repair",
      undefined
    )
  ).toEqual({
    context:
      "Life's guess: the plumber. Your answer files their messages under the right person; until then Life goes by its guess.",
    question: "Who's messaging you about the sink repair?",
  });
});

test("a card names itself", () => {
  expect(cardAskOf("Lou", ["+33600000001"])).toEqual({
    contactsCard: { handles: ["+33600000001"], name: "Lou" },
    context: "It is the Contacts card Lou.",
    question: "Whose contact is this?",
  });
});
