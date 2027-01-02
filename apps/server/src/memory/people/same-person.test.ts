import { expect, test } from "bun:test";

import { Person } from "../../records/people-file";
import { about, inputs } from "../../test-data/owner-requests-test-inputs";
import { inferred, said } from "../../test-data/record-fixtures";
import { requestOrderOf } from "../asks/what-waits";
import { requestsForOwnerOf } from "../needs-owner/owner-request-model";
import { knownTestOf } from "../refs/ref-kinds";
import {
  samePersonAsksOf,
  samePersonPairOf,
  samePersonPairsOf,
  samePersonRefOf,
} from "./same-person";
import { foldsOf } from "./who";

// The likely matches, made-up people: a guess with a handle and someone else going by its whole name.

const LINE = "_u1";
const kit = { ...inferred("inf_kit", [LINE, "+33600000001"]), name: "Kit Lee" };
const cousin = Person.parse({
  id: "kit-lee",
  name: "Kit Lee",
  relation: "his cousin",
});
const pairsOf = (
  over: {
    contacts?: { card: string; handles: string[]; id: string; name: string }[];
    corrections?: ReturnType<typeof said>[];
    directory?: Person[];
    guesses?: (typeof kit)[];
    isKnownToHim?: (ref: string) => boolean;
  } = {}
) => {
  const directory = over.directory ?? [cousin];
  const guesses = over.guesses ?? [kit];
  const corrections = over.corrections ?? [];
  const contacts = over.contacts ?? [];
  const folds = foldsOf(directory, guesses, corrections, contacts);
  return samePersonPairsOf({
    ...folds,
    contacts,
    corrections,
    inferred: guesses,
    isKnownToHim: over.isKnownToHim ?? knownTestOf(corrections),
    isOrganization: () => false,
    readingNow: folds.readingNow,
    relationOf: () => null,
    truth: { people: directory },
  }).map(({ guess, other }) => `${guess} ~ ${other}`);
};

test("a guess Life uses and someone in his directory going by its whole name make one pair, bound to both in its ref", () => {
  expect(pairsOf()).toEqual(["person:inf_kit ~ person:kit-lee"]);
  // A name with a particle is still a name.
  const anna = Person.parse({ id: "anna", name: "Anna de Vries" });
  expect(
    pairsOf({
      directory: [anna],
      guesses: [{ ...kit, name: "Anna de Vries" }],
    })
  ).toEqual(["person:inf_kit ~ person:anna"]);
  expect(
    samePersonPairOf(samePersonRefOf("person:inf_kit", "person:kit-lee"))
  ).toEqual({
    guess: "person:inf_kit",
    other: "person:kit-lee",
  });
});

test("never asked: one name, a guess with no handle, a guess Life is sure of, a fold, a pair he answered either way or by a handle written another way", () => {
  const jp = Person.parse({ id: "jp", name: "Jean-Pierre" });
  expect(
    pairsOf({ directory: [jp], guesses: [{ ...kit, name: "Jean-Pierre" }] })
  ).toEqual([]);
  expect(
    pairsOf({ guesses: [{ ...kit, namesAndHandles: ["Kit Lee"] }] })
  ).toEqual([]);
  // Already confirmed by his word (`isKnownToHim`): not paired as a guess.
  expect(pairsOf({ isKnownToHim: () => true })).toEqual([]);
  // Confident inferred person (>= 0.85, unconfirmed) sharing a full name IS paired (gap 94).
  expect(pairsOf({ guesses: [{ ...kit, confidence: 0.92 }] })).toEqual([
    "person:inf_kit ~ person:kit-lee",
  ]);
  // A description is no name: two guesses described alike are not asked about.
  const plumber = { ...kit, name: "the shop plumber" };
  const plumber2 = {
    ...inferred("inf_p2", ["+33600000005"]),
    name: "the shop plumber",
  };
  expect(pairsOf({ directory: [], guesses: [plumber, plumber2] })).toEqual([]);
  // His "No" on the guess's only handle, then his "Different people": the handle reads as no one, never asked again.
  const one = { ...kit, namesAndHandles: ["+33600000001"] };
  expect(
    pairsOf({
      corrections: [
        said({
          kind: "not-this-person",
          nameOrHandle: "+33600000001",
          person: "person:inf_kit",
        }),
        said({
          kind: "not-this-person",
          nameOrHandle: "+33600000001",
          person: "person:kit-lee",
        }),
      ],
      guesses: [one],
    })
  ).toEqual([]);
  expect(
    pairsOf({
      corrections: [
        said({
          from: "person:inf_kit",
          kind: "same-person",
          to: "person:kit-lee",
        }),
      ],
    })
  ).toEqual([]);
  const no = (nameOrHandle: string, person: string) =>
    said({ kind: "not-this-person", nameOrHandle, person });
  // His "Different people" on a handle, and on the phone written another way.
  expect(pairsOf({ corrections: [no(LINE, "person:kit-lee")] })).toEqual([]);
  expect(
    pairsOf({ corrections: [no("+33 6 00 00 00 01", "person:kit-lee")] })
  ).toEqual([]);
  // Two guesses: refused on the other one's handle, and after the refused one folded into a third.
  const twin = { ...inferred("inf_kit-2", ["+33600000002"]), name: "Kit Lee" };
  expect(
    pairsOf({
      corrections: [no("+33600000002", "person:inf_kit")],
      directory: [],
      guesses: [kit, twin],
    })
  ).toEqual([]);
  const third = { ...inferred("inf_kit-3", ["+33600000003"]), name: "Kit Lee" };
  const folded = pairsOf({
    corrections: [
      no(LINE, "person:inf_kit-2"),
      said({
        from: "person:inf_kit",
        kind: "same-person",
        to: "person:inf_kit-3",
      }),
    ],
    directory: [],
    guesses: [kit, twin, third],
  });
  expect(folded).toEqual([]);
});

