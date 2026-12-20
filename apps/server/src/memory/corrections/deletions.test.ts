import { expect, test } from "bun:test";

import { Correction } from "../../records/correction";
import type { DeletionLayers, Deletions } from "./deletions";
import {
  blankCuts,
  cutOf,
  deletedAtOf,
  deletedWordsOf,
  deletionsOf,
  dependentsOf,
  isDeleted,
  isHiddenUntilRedone,
  NO_DELETIONS,
  shownKeyOf,
  sourceRefOf,
} from "./deletions";

// A deletion: its record, and the one rule every read applies to the words it removed. Made-up refs throughout.

const deleted = (over: Partial<Correction> = {}) =>
  ({
    at: "2026-11-24T09:00:00.000Z",
    cuts: [],
    kind: "deleted",
    oldHashes: [],
    refs: [],
    said: "that goes",
    schemaVersion: 1,
    shown: [],
    withSources: false,
    ...over,
  }) as Correction;

test("every deletion reads as one: the refs gone whole, the cuts of each ref, the old hashes and what was shown them", () => {
  const d = deletionsOf([
    {
      at: "2026-11-01T00:00:00.000Z",
      kind: "wrong",
      observations: ["obs_1"],
    } as Correction,
    deleted({ refs: ["unit_0123456789ab"] }),
    deleted({
      at: "2026-11-20T00:00:00.000Z",
      cuts: [{ digest: "0".repeat(16), from: 2, ref: "m1", to: 5 }],
      oldHashes: ["h1"],
      shown: [shownKeyOf.situation("person:kit")],
    }),
  ]);
  expect([...d.refs]).toEqual(["unit_0123456789ab"]);
  expect([...(d.cuts.get("m1") ?? [])].map((c) => [c.from, c.to])).toEqual([
    [2, 5],
  ]);
  expect([...d.oldHashes]).toEqual(["h1"]);
  expect(d.hidden.get("situation:person:kit")).toBe("2026-11-20T00:00:00.000Z");
});

test("a cut blanks its own words and no others, keeping every place after it", () => {
  const text = "Meet me at the pier, room 4B.";
  const cut = cutOf("m1", text, 11, 14);
  expect(text.slice(cut.from, cut.to)).toBe("the");
  expect(blankCuts(text, [cut])).toBe("Meet me at     pier, room 4B.");
  // Places hold: the rest of the line sits where it did.
  expect(blankCuts(text, [cut]).length).toBe(text.length);
  expect(blankCuts(text, [cut]).slice(cut.to)).toBe(text.slice(cut.to));
  // A digest that is not the words at those places (the text changed since) blanks nothing.
  expect(
    blankCuts(text, [{ ...cut, digest: cutOf("m1", "x", 0, 1).digest }])
  ).toBe(text);
  // Newlines hold: only words are blanked, so every line keeps its places.
  const lines = "a\nb c";
  expect(blankCuts(lines, [cutOf("m", lines, 2, 4)])).toBe("a\n  c");
});

test("overlapping cuts see the same input in either order, later requests see the masked line", () => {
  const text = "Meet at the old dock tonight";
  const a = cutOf("m1", text, 8, 15);
  const b = cutOf("m1", text, 12, 20);
  for (const cuts of [
    [a, b],
    [b, a],
    [a, a, b],
  ]) {
    const first = blankCuts(text, cuts);
    expect(first).toBe("Meet at".padEnd(21) + "tonight");
    const later = cutOf("m1", first, 15, text.length);
    const d = deletionsOf([deleted({ cuts }), deleted({ cuts: [later] })]);
    expect(blankCuts(text, d.cuts.get("m1"))).toBe(
      "Meet at".padEnd(text.length)
    );
  }
});

test("a deleted line has no words at all; a cut line keeps everything else; nothing deleted leaves the words as they are", () => {
  const text = "the pier at noon";
  const d: Deletions = {
    ...NO_DELETIONS,
    cuts: new Map([["m1", [cutOf("m1", text, 0, 3)]]]),
    refs: new Set(["m2"]),
  };
  expect(deletedWordsOf("m1", text, d)).toBe("    pier at noon");
  expect(deletedWordsOf("m2", text, d)).toBe("");
  expect(deletedWordsOf("m3", text, d)).toBe(text);
});

