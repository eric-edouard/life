import { expect, test } from "bun:test";

import type { Readability } from "./message-readability";
import { isForeignChat, loadReadability } from "./message-readability";

// The on-computer check that spares a model call: sure either way only when it is, else the model judges. Made-up texts.

const readabilityOf = await loadReadability();
const HIS = ["en", "fr"];

test.each<[string, Readability]>([
  ["Are you coming to the dinner tomorrow night?", "reads"],
  ["On se retrouve devant la gare à huit heures ?", "reads"],
  ["https://example.com/menu 🎉", "reads"],
  ["👍👍", "reads"],
  ["ok", "unsure"],
  ["gracias", "unsure"],
  ["พรุ่งนี้ไปกินข้าวกันไหม", "foreign"],
  ["ค่ะ", "foreign"],
  ["明日の夜は空いてますか？", "foreign"],
  ["Завтра встретимся у вокзала", "foreign"],
  ["พรุ่งนี้ meeting at Siam Paragon starbucks floor 2 นะ", "foreign"],
  [
    "ok ครับ เจอกัน at 3pm in front of the hotel lobby please bring the documents thanks",
    "foreign",
  ],
  ["No idea what happened there ¯\\_(ツ)_/¯ see you tomorrow", "reads"],
  ["¿Vienes mañana por la noche a cenar con nosotros?", "foreign"],
])("%s: %s", (text, readability) => {
  expect(readabilityOf(text, HIS)).toBe(readability);
});

test("a language he reads is never foreign, whatever its letters", () => {
  expect(readabilityOf("พรุ่งนี้ไปกินข้าวกันไหม", ["en", "th"])).toBe("reads");
});

test("a chat's other messages tell what a short text can't", () => {
  const of = (...texts: string[]) =>
    isForeignChat(
      texts.map((text) => ({ text })),
      HIS,
      readabilityOf
    );
  expect(of("พรุ่งนี้ไปกินข้าวกันไหม", "ok")).toBe(true);
  expect(of("Are you coming to the dinner tomorrow night?", "ok")).toBe(false);
  // Nothing he surely reads: the model judges.
  expect(of("gracias", "👍")).toBe(true);
});