test("a guess whose one name another of Life's readings links to someone he knows is one pair with that name as its context; another guess by that name is not", () => {
  const sun = Person.parse({ id: "sun", name: "Sun" });
  const heard = {
    ...inferred("inf_sun-heard", ["Sunny"]),
    name: "Sun",
    person: "person:sun",
  };
  const account = { ...inferred("inf_sunny", ["_ig_42"]), name: "Sunny" };
  const pairs = (directory: Person[], guesses = [account, heard]) =>
    samePersonPairsOf({
      ...foldsOf(directory, guesses, [], []),
      contacts: [],
      corrections: [],
      inferred: guesses,
      isKnownToHim: knownTestOf([]),
      isOrganization: () => false,
      relationOf: () => null,
      truth: { people: directory },
    });
  const [pair] = pairs([sun]);
  if (!pair) {
    throw new Error("expected pair");
  }
  expect(pair).toMatchObject({
    called: "Sunny",
    guess: "person:inf_sunny",
    other: "person:sun",
  });
  const [asked] = samePersonAsksOf(
    {
      nameOf: (r) => r.slice(7),
      partyOf: (ref) => ({ kind: "person", name: ref.slice(7), ref }),
    },
    [pair]
  );
  expect(asked?.context).toBe(
    "Life knows sun by the name “Sunny” too; no handle joins them."
  );
  // His "Different people" on its handle: never asked again.
  expect(
    samePersonPairsOf({
      ...foldsOf([sun], [account, heard], [], []),
      contacts: [],
      corrections: [
        said({
          kind: "not-this-person",
          nameOrHandle: "_ig_42",
          person: "person:sun",
        }),
      ],
      inferred: [account, heard],
      isKnownToHim: knownTestOf([]),
      isOrganization: () => false,
      relationOf: () => null,
      truth: { people: [sun] },
    })
  ).toEqual([]);
  // Two unconfirmed confident guesses sharing a single-word name are NOT paired via `called`.
  expect(
    pairs(
      [],
      [
        { ...account, confidence: 0.92 },
        {
          ...inferred("inf_sunny-sure", ["Sunny", "_wa_99"]),
          confidence: 0.95,
          name: "Sunny",
        },
      ]
    )
  ).toEqual([]);
  // A name two of his people share, linked to one of them, asks nothing.
  const sunnyToo = Person.parse({
    aliases: ["Sunny"],
    id: "sun-2",
    name: "Sun Two",
  });
  expect(pairs([{ ...sun, aliases: ["Sunny"] }, sunnyToo])).toEqual([]);
  const twin = {
    ...inferred("inf_sunny-2", ["Sunny", "_ig_43"]),
    name: "Sunny",
  };
  expect(pairs([], [account, twin])).toEqual([]);
});