test("a record read from deleted words is gone: by its id, the line it cites, its unit or the hash it was read under", () => {
  const d: Deletions = {
    ...NO_DELETIONS,
    oldHashes: new Set(["old"]),
    refs: new Set(["obs_1", "m2", "unit_1"]),
  };
  const read = (over = {}) => ({ id: "obs_9", ref: "m9", ...over });
  expect(isDeleted(read({ id: "obs_1" }), d)).toBe(true);
  expect(isDeleted(read({ ref: "m2" }), d)).toBe(true);
  expect(isDeleted(read({ unit: "unit_1" }), d)).toBe(true);
  expect(isDeleted(read({ unitHash: "old" }), d)).toBe(true);
  expect(isDeleted(read({ unit: "unit_2", unitHash: "new" }), d)).toBe(false);
});

test("a derived read shown deleted words shows again only once it is redone after that deletion", () => {
  const key = shownKeyOf.situation("person:kit");
  const d = deletionsOf([
    deleted({ at: "2026-11-20T00:00:00.000Z", shown: [key] }),
    deleted({ at: "2026-11-20T06:00:00.000+07:00", shown: [key] }),
  ]);
  expect(isHiddenUntilRedone(key, "2026-11-20T06:30:00.000+07:00", d)).toBe(
    true
  );
  expect(isHiddenUntilRedone(key, "2026-11-20T00:01:00.000Z", d)).toBe(false);
  expect(
    isHiddenUntilRedone("situation:person:kit", "2026-11-01T00:00:00.000Z", d)
  ).toBe(true);
  expect(
    isHiddenUntilRedone("situation:person:kit", "2026-11-21T00:00:00.000Z", d)
  ).toBe(false);
  expect(
    isHiddenUntilRedone("persona:person:mai", "2026-11-01T00:00:00.000Z", d)
  ).toBe(false);
});

const layers = (over: Partial<DeletionLayers> = {}): DeletionLayers => ({
  cards: [],
  matters: [],
  observations: [],
  shown: [],
  todoItems: ["entry_0123456789ab"],
  units: [],
  ...over,
});

test("what a deletion reaches: a message its unit, the unit its facts, the facts their matter and the cards on them", () => {
  const dependents = dependentsOf(["m1"], {
    cards: [
      { id: "dec_aaaaaaaaaaaa", subject: "obs_1" },
      { id: "dec_bbbbbbbbbbbb" },
      { id: "dec_cccccccccccc", refs: ["m1"] },
      { id: "dec_dddddddddddd", refs: ["m2"] },
    ],
    matters: [
      { id: "matter_1", steps: ["obs_1", "unit_1"] },
      { id: "matter_2", steps: ["obs_9"] },
    ],
    observations: [
      { id: "obs_1", source: "m1", unit: "unit_1" },
      { id: "obs_2", source: "m2", unit: "unit_2" },
    ],
    shown: [
      { id: shownKeyOf.situation("person:kit"), units: ["unit_1"] },
      { id: shownKeyOf.situation("person:mai"), units: ["unit_2"] },
    ],
    todoItems: ["entry_0123456789ab"],
    units: [
      { id: "unit_1", refs: ["m1"] },
      { id: "unit_2", refs: ["m2"] },
    ],
  });
  expect(dependents).toEqual({
    // A card is withdrawn when a step or a link of it is reached, never because it names nothing.
    cards: ["dec_aaaaaaaaaaaa", "dec_cccccccccccc"],
    facts: ["obs_1"],
    matters: ["matter_1"],
    shown: ["situation:person:kit"],
    todoItems: [],
    units: ["unit_1"],
  });
});

test("a matter's or a project's situation is reached by a fact it cites, its unit, or the matter named; never by another's", () => {
  const shown = [
    {
      id: shownKeyOf.matterSituation("matter_1"),
      units: ["matter_1", "obs_1"],
    },
    { id: shownKeyOf.projectSituation("harbor"), units: ["obs_2"] },
    {
      id: shownKeyOf.matterSituation("matter_9"),
      units: ["matter_9", "obs_9"],
    },
  ];
  const observations = [
    { id: "obs_1", source: "m1", unit: "unit_1" },
    { id: "obs_2", source: "m2", unit: "unit_2" },
  ];
  const units = [{ id: "unit_2", refs: ["m2"] }];
  expect(
    dependentsOf(["m2"], layers({ observations, shown, units })).shown
  ).toEqual(["project-situation:harbor"]);
  expect(
    dependentsOf(["obs_1", "matter_9"], layers({ observations, shown })).shown
  ).toEqual(["matter-situation:matter_1", "matter-situation:matter_9"]);
});

