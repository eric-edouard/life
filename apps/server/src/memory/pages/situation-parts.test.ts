import { expect, test } from "bun:test";

import { situationPartsOf, withinWords } from "./situation-parts";

const A = "ep_aaaaaaaaaaaa";
const B = "ep_bbbbbbbbbbbb";
const input = {
  episodes: [
    { id: A, what: "Sam said: we should repaint the kitchen in spring." },
    { id: A, what: "Sam quoted 1,200 for the paint." },
  ],
};
const shown = new Set([A, "person:test-sam"]);
const part = (markdown: string, cites: string[] = [A]) => ({ cites, markdown });

test("a reply keeps only parts resting on what the call was shown, and nothing a reading may not hold", () => {
  const kept = [
    part("You met Sam at work.", ["person:test-sam"]),
    part("Sam quoted 1200 for the paint."),
    part("On 3 Nov, [Sam](life:ep_aaaaaaaaaaaa) asked about the kitchen."),
    part("> we should repaint the kitchen in spring"),
  ];
  const dropped = [
    part("Cites one it was not shown.", [A, B]),
    part("Links one it was not shown: [here](life:ep_bbbbbbbbbbbb)."),
    part('Sam said "we should sell the flat in spring".'),
    part("Sam said ‘we should sell the flat in spring’."),
    // case situation-number-not-shown: a year or amount the call was never shown is left out.
    part("You met Sam at work in 2019.", ["person:test-sam"]),
    part("Sam quoted 1,500 for the paint."),
    part("## A heading"),
    part("```life:question\n{}\n```"),
    part("See https://example.com for more."),
    part("![a photo](life:ep_aaaaaaaaaaaa)"),
    { markdown: "No cites at all." },
  ];
  expect(
    situationPartsOf({ parts: [...kept, ...dropped] }, shown, input, 150)
  ).toEqual(kept);
});

// obs_e86284b772a5: 660,000 was cited to episodes holding 640,000; the figure was only in the page's words.
test("case obs_e86284b772a5: a number stands only on the words of what its part cites, or the input's words no one holds", () => {
  const C = "ep_cccccccccccc";
  const both = {
    episodes: [
      { id: A, what: "The flat was offered at 640,000." },
      { id: C, what: "The buyer visited." },
    ],
    page: { ref: "person:test-sam", text: "The flat sold at 660,000." },
    today: "2026-12-06",
  };
  const seen = new Set([A, C, "person:test-sam"]);
  const parts = [
    part("The flat sold at 660,000.", [A, C]),
    part("The flat sold at 660,000.", ["person:test-sam"]),
    part("Offered at 640,000 [then](life:ep_aaaaaaaaaaaa).", [C]),
    part("As of 2026-12-06 nothing moved.", [C]),
  ];
  expect(situationPartsOf({ parts }, seen, both, 150)).toEqual(parts.slice(1));
});

test("a reply with no part kept is a failed call: it throws, so the last situation stays", () => {
  expect(() =>
    situationPartsOf(
      { parts: [part("Cites nothing shown.", [B])] },
      shown,
      input,
      150
    )
  ).toThrow();
  expect(() => situationPartsOf("not json", shown, input, 150)).toThrow();
});

test("a reading over its words keeps the parts that fit, in order, each whole: a checked quote is never cut", () => {
  const long = (n: number) =>
    part(Array.from({ length: n }, () => "word").join(" "));
  const parts = [long(100), long(40), long(20), long(5)];
  expect(withinWords(parts, 150)).toEqual(parts.filter((_, i) => i !== 2));
  const quoted = part(`He said "${long(10).markdown}".`);
  expect(withinWords([long(200), quoted], 150)).toEqual([quoted]);
  expect(() => withinWords([long(200)], 150)).toThrow();
});
