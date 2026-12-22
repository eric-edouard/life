import { expect, test } from "bun:test";

import { wakeAnchoredTextOf, wakePartsOf } from "./wake-words";

test("the first greeting with Life's own name starts the request, however it is written or repeated", () => {
  for (const [words, request] of [
    ["see you there. Hey Life, add oat milk", "Hey Life, add oat milk"],
    ["ey Life, add oat milk", "ey Life, add oat milk"],
    [
      "Hey Life, add milk. Hey Life, add bread",
      "Hey Life, add milk. Hey Life, add bread",
    ],
    ["Hey Life. Hey Life, add milk", "Hey Life. Hey Life, add milk"],
    ["Hey live, sorry, Hey Life, add oat milk", "Hey Life, add oat milk"],
    ["Hey Life.", null],
    ["Hey Life. Hey Life!", null],
    ["Hey live, add oat milk", null],
    ["add oat milk", null],
  ] as const) {
    expect(wakeAnchoredTextOf(words)).toBe(request);
  }
});

test("a preview opens at the same greeting, and never at a repeated greeting alone", () => {
  expect(wakePartsOf("Hey live, sorry. Hey Life, add oat milk.")).toEqual({
    before: "Hey live, sorry. ",
    following: "",
    opening: "Hey Life, add oat milk.",
  });
  expect(wakePartsOf("Hey Life! Hey Life! Add milk. Thanks.")?.opening).toBe(
    "Hey Life! Hey Life! Add milk."
  );
  expect(wakePartsOf("So. Hey Life! Hey Life!")).toBeUndefined();
});
