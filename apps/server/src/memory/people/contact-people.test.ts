import { expect, test } from "bun:test";

import { ContactPerson, contactIdOf } from "../../records/contact-person";
import { Correction } from "../../records/correction";
import { PersonRef } from "../../records/fields";
import {
  InferredPerson,
  peopleOutsideDirectoryOf,
} from "../../records/inferred-person";
import { Person } from "../../records/people-file";
import type { Contact } from "../../sources/shared/normalize";
import { answeredBy } from "../episodes/episode-people";
import type { ContactNow } from "./contact-people";
import { contactPeopleOf, contactsNow } from "./contact-people";
import { readDetails } from "./details";
import { isSameNameOrHandle } from "./name-reading";
import { personPicturesOf } from "./person-pictures";
import { meant } from "./read-people";
import { foldsOf, requestOwnerOf } from "./who";

const AT = "2026-11-12T03:00:00.000Z";
const card = (id: string, name: string | null, handles: string[]): Contact => ({
  addresses: [],
  birthday: null,
  company: null,
  handles,
  id,
  labels: {},
  name,
  profiles: [],
  related: [],
  work: null,
});
const seenOf = (...keys: string[]) => new Set(keys);
/** The people a run of the night leaves, from the cards and what was stored. */
const after = (
  cards: Contact[],
  stored: ContactPerson[],
  seen: Set<string>
) => {
  const lines = contactPeopleOf(cards, stored, seen, AT);
  return {
    lines,
    now: contactsNow([...stored, ...lines]),
    stored: [...stored, ...lines],
  };
};
const ANA = card("card-ana", "Ana Lopez", [
  "+33 6 11 11 11 11",
  "ana@example.com",
]);
const ANA_KEY = "611111111";

test("a card whose handle his messages hold becomes a person, under an id from the card, once", () => {
  const first = after(
    [ANA, card("card-ben", "Ben Ito", ["+33622222222"])],
    [],
    seenOf(ANA_KEY)
  );
  // Ben wrote nothing Life holds: his card is not copied.
  expect(first.now).toEqual([
    {
      card: "card-ana",
      handles: ["+33 6 11 11 11 11", "ana@example.com"],
      id: contactIdOf("card-ana"),
      name: "Ana Lopez",
    },
  ]);
  expect(PersonRef.safeParse(`person:${first.now[0]?.id}`).success).toBe(true);
  expect(ContactPerson.safeParse({ ...first.lines[0], id: "x" }).success).toBe(
    false
  );
  // The same cards again: nothing to append.
  expect(after([ANA], first.stored, seenOf(ANA_KEY)).lines).toEqual([]);
});

test("a handle's kind decides its key: a network's id never reads as whoever's number ends in its digits, either way (#708)", () => {
  // Bea's number ends 677777777; Dan's Telegram id is those digits.
  const dan = Person.parse({
    handles: { email: [], phone: [], telegram: "677777777", whatsapp: [] },
    id: "dan",
    name: "Dan Low",
  });
  for (const directory of [
    [...truth, dan],
    [dan, ...truth],
  ]) {
    const { resolve } = foldsOf(directory, [], [], []);
    expect(resolve("677777777", "telegram")).toBe("person:dan");
    expect(resolve("677777777")).toBe("person:dan");
    // The same digits from the Phone app are a number: Bea's, never Dan's id.
    expect(resolve("677777777", "phone")).toBe("person:bea");
    expect(resolve("+33677777777", "whatsapp")).toBe("person:bea");
    expect(resolve("+33 6 77 77 77 77")).toBe("person:bea");
  }
  const { resolve } = foldsOf(truth, [], [], []);
  expect(resolve("677777777", "telegram")).toBeNull();
  // An Instagram id ending the same, read from its source or copied out of it; a Matrix id containing the same digits.
  expect(resolve("17841400677777777", "instagram")).toBeNull();
  expect(resolve("17841400677777777")).toBeNull();
  expect(resolve("@telegram_677777777:bridge.example")).toBeNull();
  // A GitHub login shaped like a phone is a login.
  const ann = now("card-ann", "Ann Lee", ["+1 415-555-0123"]);
  expect(
    foldsOf([], [], [], [ann]).resolve("415-555-0123", "github")
  ).toBeNull();
  // The Phone app's bare number is a phone; the same number copied out alone is read as written.
  const bare = foldsOf(
    [],
    [],
    [],
    [now("card-cal", "Cal Moe", ["4155550124"])]
  );
  expect(bare.resolve("4155550124", "phone")).toBe(
    `person:${contactIdOf("card-cal")}`
  );
  expect(bare.resolve("4155550124")).toBeNull();
});

