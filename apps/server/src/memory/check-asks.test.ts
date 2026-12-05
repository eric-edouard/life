import { expect, test } from "bun:test";
import { cardAskOf, guessQuestionOf } from "./check-asks";

test("a guess asks yes or no: is the name they go by who Life thinks", () => {
  expect(
    guessQuestionOf(
      { namesAndHandles: ["Kit"], relation: "Sam's daughter" },
      "WhatsApp"
    )
  ).toBe("Is Kit Sam's daughter?");
  expect(
    guessQuestionOf(
      { namesAndHandles: ["+33600000001"], relation: "plumber" },
      undefined
    )
  ).toBe("Is +33600000001 a plumber?");
  // Known only by a network's id: never printed, the network names them.
  expect(
    guessQuestionOf(
      {
        namesAndHandles: ["100000000000001@lid", "inf_kit"],
        relation: "agent at the airport",
      },
      "WhatsApp"
    )
  ).toBe("Is this WhatsApp contact an agent at the airport?");
  expect(
    guessQuestionOf(
      { namesAndHandles: ["100000000000002"], relation: "the plumber" },
      undefined
    )
  ).toBe("Is this contact the plumber?");
});

test("a card names itself", () => {
  expect(cardAskOf("Lou", ["+33600000001"])).toEqual({
    contactsCard: { handles: ["+33600000001"], name: "Lou" },
    context: "It is the Contacts card Lou.",
    question: "Whose contact is this?",
  });
});