test("two guesses going by one whole name are one card whichever comes first, asked of the smaller id; a native handle counts; a Contacts card counts too", () => {
  const twin = { ...inferred("inf_kit-2", ["_u91_abc"]), name: "Kit Lee" };
  expect(pairsOf({ directory: [], guesses: [twin, kit] })).toEqual([
    "person:inf_kit ~ person:inf_kit-2",
  ]);
  expect(
    pairsOf({
      directory: [],
      guesses: [{ ...kit, namesAndHandles: ["Kit Lee"] }, twin],
    })
  ).toEqual(["person:inf_kit-2 ~ person:inf_kit"]);
  expect(
    pairsOf({
      contacts: [
        {
          card: "c1",
          handles: ["+33600000009"],
          id: "con_kit",
          name: "Kit Lee",
        },
      ],
      directory: [],
    })
  ).toEqual(["person:inf_kit ~ person:con_kit"]);
});

test("two unfolded Contacts cards sharing a full name and different handles are paired once and suppressed after his answer; ambiguous cards are skipped", () => {
  const c1 = {
    card: "c1",
    handles: ["+33600000011"],
    id: "con_kit-1",
    name: "Kit Lee",
  };
  const c2 = {
    card: "c2",
    handles: ["kit@example.com"],
    id: "con_kit-2",
    name: "Kit Lee",
  };
  expect(pairsOf({ contacts: [c1, c2], directory: [], guesses: [] })).toEqual([
    "person:con_kit-1 ~ person:con_kit-2",
  ]);
  // After "Different" (`not-this-person` on c1's handle): never asked again.
  expect(
    pairsOf({
      contacts: [c1, c2],
      corrections: [
        said({
          kind: "not-this-person",
          nameOrHandle: "+33600000011",
          person: "person:con_kit-2",
        }),
      ],
      directory: [],
      guesses: [],
    })
  ).toEqual([]);
  // After "Same person": never asked again.
  expect(
    pairsOf({
      contacts: [c1, c2],
      corrections: [
        said({
          from: "person:con_kit-1",
          kind: "same-person",
          to: "person:con_kit-2",
        }),
      ],
      directory: [],
      guesses: [],
    })
  ).toEqual([]);
  // Two truth/ entries with the same full name are owner-authored and never paired.
  const cousin2 = Person.parse({ id: "kit-lee-2", name: "Kit Lee" });
  expect(pairsOf({ directory: [cousin, cousin2], guesses: [] })).toEqual([]);
});

test("a same-person pair is asked once even with no kept line or matter riding on it, and undated pairs sort after dated cards", () => {
  const pair = {
    called: null,
    guess: "person:inf_a",
    handles: ["+33600000001"],
    lines: ["the plumber, +33600000001", "his cousin"] as [string, string],
    other: "person:dana",
  };
  const asked = requestsForOwnerOf(
    inputs([about("person:inf_a")], { samePersons: [pair] })
  ).filter((x) => x.group === "same person");
  expect(
    asked.map((x) => [x.ref, x.about, x.options.map((o) => o.id)])
  ).toEqual([
    [
      samePersonRefOf("person:inf_a", "person:dana"),
      ["+33600000001"],
      ["same-person", "not-this-person"],
    ],
  ]);
  expect(asked[0]?.question).toBe(
    "Is person:inf_a (the plumber, +33600000001) the same person as Dana (his cousin)?"
  );
  // Asked even when no kept observation or matter rides on either person (gap 78).
  const withoutLines = requestsForOwnerOf(
    inputs([about("person:x")], { samePersons: [pair] })
  ).filter((x) => x.group === "same person");
  expect(withoutLines.map((x) => x.ref)).toEqual([
    samePersonRefOf("person:inf_a", "person:dana"),
  ]);
  // Undated (`day: ""`) sorts AFTER dated cards, never jumping ahead of them.
  const ordered = requestOrderOf(
    [
      {
        day: "",
        deadline: null,
        group: "same person",
        matter: null,
        ref: "same:a~b",
        ridesOn: { matterIds: [] },
      },
      {
        day: "2026-12-28",
        deadline: null,
        group: "name",
        matter: null,
        ref: "name:dated",
        ridesOn: { matterIds: [] },
      },
    ],
    new Date("2026-12-29T00:00:00Z")
  );
  expect(ordered.map((x) => x.ref)).toEqual(["name:dated", "same:a~b"]);
});
