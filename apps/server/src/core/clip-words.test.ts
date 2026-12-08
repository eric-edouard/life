import { expect, test } from "bun:test";
import { clipWords, wordCountOf } from "./clip-words";

test("clipWords keeps the sentences that fit, else cuts at a word", () => {
  expect(clipWords("One two. Three four five.", 4)).toBe("One two.");
  expect(clipWords("One two three four five", 3)).toBe("One two three…");
  expect(clipWords("Short.", 3)).toBe("Short.");
  // Bare punctuation is no word, as in every other cap (`wordCountOf`).
  expect(clipWords("One — two three", 3)).toBe("One — two three");
});

test("wordCountOf counts what a reader sees as words", () => {
  expect(wordCountOf("  Lunch — at 12, then 2 calls ")).toBe(6);
});
