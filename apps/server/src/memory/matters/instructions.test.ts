import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { SETTINGS, settings, writeSettings } from "../../core/settings";
import { seedMatterEvents } from "../../test-data/test-matters";
import { readAskPage } from "../owner-requests/owner-request-pages";
import { MATTER_LOG } from "../store/memory-paths";
import { appendOwnerInstruction } from "./apply-instruction";
import type { Effect } from "./instructions";
import {
  decidingOf,
  effectOf,
  INSTRUCTIONS,
  instructionsFor,
  instructionsNow,
  policyHashOf,
  lifeVoice,
  readInForce,
  readInstructions,
  standingInstructionsFor,
} from "./instructions";
import { appendMatterEvent } from "./matter-writer";

// His instructions: one writer, one reader. Made-up people and projects.

afterEach(() => rmSync(INSTRUCTIONS, { force: true }));

const said = "made-up words of his";

test("a line keeps its scope in his words; a code effect is held to the one subject it is about, its `until` and what replaces it", () => {
  const all = appendOwnerInstruction({
    said,
    scope: "people whose number ends in 3",
    text: "Draft replies for them",
  });
  const kit = appendOwnerInstruction({
    effect: "no-drafts",
    said,
    scope: "person:kit",
    text: "Never draft to Kit",
  });
  appendOwnerInstruction({
    about: "project:boat",
    effect: "quiet",
    said,
    scope: "the boat",
    text: "Old",
    until: "2020-01-01T00:00:00.000Z",
  });
  const old = appendOwnerInstruction({
    about: "matter:m1",
    effect: "interrupt",
    said,
    scope: "the visa",
    text: "Old",
  });
  const fix = appendOwnerInstruction({
    about: "matter:m1",
    effect: "interrupt",
    replaces: old.id,
    said,
    scope: "the visa",
    text: "New",
  });
  expect(all).toMatchObject({
    schemaVersion: 2,
    scope: "people whose number ends in 3",
  });
  expect(all.effect).toBeUndefined();
  expect(kit.effect).toEqual({ about: "person:kit", kind: "no-drafts" });
  const ids = (s: Parameters<typeof instructionsFor>[0]) =>
    instructionsFor(s).map((i) => i.id);
  expect(ids({})).toEqual([]);
  expect(ids({ people: ["person:kit"] })).toEqual([kit.id]);
  expect(ids({ people: ["kit"] })).toEqual([kit.id]);
  expect(ids({ projects: ["boat"] })).toEqual([]);
  expect(ids({ matter: "m1" })).toEqual([fix.id]);
  // A code effect needs the one subject it is about; words alone need none.
  expect(() =>
    appendOwnerInstruction({
      effect: "quiet",
      said,
      scope: "the boat",
      text: "x",
    })
  ).toThrow();
  expect(() =>
    appendOwnerInstruction({
      about: "all",
      said,
      scope: "everything",
      text: "x",
    })
  ).toThrow();
  const written = 5; // The lines written above.
  expect(readInstructions()).toHaveLength(written);
});

/** Code-effect lines a day apart, in the order made, and the instant of the `k`th. */
const linesInOrder = () => {
  let n = 0;
  const atOf = (k: number) =>
    `2026-12-${String(k).padStart(2, "0")}T09:00:00.000Z`;
  const i = (kind: Effect, about: string) => {
    n += 1;
    return { at: atOf(n), effect: { about, kind } };
  };
  return { atOf, count: () => n, i };
};