test("a card's bare number is a phone: it folds into whoever has that number in truth/", () => {
  const ivy = Person.parse({
    handles: { email: [], phone: ["+14155550125"], whatsapp: [] },
    id: "ivy",
    name: "Ivy Park",
  });
  const ivyCard = now("card-ivy", "Ivy at work", ["4155550125"]);
  const folds = foldsOf([ivy], [], [], [ivyCard]);
  expect(folds.canon(`person:${ivyCard.id}`)).toBe("person:ivy");
  expect(
    requestOwnerOf({ ...folds, contacts: [] })({
      handles: ivyCard.handles,
      id: "x",
    })
  ).toBe("person:ivy");
});

test("his word on a number, typed with spaces, meets the number as a source writes it", () => {
  const said = Correction.parse({
    at: AT,
    kind: "this-is",
    nameOrHandle: "+33 6 12 34 56 78",
    person: "person:bea",
    schemaVersion: 1,
  });
  expect(
    foldsOf(truth, [], [said], []).resolve("+33612345678", "whatsapp")
  ).toBe("person:bea");
});

test("his word on a number never meets a network id holding its digits, nor his word on an id a number (#708)", () => {
  const said = (nameOrHandle: string, person: string) =>
    Correction.parse({
      at: AT,
      kind: "this-is",
      nameOrHandle,
      person,
      schemaVersion: 1,
    });
  const onNumber = foldsOf(truth, [], [said("+33699999999", "person:bea")], []);
  expect(onNumber.resolve("33699999999", "telegram")).toBeNull();
  expect(onNumber.resolve("+33699999999", "whatsapp")).toBe("person:bea");
  const onId = foldsOf(truth, [], [said("699999999", "person:bea")], []);
  expect(onId.resolve("+33699999999", "whatsapp")).toBeNull();
  expect(onId.resolve("699999999", "telegram")).toBe("person:bea");
});

test("kindless stores keep kinds apart too: a rejection of a bare Phone number holds, a guess on a number is not an id, a ruling on an id leaves a card's number alone (#708)", () => {
  const rejected = Correction.parse({
    at: AT,
    kind: "not-this-person",
    nameOrHandle: "699999999",
    person: "person:guess-1",
    schemaVersion: 1,
  });
  const guess: InferredPerson = {
    area: null,
    at: AT,
    confidence: 0.9,
    evidence: [{ quote: "hi", unit: "unit_000000000001" }],
    id: "guess-1",
    madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
    name: "Gus",
    namesAndHandles: ["+33699999999"],
    project: null,
    relation: "friend",
    schemaVersion: 1,
  };
  const folds = (corrections: Correction[]) =>
    foldsOf([], [guess], corrections, []);
  expect(folds([]).resolve("699999999", "phone")).toBe("person:guess-1");
  expect(folds([rejected]).resolve("699999999", "phone")).toBeNull();
  expect(folds([]).resolve("33699999999", "telegram")).toBeNull();
  expect(isSameNameOrHandle("+33 6 99 99 99 99", "33699999999")).toBe(false);
  expect(isSameNameOrHandle("+33 6 99 99 99 99", "+33699999999")).toBe(true);
  expect(isSameNameOrHandle("0699999999", "0699999999")).toBe(true);
});

test("a bridged avatar ending in someone's digits is no one's picture", () => {
  const folds = foldsOf(truth, [], [], []);
  const placed = personPicturesOf(
    [],
    [
      {
        pictures: [
          { bytes: new Uint8Array([0xff, 0xd8]), handles: ["118220677777777"] },
        ],
        source: "instagram",
      },
    ],
    { ownerOfCard: () => undefined, resolve: folds.resolve }
  );
  expect(placed.index).toEqual({});
});

test("a card renamed, given a number or deleted keeps its person", () => {
  const first = after([ANA], [], seenOf(ANA_KEY));
  const renamed = after(
    [{ ...ANA, handles: [...ANA.handles, "+33644444444"], name: "Ana L." }],
    first.stored,
    seenOf()
  );
  expect(renamed.now).toEqual([
    {
      card: "card-ana",
      handles: ["+33 6 11 11 11 11", "ana@example.com", "+33644444444"],
      id: contactIdOf("card-ana"),
      name: "Ana L.",
    },
  ]);
  // The card is gone from Contacts: nothing is appended, the person stays.
  const deleted = after([], renamed.stored, seenOf());
  expect(deleted.lines).toEqual([]);
  expect(deleted.now).toEqual(renamed.now);
});

