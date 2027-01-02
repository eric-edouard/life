import { afterEach, expect, setSystemTime, test } from "bun:test";

import type { Episode } from "../../records/episode";
import { guessTestOf, latestInUseOf } from "../refs/ref-kinds";
import { episodeGroup, episodeText, guessedOf } from "./doubts";

afterEach(() => {
  setSystemTime();
});

test("a line rests on a guess when who it's about is only inferred, each guessed person once, as read today", () => {
  const refOf = (r: string) => (r === "person:sam" ? "person:inf_sam" : r);
  const peopleWith = (corrections: Parameters<typeof guessTestOf>[0] = []) => ({
    isGuess: (r: string) =>
      guessTestOf(
        corrections,
        latestInUseOf([
          { confidence: 0.6, id: "inf_kit" },
          { confidence: 0.9, id: "inf_fedex" },
        ])
      )(refOf(r)),
    refOf,
  });
  const people = peopleWith();
  const o = (over = {}) => ({
    about: undefined,
    subjects: ["person:zoe"],
    ...over,
  });
  expect(guessedOf(o(), people)).toEqual([]);
  expect(guessedOf(o({ about: "person:inf_kit" }), people)).toEqual([
    "person:inf_kit",
  ]);
  // A ref that folds into an inferred person rests on that guess, once.
  expect(
    guessedOf(o({ about: "person:sam", subjects: ["person:inf_sam"] }), people)
  ).toEqual(["person:inf_sam"]);
  // His word that it is them ends the doubt; a refusal of one handle does not.
  const said = peopleWith([
    {
      at: "2026-10-01T10:00:00.000Z",
      kind: "not-this-person",
      nameOrHandle: "Kit",
      person: "person:inf_kit",
      schemaVersion: 1,
    },
  ]);
  expect(guessedOf(o({ about: "person:inf_kit" }), said)).toEqual([
    "person:inf_kit",
  ]);
  const confirmed = peopleWith([
    {
      at: "2026-10-01T10:00:00.000Z",
      kind: "this-is",
      nameOrHandle: "Kit",
      person: "person:inf_kit",
      schemaVersion: 1,
    },
  ]);
  expect(guessedOf(o({ about: "person:inf_kit" }), confirmed)).toEqual([]);
  // Life sure enough (INFERRED_SURE_AT) is taken as true: nothing rests on a guess, nothing is asked.
  expect(guessedOf(o({ about: "person:inf_fedex" }), people)).toEqual([]);
  const isGuess = guessTestOf(
    [],
    latestInUseOf([
      { confidence: 0.85, id: "inf_at" },
      { confidence: 0.84, id: "inf_below" },
      { confidence: 0.9, id: "inf_later" },
      { confidence: 0.3, id: "inf_later" },
    ])
  );
  expect(isGuess("person:inf_at")).toBe(false);
  expect(isGuess("person:inf_below")).toBe(true);
  // A later record too unsure to be used changes nothing.
  expect(isGuess("person:inf_later")).toBe(false);
  // An organization is settled however unsure the call was (his OK of 20 Nov 2026).
  const org = guessTestOf(
    [],
    latestInUseOf([
      { confidence: 0.6, id: "inf_shop", isOrganization: true },
      { confidence: 0.6, id: "inf_kit", isOrganization: false },
    ])
  );
  expect(org("person:inf_shop")).toBe(false);
  expect(org("person:inf_kit")).toBe(true);
});

test("an episode is said as its title, time (a same-day end as a time only), place and the people it was with", () => {
  setSystemTime(new Date("2026-06-15T12:00:00Z"));
  const m: Episode = {
    copies: [],
    day: "2026-09-07",
    end: "2026-09-07 22:30",
    id: "ep_000000000001",
    importance: 2,
    madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
    people: [
      { ref: "person:zoe", role: "with" },
      { ref: "unknown:Bob", role: "with" },
      { ref: "person:dad", role: "told" },
    ],
    place: "Chez Paul",
    schemaVersion: 1,
    start: "2026-09-07 20:00",
    title: "Dinner",
    units: [],
    what: "Dinner.",
    within: null,
  };
  const names = new Map([["person:zoe", "Zoé"]]);
  const name = (ref: string) => names.get(ref) ?? ref.split(":")[1] ?? ref;
  expect(episodeText(m, name)).toBe(
    "Dinner, 7 Sep 20:00–22:30, at Chez Paul; with Zoé, Bob; told dad."
  );
  expect(
    episodeText(
      {
        ...m,
        end: "2026-09-08",
        people: [],
        place: null,
      },
      name
    )
  ).toBe("Dinner, 7 Sep 20:00–8 Sep.");
});

test("an episode is rated with the one person with a page it was with, as who.ts says today; else under events", () => {
  const m = (people: [string, "with" | "told" | "organizer"][]): Episode => ({
    copies: [],
    day: "2026-09-07",
    end: null,
    id: "ep_000000000002",
    importance: 2,
    madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
    people: people.map(([ref, role]) => ({ ref, role })),
    place: null,
    schemaVersion: 1,
    start: "2026-09-07",
    title: "Episode",
    units: [],
    what: "Episode.",
    within: null,
  });
  const paged = new Set(["person:zoe", "person:dad"]);
  const refOf = (r: string) => (r === "unknown:Zoé" ? "person:zoe" : r);
  expect(
    episodeGroup(
      m([
        ["unknown:Zoé", "with"],
        ["person:dad", "told"],
      ]),
      paged,
      refOf
    )
  ).toBe("person:zoe");
  expect(
    episodeGroup(
      m([
        ["person:zoe", "with"],
        ["person:dad", "with"],
      ]),
      paged,
      refOf
    )
  ).toBe("episodes");
  expect(episodeGroup(m([["person:bob", "with"]]), paged, refOf)).toBe(
    "episodes"
  );
});
