import { expect, test } from "bun:test";

import { foldsOf } from "../../memory/people/who";
import { Person } from "../../records/people-file";
import { inferred, people as mapped } from "../../test-data/record-fixtures";
import { withPeopleLinked } from "./link-people";

// Made-up people throughout.

const folds = foldsOf(
  [
    ...mapped,
    Person.parse({ aliases: ["Zoé"], id: "zoe", name: "Zoé Martin" }),
    Person.parse({ aliases: ["Sam"], id: "sam-a", name: "Sam Alder" }),
    Person.parse({ aliases: ["Sam"], id: "sam-b", name: "Sam Birch" }),
    Person.parse({ id: "acme", name: "Acme" }),
  ],
  [inferred("inf_nora", ["Nora"])],
  [],
  [
    { card: "mark", handles: [], id: "contact_mark", name: "Mark" },
    { card: "lee", handles: [], id: "contact_lee", name: "Lee Harper" },
  ]
);
const people = {
  isKnownToHim: () => true,
  isOrganization: (ref: string) => ref === "person:acme",
  readingNow: folds.readingNow,
  refOf: folds.canon,
};
const linked = (text: string) => withPeopleLinked(text, people);

test("a person he knows links once, whoever wrote the words", () => {
  expect(linked("Zoé's birthday is tomorrow. Call Zoé at 18:00.")).toBe(
    "[Zoé](life:person:zoe)'s birthday is tomorrow. Call Zoé at 18:00."
  );
  expect(linked("- **Zoe Martin** and Gaston, on l’avis d’Zoé")).toBe(
    "- **[Zoe Martin](life:person:zoe)** and [Gaston](life:person:gaston), on l’avis d’Zoé"
  );
  expect(linked("Ask Lee Harper.")).toBe(
    "Ask [Lee Harper](life:person:contact_lee)."
  );
});

test("a name that isn't surely one person he knows stays plain", () => {
  for (const text of [
    "Sam wrote back.", // two people go by it
    "Nora called.", // a guess
    "Mark it as done.", // a one-word Contacts card, never the verb
    "Acme sent the invoice.", // an organization
    "Jean, your day is clear.", // himself
    "Zoé Laurent joined.", // another Zoé
    "Zoé2, Zoé-2, Zoé_old, old_Zoé, my____Zoé, cafe\u{301}_Zoé and Zoé.com", // a piece of something longer
    "the zoé file, zoe@example.com, https://example.com/Zoé",
  ]) {
    expect(linked(text)).toBe(text);
  }
});

test("links, code and blocks stay as written", () => {
  for (const text of [
    "[Zoé's page](life:person:zoe) is ready. Zoé is free.",
    "[Zoé on the web](https://example.com)",
    "`Zoé`",
    '```life:items\n["Zoé"]\n```',
    '```life:visual\n{"html":"Zoé',
    "``a ` Zoé``",
    "Run this:\n\n    Zoé --all",
    "> Zoé is late.",
    "- > Zoé is late.",
    'Her words: "Zoé is late."',
    "Ses mots : «\u{A0}Zoé arrive\u{A0}»",
    "“Zoé is late.” is all it says",
    "“It starts here.\n\nZoé is late.”",
    '"It starts here.\nZoé is late."',
    "'It isn't here.\nZoé is late.'",
    "‘It isn’t Zoé.’",
    "‘OK’ was the reply. She added, “I’m with Zoé.”",
    "'OK' was the reply. She added, “It starts here.\n\nI'm with Zoé.”",
    "‘The kids’ teacher called.\nZoé will pick them up.’",
    "'The kids' teacher called.\nZoé will pick them up.'",
  ]) {
    expect(linked(text)).toBe(text);
  }
});

test("a possessive, an elision and a nested point still link", () => {
  expect(linked("It's Zoé's day, isn't it?")).toBe(
    "It's [Zoé](life:person:zoe)'s day, isn't it?"
  );
  expect(linked("_Zoé_ at 5'")).toBe("_[Zoé](life:person:zoe)_ at 5'");
  expect(linked("Zoé said ‘yes’, `it's 'on'`.")).toBe(
    "[Zoé](life:person:zoe) said ‘yes’, `it's 'on'`."
  );
  expect(linked("- Today\n  - Zoé at six.")).toBe(
    "- Today\n  - [Zoé](life:person:zoe) at six."
  );
});

test("a long answer with no spaces costs one pass", () => {
  const time = (n: number) => {
    const text = `${"a".repeat(n)} ${"[".repeat(n)} ${"<".repeat(n)} ${" 'a".repeat(n)} ${" ‘a".repeat(n)} ${' "a'.repeat(n)} ${"“".repeat(n)} ${"_".repeat(n)}A`;
    const t0 = performance.now();
    linked(text);
    return performance.now() - t0;
  };
  time(1000);
  // Read again at every letter, 100,000 of them take seconds.
  expect(time(100_000)).toBeLessThan(500);
});

test("someone he hid stays plain", () => {
  expect(
    withPeopleLinked("Zoé and Gaston.", people, (r) => r === "person:zoe")
  ).toBe("Zoé and [Gaston](life:person:gaston).");
});