test("a to-do item's key among the refs is his list's to remove", () => {
  expect(dependentsOf(["entry_0123456789ab"], layers()).todoItems).toEqual([
    "entry_0123456789ab",
  ]);
});

test("a matter deleted takes its own to-do items with it, never another matter's", () => {
  const withMatters = layers({
    matters: [
      { id: "matter_1", steps: ["entry_0123456789ab", "obs_1"] },
      { id: "matter_2", steps: ["entry_0123456789ac"] },
    ],
    todoItems: ["entry_0123456789ab", "entry_0123456789ac"],
  });
  expect(dependentsOf(["matter_1"], withMatters).todoItems).toEqual([
    "entry_0123456789ab",
  ]);
  // A step he names closes its matter, but the matter itself stays: its to-do items stay in his list too.
  expect(dependentsOf(["obs_1"], withMatters).todoItems).toEqual([]);
});

test("a deletion names refs, cuts or both: one that names neither is refused when it is recorded", () => {
  expect(Correction.safeParse(deleted()).success).toBe(false);
  expect(
    Correction.safeParse(deleted({ refs: ["unit_0123456789ab"] })).success
  ).toBe(true);
  expect(
    Correction.safeParse(
      deleted({
        cuts: [{ digest: "0".repeat(16), from: 0, ref: "m1", to: 3 }],
      })
    ).success
  ).toBe(true);
  // A cut removes at least one character.
  expect(
    Correction.safeParse(
      deleted({
        cuts: [{ digest: "0".repeat(16), from: 3, ref: "m1", to: 3 }],
      })
    ).success
  ).toBe(false);
});

test("source-qualified deletions isolate identical raw message ids across sources (#1829) and track deletion timestamps", () => {
  const cut = cutOf("msg:whatsapp|99", "secret pier code", 0, 6);
  const d = deletionsOf([
    deleted({
      at: "2026-11-24T09:00:00.000Z",
      refs: ["msg:whatsapp|42"],
    }),
    deleted({
      at: "2026-11-24T10:00:00.000Z",
      cuts: [cut],
    }),
  ]);
  expect(deletedAtOf("msg:whatsapp|42", d)).toBe("2026-11-24T09:00:00.000Z");
  expect(deletedAtOf("msg:whatsapp|99", d)).toBe("2026-11-24T10:00:00.000Z");

  // WhatsApp raw id 42 is hidden; iMessage raw id 42 is untouched.
  expect(isDeleted({ channel: "whatsapp", id: "obs_wa", ref: "42" }, d)).toBe(
    true
  );
  expect(isDeleted({ channel: "imessage", id: "obs_im", ref: "42" }, d)).toBe(
    false
  );

  // Cutting words in msg:whatsapp|99 hides facts citing whatsapp|99 without affecting imessage|99.
  expect(
    isDeleted({ channel: "whatsapp", id: "obs_wa_cut", ref: "99" }, d)
  ).toBe(true);
  expect(
    isDeleted({ channel: "imessage", id: "obs_im_cut", ref: "99" }, d)
  ).toBe(false);

  // dependentsOf over source-qualified layers reaches only the matching source's unit, fact, and card.
  const dep = dependentsOf(["msg:whatsapp|42"], {
    cards: [
      { id: "dec_wa", subject: "obs_wa" },
      { id: "dec_im", subject: "obs_im" },
    ],
    matters: [],
    observations: [
      {
        id: "obs_wa",
        source: sourceRefOf("whatsapp", "42"),
        unit: "unit_wa",
      },
      {
        id: "obs_im",
        source: sourceRefOf("imessage", "42"),
        unit: "unit_im",
      },
    ],
    shown: [],
    todoItems: [],
    units: [
      { id: "unit_wa", refs: [sourceRefOf("whatsapp", "42")] },
      { id: "unit_im", refs: [sourceRefOf("imessage", "42")] },
    ],
  });
  expect(dep.units).toEqual(["unit_wa"]);
  expect(dep.facts).toEqual(["obs_wa"]);
  expect(dep.cards).toEqual(["dec_wa"]);
});

test("a numeric WhatsApp chat id is a source message ref, never a voice turn", () => {
  expect(sourceRefOf("whatsapp", "whatsapp:120@g.us/PARENT")).toBe(
    "msg:whatsapp|whatsapp:120@g.us/PARENT"
  );
});