test("two cards sharing a handle are one person under one name, never under two", () => {
  // The same person in two accounts: one person, the second card's other handle with it.
  const twice = after(
    [
      ANA,
      card("card-ana-icloud", "ana lopez", [
        "+33611111111",
        "ana@work.example",
      ]),
    ],
    [],
    seenOf(ANA_KEY)
  );
  expect(twice.now.map((p) => [p.card, p.handles])).toEqual([
    [
      "card-ana",
      [
        "+33 6 11 11 11 11",
        "ana@example.com",
        "+33611111111",
        "ana@work.example",
      ],
    ],
  ]);
  // Another name on the same number: the first card (by its id) keeps the number, the other is not that person.
  const other = after(
    [ANA, card("card-zed", "Zed Other", ["+33611111111", "+33655555555"])],
    [],
    seenOf(ANA_KEY, "655555555")
  );
  expect(other.now.map((p) => [p.card, p.handles])).toEqual([
    ["card-ana", ["+33 6 11 11 11 11", "ana@example.com"]],
    ["card-zed", ["+33655555555"]],
  ]);
});

const truth = [
  Person.parse({
    aliases: ["Bea"],
    handles: { email: [], phone: ["+33677777777"], whatsapp: [] },
    id: "bea",
    name: "Beatrice Roy",
  }),
];
const now = (id: string, name: string, handles: string[]): ContactNow => ({
  card: id,
  handles,
  id: contactIdOf(id),
  name,
});
const guess = (id: string, handles: string[]): InferredPerson => ({
  area: null,
  at: AT,
  confidence: 0.9,
  evidence: [{ quote: "hello there", unit: "unit_1" }],
  id,
  madeBy: { engine: "codex", model: "m", prompt: "p", run: "r" },
  name: "the neighbour",
  namesAndHandles: handles,
  person: null,
  project: null,
  relation: "a neighbour",
  schemaVersion: 1,
});

test("a contact person is read by a handle of its card, however written, and by its name; his word and truth/ come first", () => {
  const ana = now("card-ana", "Ana Lopez", [
    "+33 6 11 11 11 11",
    "ana@example.com",
  ]);
  const self = `person:${ana.id}`;
  const { resolve } = foldsOf(truth, [], [], [ana]);
  // A bare number is a phone where it was read as one (a Messages sender); as written alone, an id.
  expect(resolve("0611111111", "imessage")).toBe(self);
  expect(resolve("0611111111")).toBeNull();
  expect(resolve("+33611111111")).toBe(self);
  expect(resolve("ANA@example.com")).toBe(self);
  // The name another source gives (a face he named in Photos, an export's display name).
  expect(resolve("Ana Lopez")).toBe(self);
  expect(resolve("Ana")).toBeNull();
  // A name two contact people share is nobody.
  const twin = now("card-ana-2", "Ana Lopez", ["+33688888888"]);
  expect(foldsOf(truth, [], [], [ana, twin]).resolve("Ana Lopez")).toBeNull();
  const said = (c: object) =>
    Correction.parse({ at: AT, schemaVersion: 1, ...c });
  expect(
    foldsOf(
      truth,
      [],
      [
        said({
          kind: "this-is",
          nameOrHandle: "+33611111111",
          person: "person:bea",
        }),
      ],
      [ana]
    ).resolve("+33611111111")
  ).toBe("person:bea");
  expect(
    foldsOf(
      truth,
      [],
      [
        said({
          kind: "not-this-person",
          nameOrHandle: "+33611111111",
          person: self,
        }),
      ],
      [ana]
    ).resolve("+33611111111")
  ).toBeNull();
});

