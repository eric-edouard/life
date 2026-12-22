import { expect, test } from "bun:test";

import { laterKeyOf } from "./defer-owner-request";

test("case voice-later-survives-a-new-guess: his Later on a voice card holds when Life guesses someone else or hears the voice again", () => {
  const key = laterKeyOf("voice:g1~aaaa1111~person:ann");
  expect(laterKeyOf("voice:g1~aaaa1111~person:bob")).toBe(key);
  expect(laterKeyOf("voice:g1~bbbb2222")).toBe(key);
  expect(laterKeyOf("voice:g2~aaaa1111~person:ann")).not.toBe(key);
});
