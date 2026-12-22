import { expect, test } from "bun:test";

import { guessQuestionOf, ownerRequestAskOf } from "./person-asks";

test("a guess asks yes or no: is the name they go by who Life thinks", () => {
  expect(
    guessQuestionOf(
      { namesAndHandles: ["Kit"], relation: "Sam's daughter" },
      "WhatsApp",
      "English"
    )
  ).toBe("Is Kit Sam's daughter?");
  expect(
    guessQuestionOf(
      { namesAndHandles: ["+33600000001"], relation: "plumber" },
      undefined,
      "English"
    )
  ).toBe("Is +33600000001 a plumber?");
  // Known only by a network's id: never printed, the network names them.
  expect(
    guessQuestionOf(
      {
        namesAndHandles: ["100000000000001@lid", "inf_kit"],
        relation: "agent at the airport",
      },
      "WhatsApp",
      "English"
    )
  ).toBe("Is this WhatsApp contact an agent at the airport?");
  expect(
    guessQuestionOf(
      { namesAndHandles: ["100000000000002"], relation: "the plumber" },
      undefined,
      "English"
    )
  ).toBe("Is this contact the plumber?");
});

// Regression case guess-question-readable-words: an email-only person is asked by their address, never "this mail
// contact"; a relation in his memory's language gets no English article ("a ami"), a known relation word its English name.
test("guess-question-readable-words: an address is readable, and no English article goes before his language's words", () => {
  expect(
    guessQuestionOf(
      { namesAndHandles: ["kit@example.com"], relation: "landlord" },
      "mail",
      "English"
    )
  ).toBe("Is kit@example.com a landlord?");
  expect(
    guessQuestionOf(
      { namesAndHandles: ["Kit"], relation: "ami" },
      "WhatsApp",
      "French"
    )
  ).toBe("Is Kit a friend?");
  expect(
    guessQuestionOf(
      { namesAndHandles: ["Kit"], relation: "plombier" },
      "WhatsApp",
      "French"
    )
  ).toBe("Is Kit plombier?");
  expect(
    guessQuestionOf(
      { namesAndHandles: ["@kit:example.org", "Kit"], relation: "friend" },
      "LINE",
      "English"
    )
  ).toBe("Is Kit a friend?");
});

test("a card names itself", () => {
  expect(ownerRequestAskOf("Lou", ["+33600000001"])).toEqual({
    contactsCard: { handles: ["+33600000001"], name: "Lou" },
    context: "It is the Contacts card Lou.",
    question: "Whose contact is this?",
  });
});