test("one person across every channel: a card of someone in truth/ is that person and brings its other handles; a guess for its number is the contact person", () => {
  // Bea is in truth/ under one number; her card holds a second number and an email, and goes by her alias.
  const bea = now("card-bea", "Bea", [
    "+33677777777",
    "+33699999999",
    "bea@example.com",
  ]);
  const byName = now("card-bea-old", "Beatrice Roy", ["+33600000009"]);
  const ana = now("card-ana", "Ana Lopez", ["+33611111111"]);
  const inferred = [guess("inf_the-neighbour", ["+33611111111"])];
  const { canon, resolve } = foldsOf(truth, inferred, [], [bea, byName, ana]);
  // Every channel reads as Bea: her number in truth/, her card's second number and email, the name a photo carries.
  for (const nameOrHandle of [
    "+33677777777",
    "+33699999999",
    "bea@example.com",
    "Beatrice Roy",
    "bea",
    "+33600000009",
  ]) {
    expect(resolve(nameOrHandle)).toBe("person:bea");
  }
  expect(canon(`person:${bea.id}`)).toBe("person:bea");
  expect(canon(`person:${byName.id}`)).toBe("person:bea");
  // The guess Life made for Ana's number is Ana: refs stored under the guess keep working.
  expect(canon("person:inf_the-neighbour")).toBe(`person:${ana.id}`);
  expect(resolve("+33611111111")).toBe(`person:${ana.id}`);
  // No question is spent on her number, and by name she is found.
  expect(answeredBy(resolve, inferred)("+33611111111")).toBe(true);
  const found = meant("Ana Lopez", {
    canon,
    outsideDirectory: peopleOutsideDirectoryOf([bea, byName, ana], inferred),
    resolve,
    truth: { organizations: [], people: truth },
  });
  expect(found.known).toBe(ana.id);
  // Folded people are not listed twice.
  expect(found.all.map((p) => p.id)).toEqual(["bea", ana.id]);
});

test("a card renamed and nothing else is the same person under its new name", () => {
  const first = after([ANA], [], seenOf(ANA_KEY));
  const renamed = after(
    [{ ...ANA, name: "Ana Maria" }],
    first.stored,
    seenOf()
  );
  expect(renamed.lines).toHaveLength(1);
  expect(renamed.now.map((p) => [p.id, p.name])).toEqual([
    [contactIdOf("card-ana"), "Ana Maria"],
  ]);
});

test("his Contacts outrank a guess: a model's link of one number to someone in truth/ does not move the card", () => {
  const ana = now("card-ana", "Ana Lopez", ["+33611111111", "+33612121212"]);
  const linked = {
    ...guess("inf_the-neighbour", ["+33611111111"]),
    person: "person:bea",
  };
  const { canon, resolve } = foldsOf(truth, [linked], [], [ana]);
  expect(resolve("+33611111111")).toBe(`person:${ana.id}`);
  expect(resolve("+33612121212")).toBe(`person:${ana.id}`);
  expect(canon("person:inf_the-neighbour")).toBe(`person:${ana.id}`);
});

test("a card that shares only a short name with someone whose numbers are known is someone else", () => {
  // Bea's numbers are in truth/: a card "Bea" under another number is not her; a card under her whole name is.
  const other = now("card-other-bea", "Bea", ["+33600000042"]);
  const { canon, resolve } = foldsOf(truth, [], [], [other]);
  expect(canon(`person:${other.id}`)).toBe(`person:${other.id}`);
  expect(resolve("+33600000042")).toBe(`person:${other.id}`);
  // Her whole name on another number is her second number, unless he said that number is not her.
  const second = now("card-bea-2", "Beatrice Roy", ["+33 6 00 00 00 44"]);
  expect(foldsOf(truth, [], [], [second]).resolve("0600000044", "phone")).toBe(
    "person:bea"
  );
  const notHer = Correction.parse({
    at: AT,
    kind: "not-this-person",
    nameOrHandle: "+33600000044",
    person: "person:bea",
    schemaVersion: 1,
  });
  expect(
    foldsOf(truth, [], [notHer], [second]).resolve("0600000044", "phone")
  ).toBe(`person:${second.id}`);
  // Someone truth/ gives no number: nothing says otherwise, so a card under one of their names is them.
  const cy = Person.parse({
    aliases: ["Cy"],
    id: "cyril",
    name: "Cyril Blanc",
  });
  const cyCard = now("card-cy", "Cy", ["+33600000043"]);
  expect(foldsOf([cy], [], [], [cyCard]).resolve("+33600000043")).toBe(
    "person:cyril"
  );
});