test("a later narrower line decides; within a scope the latest line; across the lines left a refusal beats a grant", () => {
  const { i } = linesInOrder();
  expect(effectOf([], "drafts", "no-drafts")).toBeUndefined();
  expect(effectOf([i("drafts", "person:kit")], "drafts", "no-drafts")).toBe(
    true
  );
  const refused = i("no-drafts", "person:kit");
  const granted = i("drafts", "person:kit");
  // He refused, then granted again with no `replaces`: the later line stands (the report's "stuck refusal").
  expect(effectOf([refused, granted], "drafts", "no-drafts")).toBe(true);
  expect(effectOf([granted, refused], "drafts", "no-drafts")).toBe(true);
  expect(
    effectOf(
      [i("drafts", "person:kit"), i("no-drafts", "person:kit")],
      "drafts",
      "no-drafts"
    )
  ).toBe(false);
  // Two scopes as narrow: a refusal on one beats a grant on the other.
  expect(
    effectOf(
      [i("no-drafts", "channel:whatsapp"), i("drafts", "person:kit")],
      "drafts",
      "no-drafts"
    )
  ).toBe(false);
});

test("a narrower line beats a broader one, a later one an earlier one in its scope", () => {
  const { atOf, count, i } = linesInOrder();
  // "Quiet this week" on everything, then "always interrupt me about the visa" on its matter: the matter decides.
  const quiet = i("quiet", "all");
  expect(
    effectOf([i("interrupt", "matter:visa"), quiet], "interrupt", "quiet")
  ).toBe(true);
  expect(
    decidingOf(
      [i("batch", "all"), i("batch", "all"), i("later", "all")],
      ["batch"]
    ).map((x) => x.at)
  ).toEqual([atOf(count() - 1)]);
  expect(
    effectOf(
      [i("no-drafts", "all"), i("drafts", "person:kit")],
      "drafts",
      "no-drafts"
    )
  ).toBe(true);
  expect(
    effectOf(
      [i("drafts", "project:boat"), i("no-drafts", "matter:m1")],
      "drafts",
      "no-drafts"
    )
  ).toBe(false);
});

test("case standing-instructions-shown-as-words: every deciding model reads every line in force, newest first, scope in his words, with the precedence", () => {
  const older = appendOwnerInstruction({
    said: "keep it short with everyone",
    scope: "everything",
    text: "Keep it short",
  });
  const lawsuit = appendOwnerInstruction({
    effect: "sensitive",
    said,
    scope: "person:kit",
    text: "The lawsuit",
  });
  const newest = appendOwnerInstruction({
    said: "draft for anyone whose number ends in 3",
    scope: "people whose number ends in 3",
    text: "Draft replies for them",
  });
  appendOwnerInstruction({
    replaces: older.id,
    said: "stop that",
    scope: "everything",
    text: "Keep it short",
    until: "now",
  });
  const { block, lines } = standingInstructionsFor({ step: "observer" });
  expect(lines.map((i) => i.id)).toEqual([newest.id, lawsuit.id]);
  expect(block).toContain(
    "Scope: people whose number ends in 3. Draft replies for them"
  );
  expect(block).toContain("newer one beats an older one");
  expect(block).toContain("narrower scope beats a broader one");
  expect(block).toContain("refusal beats a grant");
  expect(block).toContain("Code also enforces: Handle with care (person:kit)");
  expect(block).not.toContain("Keep it short");
  expect(block).not.toContain("{{owner}}");
  const inForce = readInForce("agent");
  expect(inForce).toStartWith("Life's voice");
  expect(inForce).toContain("Draft replies for them");
  // A sensitive line keeps its words where an agent could speak of it; no other line gains them.
  expect(inForce.match(/Never bring this up yourself/gu)).toHaveLength(1);
  expect(inForce).toContain(
    "Scope: person:kit. Never bring this up yourself: The lawsuit"
  );
  expect(block).not.toContain("Never bring this up yourself");
  expect(readInForce("main")).toContain("in every answer and act");
});

test("no instruction in force: an empty block, the voice alone", () => {
  expect(standingInstructionsFor({ step: "agent" })).toEqual({
    block: "",
    lines: [],
  });
  expect(readInForce()).toStartWith("Life's voice");
});

