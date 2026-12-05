import { expect, test } from "bun:test";
import { cardAskOf, guessQuestionOf } from "./check-asks";

test("a guess asks yes or no: is the name they go by who Life thinks", () => {
  const plumber = {
    name: "Kit Moreau",
    namesAndHandles: ["+33600000001"],
    relation: "plumber fixing the sink",
  };
  expect(guessQuestionOf(plumber)).toBe(
    "Is +33600000001 Kit Moreau, a plumber fixing the sink?"
  );
  // Named only by the name they go by: the relation alone is the guess, never "Is this <that name>?".
  expect(
    guessQuestionOf({
      name: "Kit",
      namesAndHandles: ["Kit"],
      relation: "Alice's daughter",
    })
  ).toBe("Is Kit Alice's daughter?");
  expect(
    guessQuestionOf({
      ...plumber,
      name: "Pipes 24h",
      namesAndHandles: ["Pipes 24h"],
      relation: "agent",
    })
  ).toBe("Is Pipes 24h an agent?");
});

test("a card names itself", () => {
  expect(cardAskOf("Lou", ["+33600000001"])).toEqual({
    contactsCard: { handles: ["+33600000001"], name: "Lou" },
    context: "It is the Contacts card Lou.",
    question: "Whose contact is this?",
  });
});
