import { expect, test } from "bun:test";
import { clipWords } from "./clip-words";

test("clipWords keeps the sentences that fit, else cuts at a word", () => {
  expect(clipWords("One two. Three four five.", 4)).toBe("One two.");
  expect(clipWords("One two three four five", 3)).toBe("One two three…");
  expect(clipWords("Short.", 3)).toBe("Short.");
});