test("an agent is told what a card's push does at his level now, on its instructions and on the ask/push page; the main session's words leave it out", () => {
  const before = settings();
  try {
    expect(readInForce("agent")).toContain(
      "interruption level: `now` pushes, `good_moment` pushes at the next good moment, `none` never pushes"
    );
    // What the page's own words leave out: the deadline's margin, a follow-up.
    for (const said of [
      "in a bad moment or before a batch too; only quiet still holds it",
      "just did pushes at once unless it asks `none`",
    ]) {
      expect(readInForce("agent")).toContain(said);
      expect(readAskPage("ask/push")).toContain(said);
    }
    writeSettings(SETTINGS, {
      ...before,
      preferences: { minInterruptImpact: "high" },
    });
    const urgentOnly = "`good_moment` pushes only once the deadline is near";
    expect(readInForce("agent")).toContain(urgentOnly);
    expect(readAskPage("ask/push")).toContain(urgentOnly);
    writeSettings(SETTINGS, {
      ...before,
      preferences: { minInterruptImpact: "asked" },
    });
    for (const said of [
      "Only what I ask: no `push` value pushes, not even near the deadline",
      "names it in `answersAsk`",
      "Near the deadline a push held for a good moment goes out",
    ]) {
      expect(readInForce("agent")).toContain(said);
    }
    expect(readInForce("main")).not.toContain("interruption level");
    // interruption-line-no-push-nudge: `answersAsk` only where naming his ask changes what pushes.
    for (const [minInterruptImpact, isSaid] of [
      ["asked", true],
      ["high", true],
      ["medium", false],
    ] as const) {
      writeSettings(SETTINGS, {
        ...before,
        preferences: { minInterruptImpact },
      });
      for (const text of [
        readInForce("agent"),
        readAskPage("ask/push") ?? "",
      ]) {
        expect(text).toContain("interruption level");
        expect(text.includes("answersAsk")).toBe(isSaid);
        // The screen's name for `medium` reads to an agent as its own choice.
        expect(text).not.toContain("Life decides");
      }
    }
  } finally {
    writeSettings(SETTINGS, before);
  }
});

test("a newer scoped grant leaves older restrictions elsewhere intact", () => {
  appendOwnerInstruction({
    effect: "no-drafts",
    said,
    scope: "person:kit",
    text: "Never draft to Kit",
  });
  appendOwnerInstruction({
    about: "project:boat",
    effect: "drafts",
    said,
    scope: "the boat",
    text: "Draft for the boat",
  });
  const m1 = instructionsFor({
    matter: "m1",
    people: ["kit"],
    projects: ["boat"],
  });
  expect(effectOf(m1, "drafts", "no-drafts")).toBe(false);
  expect(
    effectOf(
      instructionsFor({ matter: "m2", projects: ["boat"] }),
      "drafts",
      "no-drafts"
    )
  ).toBe(true);
});

test("the one precedence is by time: a later line changes only what it addresses", () => {
  const line = (kind: Effect, about: string, day: number) => ({
    at: `2026-01-0${day}T00:00:00.000Z`,
    effect: { about, kind },
  });
  // "Always interrupt me about the visa", then "quiet on everything": the later, broader refusal holds.
  expect(
    effectOf(
      [line("interrupt", "matter:visa", 1), line("quiet", "all", 2)],
      "interrupt",
      "quiet"
    )
  ).toBe(false);
  // "Quiet on everything", then the visa's interrupt: the later, narrower line replaces it there.
  expect(
    effectOf(
      [line("quiet", "all", 1), line("interrupt", "matter:visa", 2)],
      "interrupt",
      "quiet"
    )
  ).toBe(true);
  // A later, broader grant never lifts an earlier, narrower refusal.
  expect(
    effectOf(
      [line("no-drafts", "person:kit", 1), line("drafts", "project:boat", 2)],
      "drafts",
      "no-drafts"
    )
  ).toBe(false);
});

test("the policy hash changes with his words in force, never with a code effect", () => {
  const words = { id: "ins_000000000001" };
  const coded = {
    effect: { about: "all", kind: "quiet" as const },
    id: "ins_000000000002",
  };
  const base = policyHashOf([words]);
  expect(policyHashOf([words, coded])).toBe(base);
  expect(policyHashOf([words, { id: "ins_000000000003" }])).not.toBe(base);
  expect(
    policyHashOf([{ ...words, until: "2026-12-31T00:00:00.000Z" }])
  ).not.toBe(base);
});

