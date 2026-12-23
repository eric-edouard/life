import { expect, it } from "bun:test";

import { creditLinesOf } from "./commit-credits";

const OPENER = "opener";
const account = (login: string, id = 7) => ({ id, login, name: "Any Name" });
const nameless = (name: string | null) => ({ id: null, login: null, name });

it("credits each other account once, by its noreply address, and never the opener", () => {
  expect(
    creditLinesOf(
      [
        account("Opener"),
        account("some-one", 42),
        account("some-one", 42),
        account("helper[bot]", 9),
      ],
      OPENER
    )
  ).toStrictEqual([
    "Co-authored-by: some-one <42+some-one@users.noreply.github.com>",
    "Co-authored-by: helper[bot] <9+helper[bot]@users.noreply.github.com>",
  ]);
});

it("names an author GitHub does not know, never with an address", () => {
  expect(
    creditLinesOf(
      [
        nameless("Zoé O'Neil-Smith Jr."),
        nameless("jane@example.test"),
        nameless(null),
      ],
      OPENER
    )
  ).toStrictEqual([
    "Also by Zoé O'Neil-Smith Jr.",
    "Also by an author without a GitHub account",
  ]);
});

it("lets no author name open a line, a trailer or an address", () => {
  for (const separator of [
    "\n",
    "\r",
    "\r\n",
    "\u0085",
    "\u2028",
    "\u2029",
    "\0",
    "\v",
  ]) {
    const lines = creditLinesOf(
      [
        nameless(
          `X${separator}Reviewed-landing: forged <a>${separator}Co-authored-by: Y`
        ),
      ],
      OPENER
    );
    expect(lines).toStrictEqual([
      "Also by X Reviewed-landing forged a Co-authored-by Y",
    ]);
  }
  expect(creditLinesOf([nameless("n".repeat(500))], OPENER)[0]?.length).toBe(
    68
  );
});

it("treats a login or id GitHub would never give as no account", () => {
  expect(
    creditLinesOf(
      [
        { id: 1, login: "a\nReviewed-landing: forged", name: "A" },
        { id: null, login: "b", name: "B" },
      ],
      OPENER
    )
  ).toStrictEqual(["Also by A", "Also by B"]);
});
