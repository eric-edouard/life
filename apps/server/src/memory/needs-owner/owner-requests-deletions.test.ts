import { expect, test } from "bun:test";

import {
  inputs,
  line,
  request,
} from "../../test-data/owner-requests-test-inputs";
import { requestsForOwnerOf } from "./owner-request-model";

// What he deleted never comes back as a card (docs/glossary.md, "deletion"): not the card itself, not one on its step.

test("a card he deleted what it rests on never shows: not its own ref, not its step's", () => {
  const o = line({ text: "Send the quote." });
  const cards = [
    request("dec_0000000000aa", "2026-11-20T09:00:00.000Z"),
    request("dec_0000000000bb", "2026-11-20T09:00:00.000Z", o.id),
  ];
  const shown = (deleted: string[]) =>
    requestsForOwnerOf(
      inputs([o], { requestsForOwner: cards, deleted: new Set(deleted) })
    )
      .filter((c) => c.kind === "agent question")
      .map((c) => c.ref);
  expect(shown([])).toEqual(["dec_0000000000aa", "dec_0000000000bb"]);
  expect(shown(["dec_0000000000aa"])).toEqual(["dec_0000000000bb"]);
  // Its step deleted (the fact it rides on): gone too.
  expect(shown([o.id])).toEqual(["dec_0000000000aa"]);
});