test("a card whose whole name says one person and whose number says another is no one's: Life does not guess", () => {
  // A card under Cyril's whole name holds Bea's number and an address (a card he renamed, or two people in one card).
  const cyril = Person.parse({
    handles: { email: [], phone: ["+33600000050"], whatsapp: [] },
    id: "cyril",
    name: "Cyril Blanc",
  });
  const mixed = now("card-mixed", "Cyril Blanc", [
    "+33677777777",
    "cy@example.com",
  ]);
  const self = `person:${mixed.id}`;
  const { ambiguousCards, canon, resolve } = foldsOf(
    [...truth, cyril],
    [],
    [],
    [mixed]
  );
  expect(ambiguousCards).toEqual([
    { card: self, people: ["person:cyril", "person:bea"] },
  ]);
  // Whatever the order of its handles, and with Cyril's own number on it too.
  const reordered = now("card-mixed", "Cyril Blanc", [
    "+33600000050",
    "cy@example.com",
    "+33677777777",
  ]);
  expect(
    foldsOf([...truth, cyril], [], [], [reordered]).ambiguousCards
  ).toEqual([{ card: self, people: ["person:cyril", "person:bea"] }]);
  // Once he says whose the card is, it is placed and no longer listed.
  const settled = foldsOf(
    [...truth, cyril],
    [],
    [
      Correction.parse({
        at: AT,
        from: self,
        kind: "same-person",
        schemaVersion: 1,
        to: "person:bea",
      }),
    ],
    [mixed]
  );
  expect(settled.ambiguousCards).toEqual([]);
  expect(settled.resolve("cy@example.com")).toBe("person:bea");
  expect(canon(self)).toBe(self);
  // Its picture follows: the card's own until he says, then Bea's; never the first number's person by itself.
  const picture = [
    {
      bytes: new Uint8Array([0xff, 0xd8]),
      card: { handles: mixed.handles, id: mixed.card },
    },
  ];
  const placedOn = (f: Pick<typeof settled, "canon" | "resolve">) =>
    Object.keys(
      personPicturesOf(picture, [], {
        ownerOfCard: requestOwnerOf({ ...f, contacts: [mixed] }),
        resolve: f.resolve,
      }).index
    );
  // A card Life never kept as a contact person: the one person its handles name, no one when they name two.
  const owner = requestOwnerOf({ ...settled, contacts: [] });
  expect(owner({ handles: ["+33677777777"], id: "card-x" })).toBe("person:bea");
  expect(
    owner({ handles: ["+33677777777", "+33600000050"], id: "card-x" })
  ).toBeUndefined();
  expect(placedOn({ canon, resolve })).toEqual([self]);
  expect(placedOn(settled)).toEqual(["person:bea"]);
  // Its details follow the same rule (`requestOwnerOf`): the card's own, never Cyril's or Bea's by a handle alone.
  const mixedRecord: Contact = {
    addresses: [],
    birthday: null,
    company: null,
    handles: mixed.handles,
    id: mixed.card,
    labels: {},
    name: mixed.name,
    profiles: [],
    related: [],
    work: "Pilot",
  };
  const workOf = (f: Pick<typeof settled, "canon" | "resolve">, ref: string) =>
    readDetails(
      {
        ownerOfCard: requestOwnerOf({ ...f, contacts: [mixed] }),
        truth: { people: [] },
      },
      [mixedRecord]
    )(ref).find((l) => l.kind === "work")?.text;
  expect(workOf({ canon, resolve }, self)).toBe("Pilot");
  expect(workOf({ canon, resolve }, "person:cyril")).toBeUndefined();
  expect(workOf(settled, "person:bea")).toBe("Pilot");
  // The number truth/ knows is still Bea's; the address is the card's own, neither Bea's nor Cyril's.
  expect(resolve("+33677777777")).toBe("person:bea");
  expect(resolve("cy@example.com")).toBe(self);
  // His word in truth/ settles it: the address is Bea's, whatever the card is called.
  const bea = Person.parse({
    ...truth[0],
    handles: {
      email: ["cy@example.com"],
      phone: ["+33677777777"],
      whatsapp: [],
    },
  });
  expect(foldsOf([bea, cyril], [], [], [mixed]).resolve("cy@example.com")).toBe(
    "person:bea"
  );
});

const ruth = Person.parse({
  birthday: "1980-03-14",
  handles: { email: [], phone: ["+33600000060"], whatsapp: [] },
  id: "ruth",
  name: "Ruth Vale",
});
const withBirthday = (c: ContactNow, birthday: string): ContactNow => ({
  ...c,
  birthday,
});