test("case words-scope-follows-merged-matter: an instruction scoped in words to a matter follows it into the one it was merged into; another matter's stays", () => {
  const ids = ["matter_00000000000a", "matter_00000000000b"] as const;
  const other = "matter_00000000000c";
  const seeds = [...ids, other].map((id, n) => ({
    at: "2026-12-01T09:00:00Z",
    id,
    matterKey: `made-up-${n}`,
    primary: { at: "2026-12-01T08:00:00Z", ref: `msg:mail|made-up-${n}` },
  }));
  const scopeOf = (id: string) =>
    instructionsNow().find((i) => i.id === id)?.scope;
  try {
    seedMatterEvents(seeds, MATTER_LOG);
    const merged = appendOwnerInstruction({
      said,
      scope: `matter:${ids[1]}`,
      text: "Only drafts",
    });
    const kept = appendOwnerInstruction({
      said,
      scope: `matter:${other}`,
      text: "Only drafts",
    });
    appendMatterEvent({
      at: "2026-12-04T09:00:00.000Z",
      by: "code",
      into: ids[0],
      kind: "merged_into",
      matterId: ids[1],
    });
    expect(scopeOf(merged.id)).toBe(`matter:${ids[0]}`);
    expect(scopeOf(kept.id)).toBe(`matter:${other}`);
  } finally {
    rmSync(MATTER_LOG, { force: true });
  }
});

test("Approvals: the default only where a turn can act, his own wording in its place, the default again once reset", () => {
  const scope = "Life approvals";
  const acting = (step: "agent" | "main") => readInForce(step, undefined, true);
  const isDefault = "is the yes for every step it needs";
  for (const step of ["agent", "main"] as const) {
    expect(acting(step).split(isDefault)).toHaveLength(2);
    expect(readInForce(step)).not.toContain(isDefault);
  }
  expect(lifeVoice([])).not.toContain(isDefault);
  const text = "Ask me before every change.";
  const own = appendOwnerInstruction({ said, scope, text });
  expect(acting("agent").split(text)).toHaveLength(2);
  expect(acting("agent")).not.toContain(isDefault);
  appendOwnerInstruction({
    replaces: own.id,
    said,
    scope,
    text,
    until: "now",
  });
  expect(acting("agent")).toContain(isDefault);
  expect(acting("agent")).not.toContain(text);
});

test("adopt an existing voice intact, amend each part independently, reset and restore", () => {
  const scope = "Life personality";
  const text = "Keep the literal {{owner}} marker in examples.";
  const old = appendOwnerInstruction({ said, scope: "My tone", text });
  const adopt = { said, scope, text, replaces: old.id };
  expect(() => appendOwnerInstruction({ ...adopt, text: "Changed" })).toThrow();
  const first = appendOwnerInstruction(adopt);
  expect(() =>
    appendOwnerInstruction({
      scope: old.scope,
      text,
      said,
      restore: old.id,
      replaces: first.id,
    })
  ).toThrow("Preferences");
  expect(() => appendOwnerInstruction(adopt)).toThrow();
  const format = appendOwnerInstruction({
    said,
    scope: "Life reply format",
    text: "Use short paragraphs.",
  });
  for (const step of ["agent", "main"] as const) {
    expect(readInForce(step).split(text)).toHaveLength(2);
    expect(readInForce(step).split(format.text)).toHaveLength(2);
  }
  expect(() =>
    appendOwnerInstruction({ ...adopt, replaces: format.id })
  ).toThrow();
  const ended = appendOwnerInstruction({
    ...adopt,
    replaces: first.id,
    until: "now",
  });
  expect(readInForce()).not.toContain(text);
  expect(readInForce()).toContain(format.text);
  const restored = appendOwnerInstruction({
    ...adopt,
    replaces: ended.id,
    restore: first.id,
  });
  expect(instructionsNow()).toEqual([format, restored]);
  expect(readInstructions()[0]).toEqual(old);
});
