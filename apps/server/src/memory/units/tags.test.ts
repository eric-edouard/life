import { expect, test } from "bun:test";

import { normalizeTopics } from "./tags";

test("topics are lower case, singular where trivial, dashed, at most three, no repeats", () => {
  expect(
    normalizeTopics([
      "Philosophy",
      " AI ",
      "Constructions",
      "family money",
      "Families",
      "news",
      "philosophy",
      "Taxes",
    ])
  ).toEqual(["philosophy", "ai", "construction"]);
  expect(
    normalizeTopics(["family money", "Families", "news", "Taxes"])
  ).toEqual(["family-money", "family", "news"]);
  expect(normalizeTopics(null)).toEqual([]);
});