test("a card under another surname with the directory person's first name and birthday folds into them", () => {
  const c = withBirthday(
    now("card-ruth", "Ruth Marsh", ["+33600000061"]),
    "1980-03-14"
  );
  expect(foldsOf([ruth], [], [], [c]).canon(`person:${c.id}`)).toBe(
    "person:ruth"
  );
  // A card with no year matches a person with one; years that differ do not.
  const noYear = withBirthday(c, "--03-14");
  expect(foldsOf([ruth], [], [], [noYear]).canon(`person:${c.id}`)).toBe(
    "person:ruth"
  );
  const otherYear = withBirthday(c, "1981-03-14");
  expect(foldsOf([ruth], [], [], [otherYear]).canon(`person:${c.id}`)).toBe(
    `person:${c.id}`
  );
  // The same first name with another birthday stays apart.
  const otherDay = withBirthday(c, "1980-03-15");
  expect(foldsOf([ruth], [], [], [otherDay]).canon(`person:${c.id}`)).toBe(
    `person:${c.id}`
  );
});

test("a hyphenated first name is a first name: the first word is taken before the name is normalized", () => {
  const jp = Person.parse({
    birthday: "1975-07-01",
    id: "jean-pierre",
    name: "Jean-Pierre Vale",
  });
  const c = withBirthday(now("card-jp", "Jean-Pierre Marsh", []), "1975-07-01");
  expect(foldsOf([jp], [], [], [c]).canon(`person:${c.id}`)).toBe(
    "person:jean-pierre"
  );
  const jean = withBirthday(now("card-jean", "Jean Marsh", []), "1975-07-01");
  expect(foldsOf([jp], [], [], [jean]).canon(`person:${jean.id}`)).toBe(
    `person:${jean.id}`
  );
});

test("a card whose birthday says one person and whose handle says another is ambiguous; one he ruled out does not fold", () => {
  const c = withBirthday(
    now("card-ruth", "Ruth Marsh", ["+33677777777"]),
    "1980-03-14"
  );
  const self = `person:${c.id}`;
  expect(foldsOf([ruth, ...truth], [], [], [c]).ambiguousCards).toEqual([
    { card: self, people: ["person:bea", "person:ruth"] },
  ]);
  // Two directory people with that first name and birthday: torn too.
  const twin = Person.parse({ ...ruth, id: "ruth-two", name: "Ruth Cole" });
  expect(foldsOf([ruth, twin], [], [], [c]).ambiguousCards).toHaveLength(1);
  const notHer = Correction.parse({
    at: AT,
    kind: "not-this-person",
    nameOrHandle: "+33677777777",
    person: "person:ruth",
    schemaVersion: 1,
  });
  expect(foldsOf([ruth], [], [notHer], [c]).canon(self)).toBe(self);
});

test("a kept card that gains a birthday appends one line, and a second night none", () => {
  const first = after([ANA], [], seenOf(ANA_KEY));
  const born = after([{ ...ANA, birthday: "--05-02" }], first.stored, seenOf());
  expect(born.lines.map((l) => l.birthday)).toEqual(["--05-02"]);
  expect(contactsNow(born.stored)[0]?.birthday).toBe("--05-02");
  expect(
    after([{ ...ANA, birthday: "--05-02" }], born.stored, seenOf()).lines
  ).toEqual([]);
});

test("a card that loses its birthday keeps the one Life held: no line, the person still has it", () => {
  const first = after([{ ...ANA, birthday: "--05-02" }], [], seenOf(ANA_KEY));
  const lost = after([ANA], first.stored, seenOf());
  expect(lost.lines).toEqual([]);
  expect(contactsNow(lost.stored)[0]?.birthday).toBe("--05-02");
});

test("a reading says which source named the person and whether the name is shared, so a typed answer can refuse a guess", () => {
  const ana = now("card-ana", "Ana Lopez", ["+33611111111"]);
  const twin = now("card-ana-2", "Ana Lopez", ["+33688888888"]);
  const { readingNow } = foldsOf(
    truth,
    [{ ...guess("inf_kit", ["Kit"]), name: "Kit" }],
    [],
    [ana, twin]
  );
  expect(readingNow("Beatrice Roy")).toEqual({
    by: "truth",
    isShared: false,
    ref: "person:bea",
  });
  expect(readingNow("Kit")).toEqual({
    by: "guess",
    isShared: false,
    ref: "person:inf_kit",
  });
  expect(readingNow("Ana Lopez")).toBeNull();
  expect(readingNow("+33611111111")).toMatchObject({ by: "contacts" });
});
