import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import type { EFFECTS } from "./instructions";
import {
  decidingOf,
  effectOf,
  INSTRUCTIONS,
  instructionsFor,
  matterPolicyHash,
  modeOf,
  readInForce,
} from "./instructions";
import { recordInstruction } from "./record-instruction";

// His instructions: one writer, one reader. Made-up people and projects.

afterEach(() => rmSync(INSTRUCTIONS, { force: true }));

const said = "made-up words of his";

test("the reader holds an instruction to its scope, its `until` and what replaces it", () => {
  const all = recordInstruction({ said, scope: "all", text: "Keep it short" });
  const kit = recordInstruction({
    effect: "no-drafts",
    said,
    scope: "person:kit",
    text: "Never draft to Kit",
  });
  recordInstruction({
    said,
    scope: "project:boat",
    text: "Old",
    until: "2020-01-01T00:00:00.000Z",
  });
  const old = recordInstruction({ said, scope: "matter:m1", text: "Old" });
  const fix = recordInstruction({
    replaces: old.id,
    said,
    scope: "matter:m1",
    text: "New",
  });
  const ids = (s: Parameters<typeof instructionsFor>[0]) =>
    instructionsFor(s).map((i) => i.id);
  expect(ids({})).toEqual([all.id]);
  expect(ids({ people: ["person:kit"] })).toEqual([all.id, kit.id]);
  expect(ids({ people: ["kit"] })).toEqual([all.id, kit.id]);
  expect(ids({ projects: ["boat"] })).toEqual([all.id]);
  expect(ids({ matter: "m1" })).toEqual([all.id, fix.id]);
  expect(() =>
    recordInstruction({ said, scope: "anyone", text: "x" })
  ).toThrow();
});

test("a later narrower line decides; within a scope the latest line; across the lines left a refusal beats a grant", () => {
  let n = 0;
  const atOf = (k: number) =>
    `2026-12-${String(k).padStart(2, "0")}T09:00:00.000Z`;
  const i = (effect: (typeof EFFECTS)[number], scope: string) => {
    n += 1;
    return { at: atOf(n), effect, scope };
  };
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
  ).toEqual([atOf(n - 1)]);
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

test("what is in force on every request: the voice, then every style and sensitive instruction, whatever its scope", () => {
  recordInstruction({
    effect: "style",
    said,
    scope: "all",
    text: "Never an emoji",
  });
  recordInstruction({
    effect: "sensitive",
    said,
    scope: "person:kit",
    text: "The lawsuit",
  });
  recordInstruction({
    effect: "out",
    said,
    scope: "project:boat",
    text: "Leave it",
  });
  const block = readInForce();
  expect(block).toStartWith("Life's voice");
  expect(block).toContain("Never an emoji");
  expect(block).toContain("(person:kit): The lawsuit");
  expect(block).not.toContain("Leave it");
  expect(block).not.toContain("{{owner}}");
});

test("the mode: none is handle; a later narrower line decides, its latest line; across the lines left the most restrained", () => {
  const line = (effect: string, scope: string, at: string) =>
    ({ at, effect, scope }) as Parameters<typeof modeOf>[0][number];
  expect(modeOf([])).toBe("handle");
  expect(
    modeOf([
      line("out", "all", "2026-01-01T00:00:00.000Z"),
      line("prepare", "matter:m1", "2026-01-02T00:00:00.000Z"),
    ])
  ).toBe("prepare");
  expect(
    modeOf([
      line("tell", "matter:m1", "2026-01-01T00:00:00.000Z"),
      line("handle", "matter:m1", "2026-01-02T00:00:00.000Z"),
    ])
  ).toBe("handle");
  expect(
    modeOf([
      line("handle", "person:kit", "2026-01-02T00:00:00.000Z"),
      line("out", "channel:imessage", "2026-01-01T00:00:00.000Z"),
    ])
  ).toBe("out");
});

test("a newer scoped grant leaves older restrictions elsewhere intact", () => {
  recordInstruction({
    effect: "no-drafts",
    said,
    scope: "person:kit",
    text: "Never draft to Kit",
  });
  recordInstruction({
    effect: "out",
    said,
    scope: "project:boat",
    text: "Leave the boat",
  });
  recordInstruction({
    effect: "handle",
    said,
    scope: "matter:m1",
    text: "Handle it",
  });
  const m1 = instructionsFor({
    matter: "m1",
    people: ["kit"],
    projects: ["house"],
  });
  expect(modeOf(m1)).toBe("handle");
  expect(effectOf(m1, "drafts", "no-drafts")).toBe(false);
  expect(modeOf(instructionsFor({ matter: "m2", projects: ["boat"] }))).toBe(
    "out"
  );
});

test("the one precedence is by time: a later line changes only what it addresses", () => {
  const line = (effect: string, scope: string, day: number) =>
    ({
      at: `2026-01-0${day}T00:00:00.000Z`,
      effect,
      scope,
    }) as Parameters<typeof effectOf>[0][number];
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
  expect(modeOf([line("handle", "matter:m1", 1), line("out", "all", 2)])).toBe(
    "out"
  );
});

test("matterPolicyHash is scoped per subject so unrelated rules do not invalidate other matters", () => {
  const rules = [
    {
      effect: "suppress" as const,
      id: "ins_000000000001",
      scope: "all",
      text: "Skip solo coding tasks",
    },
    {
      effect: "catch" as const,
      id: "ins_000000000002",
      scope: "person:p-one",
      text: "Always catch messages from Person One",
    },
  ];
  const one1 = matterPolicyHash({ people: ["person:p-one"] }, rules);
  const two1 = matterPolicyHash({ people: ["person:p-two"] }, rules);
  expect(one1).not.toBe(two1);

  // Adding a rule scoped to person:p-one changes their hash but leaves person:p-two untouched.
  const withMoreOne = [
    ...rules,
    {
      effect: "suppress" as const,
      id: "ins_000000000003",
      scope: "person:p-one",
      text: "Ignore forwarded newsletters from Person One",
    },
  ];
  expect(matterPolicyHash({ people: ["person:p-one"] }, withMoreOne)).not.toBe(
    one1
  );
  expect(matterPolicyHash({ people: ["person:p-two"] }, withMoreOne)).toBe(
    two1
  );
});
