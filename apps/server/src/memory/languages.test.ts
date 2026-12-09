import { expect, test } from "bun:test";
import { Person } from "../records/truth";
import { expectWire } from "../test-data/connector/wire-fixture";
import {
  isTranslated,
  languageCodeOf,
  readOwnerLanguages,
  readTranslateInto,
} from "./languages";
import { personHold } from "./pages";

test("person-languages-list: an old `language` reads as a one-language list; the list wins when both are there", () => {
  expect(
    Person.parse({ id: "mai", language: "th", name: "Mai" })
  ).toMatchObject({ languages: ["th"] });
  const both = Person.parse({
    id: "ben",
    language: "fr",
    languages: ["en", "fr"],
    name: "Ben",
  });
  expect(both.languages).toEqual(["en", "fr"]);
  expect("language" in both).toBe(false);
  expect(() =>
    Person.parse({ id: "x", languages: ["not a code"], name: "X" })
  ).toThrow();
});

test("person-languages-list: a one-language person's page reads as before the list; two are both named", () => {
  const one = Person.parse({ id: "mai", languages: ["th"], name: "Mai" });
  expect(personHold(one)).toBe(
    "> **Mai** · speaks th\n\n_From truth/people.yaml: yours. Life never edits it._"
  );
  expect(
    personHold(
      Person.parse({ id: "ben", languages: ["en", "fr"], name: "Ben" })
    )
  ).toContain("speaks en, fr");
});

// The one table Kit's `isTranslated` reads too (case language-rule-one-table): his languages, then each tag and whether
// a message in it is translated for him. No value: nothing is.
test("language-rule-one-table: what is translated for him, regional tags and no value included", () => {
  const tags = ["fr", "en", "th", "fr-CA", "en-GB", "th-TH", "de", "zh-Hant"];
  const table = [["en", "fr"], null].map((ownerLanguages) => ({
    cases: tags.map((lang) => [
      lang,
      isTranslated(lang, ownerLanguages ?? undefined),
    ]),
    ownerLanguages,
  }));
  expect(table[0]?.cases).toEqual([
    ["fr", false],
    ["en", false],
    ["th", true],
    ["fr-CA", false],
    ["en-GB", false],
    ["th-TH", true],
    ["de", true],
    ["zh-Hant", true],
  ]);
  expect(table[1]?.cases.every(([, translated]) => !translated)).toBe(true);
  expectWire("language-rule", table);
});

test("his made-up entry has no languages: nothing is translated, into his memory language's code", () => {
  expect(readOwnerLanguages()).toBeUndefined();
  expect(isTranslated("th")).toBe(false);
  expect(readTranslateInto()).toBe("en");
});

test("every memory language setup offers has a code", () => {
  for (const [name, code] of [
    ["English", "en"],
    ["French", "fr"],
    ["German", "de"],
    ["Spanish", "es"],
    ["Thai", "th"],
    ["Italian", "it"],
    ["Portuguese", "pt"],
    ["Japanese", "ja"],
    [" thai ", "th"],
  ]) {
    expect(languageCodeOf(name as string)).toBe(code);
  }
  expect(languageCodeOf("Other")).toBeUndefined();
});
