import { expect, test } from "bun:test";

import {
  mayHaveGone,
  mayHaveHappened,
  mayNotBeDeleted,
  notAsked,
  notDeleted,
  notDeletedShown,
  notDone,
  notDoneLower,
  notSent,
  Refused,
  refusalClassOf,
  refusalKindOf,
  refusalOfWords,
} from "./refused";

// Each constructor's words, byte for byte as the code at 0d69a96ff writes them (core/refused.ts `Not done: `,
// `Not asked: `; memory/draft-send.ts `not sent: `; sources/mail/gmail-send.ts and imessage-app.ts `may have gone: `;
// sources/matrix/matrix-send.ts `not done:`; host/chat-acts.ts `not deleted`, `Not deleted: `, `may have happened`,
// `may not be deleted`).
const CASES = [
  [notDone, "Not done: w", "not_done"],
  [notDoneLower, "not done: w", "not_done"],
  [notAsked, "Not asked: w", "not_asked"],
  [notSent, "not sent: w", "not_sent"],
  [mayHaveGone, "may have gone: w", "may_have_gone"],
  [notDeleted, "not deleted: w", "not_deleted"],
  [notDeletedShown, "Not deleted: w", "not_deleted"],
  [mayHaveHappened, "may have happened: w", "may_have_happened"],
  [mayNotBeDeleted, "may not be deleted: w", "may_not_be_deleted"],
] as const;

test("refusal-words-byte-identical: each constructor writes BEFORE's prefix and carries its kind and words", () => {
  for (const [make, text, kind] of CASES) {
    const e = make("w");
    expect(e).toBeInstanceOf(Refused);
    expect([e.message, e.kind, e.words]).toEqual([text, kind, "w"]);
    expect(refusalKindOf(e)).toBe(kind);
  }
  const once = notSent("the file is gone", { canRetry: false });
  expect([once.message, once.canRetry]).toEqual([
    "not sent: the file is gone",
    false,
  ]);
  expect(notDeleted("the homeserver refused it", { reason: "r" }).reason).toBe(
    "r"
  );
});

test("refusal-of-words-closed: stored words name their kind; anything else, or a thrown plain Error, is none", () => {
  for (const [, text, kind] of CASES) {
    expect(refusalOfWords(text)).toBe(kind);
  }
  expect(refusalOfWords("Invalid arguments: x")).toBe("invalid_arguments");
  expect(refusalClassOf("Invalid arguments: details")).toBe(
    "invalid_arguments"
  );
  expect(refusalClassOf("Not done: details")).toBe("not_done");
  expect(refusalClassOf("forbidden: details")).toBe("forbidden");
  expect(refusalClassOf("Not done yet: details")).toBe("error");
  expect(refusalOfWords("sent")).toBeUndefined();
  expect(refusalOfWords("not sentence: x")).toBeUndefined();
  expect(refusalKindOf(new Error("not sent: x"))).toBeUndefined();
});
