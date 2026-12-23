import { expect, test } from "bun:test";

import { asData } from "../../memory/units/unit-lines";
import { cleanText, readActivityText } from "./saved-conversation-text";

// A saved conversation for reading, from the page a model is given. Made-up people.

const nameOf = (ref: string) =>
  ref === "person:nadia" ? "Nadia Example" : ref.replace("person:", "");
const page = (...lines: string[]) =>
  asData([
    'whatsapp 2026-12-22 "Lake weekend" (unit_aaaaaaaaaaaa): 1–4 of 9',
    ...lines,
  ]);

test("names for people, files in words, and no id, note or file name", () => {
  expect(
    cleanText(
      page(
        "(the whole conversation: fetch claude:abc)",
        "18:40 person:nadia: Are we on: yes or no?",
        "  Second line",
        "18:41 person:me: [photo IMG_1.HEIC, described by Life: A green tent | text: CAMP]",
        "18:42 +33600000000: 123456_789012_345678_n.jpg",
        "18:43 Rob Example: [video, not on this Mac]",
        "(more: fetch unit_aaaaaaaaaaaa --from-turn 4)"
      ),
      nameOf
    )
  ).toEqual({
    more: 4,
    text: [
      "18:40 Nadia Example: Are we on: yes or no?",
      "Second line",
      "18:41 You: Photo: A green tent",
      "18:42 Someone: a photo",
      "18:43 Rob Example: Video",
    ].join("\n"),
    title: "Lake weekend",
  });
});

test("nothing left, or not written down yet, is said in words, never by its ref", () => {
  expect(
    cleanText(
      asData(["(unit_aaaaaaaaaaaa is hidden: the owner hid it)"]),
      nameOf
    )
  ).toEqual({
    more: null,
    text: "There is nothing to show here any more.",
    title: null,
  });
  expect(
    cleanText(
      page("(transcript pending: this recording is still being transcribed)"),
      nameOf
    ).text
  ).toBe("This recording is still being turned into text.");
});

test("only a saved conversation opens: no act, no task, no person", async () => {
  for (const id of ["matter_0000000000d1", "person:nadia", "act:0:x", "../x"]) {
    expect(await readActivityText(id)).toBeUndefined();
  }
});
