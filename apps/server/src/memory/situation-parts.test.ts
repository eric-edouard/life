import { expect, test } from "bun:test";
import { partsOf, withinWords } from "./situation-parts";

const A = "ep_aaaaaaaaaaaa";
const B = "ep_bbbbbbbbbbbb";
const input = {
  episodes: [
    { id: A, what: "Sam said: we should repaint the kitchen in spring." },
  ],
};
const shown = new Set([A, "person:test-sam"]);
const part = (markdown: string, cites: string[] = [A]) => ({ cites, markdown });

test("a reply keeps only parts resting on what the call was shown, and nothing a reading may not hold", () => {
  const kept = [
    part("You met Sam at work in 2019.", ["person:test-sam"]),
    part("On 3 Nov, [Sam](life:ep_aaaaaaaaaaaa) asked about the kitchen."),
    part("> we should repaint the kitchen in spring"),
  ];
  const dropped = [
    part("Cites one it was not shown.", [A, B]),
    part("Links one it was not shown: [here](life:ep_bbbbbbbbbbbb)."),
    part('Sam said "we should sell the flat in spring".'),
    part("Sam said ‘we should sell the flat in spring’."),
    part("## A heading"),
    part("```life:question\n{}\n```"),
    part("See https://example.com for more."),
    part("![a photo](life:ep_aaaaaaaaaaaa)"),
    { markdown: "No cites at all." },
  ];
  expect(partsOf({ parts: [...kept, ...dropped] }, shown, input, 150)).toEqual(
    kept
  );
});

test("a reply with no part kept is a failed call: it throws, so the last situation stays", () => {
  expect(() =>
    partsOf({ parts: [part("Cites nothing shown.", [B])] }, shown, input, 150)
  ).toThrow();
  expect(() => partsOf("not json", shown, input, 150)).toThrow();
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
