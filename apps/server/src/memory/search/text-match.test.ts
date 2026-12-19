import { expect, test } from "bun:test";

import { focus, holdsAll } from "./text-match";

test("a long hit, a voice passage or a note, keeps its lines holding a word, cut to its max; a short one stays whole", () => {
  const passage = `${"Ana: on se voit demain\n".repeat(20)}Ben: la VITRÉ est prête`;
  expect(focus(passage, "vitre", 300)).toBe("Ben: la VITRÉ est prête");
  expect(focus("Ana: la vitre", "piano", 300)).toBe("Ana: la vitre");
  // No line holds a word (found by meaning): its start.
  expect(focus(passage, "piano", 300)).toStartWith("Ana: on se voit demain");
  expect(focus(passage, "piano", 300).length).toBeLessThanOrEqual(300);
});

test("holding all the words: case and accents ignored, every word needed, a query with no word holds nothing", () => {
  const holds = holdsAll("Château pondres");
  expect(holds("Dinner at the chateau de Pondres")).toBe(true);
  expect(holds("Dinner at the château")).toBe(false);
  expect(holdsAll("??")("anything")).toBe(false);
});
