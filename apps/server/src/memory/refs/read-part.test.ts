import { expect, test } from "bun:test";

import { personFor } from "../people/read-people";
import { openById } from "../reads/open-by-id";
import { partLines, person, personRefOf } from "../reads/read-person-page";
import type { ReadPartRef } from "./read-part";
import {
  CORE_READ_PARTS,
  nextReads,
  PART_CHARS,
  parseReadPartRef,
  partErrorOf,
  READ_PARTS,
  readPartRefOf,
} from "./read-part";

const refs: ReadPartRef[] = [
  { part: "now", subject: "person:ana" },
  { part: "evidence", subject: "person:ana" },
  { part: "evidence", span: "2024-03", subject: "person:ana" },
  {
    before: "2024-03-15",
    part: "evidence",
    span: "2024",
    subject: "person:inf_bo-2",
  },
  { before: "2024-03-15", part: "evidence", subject: "project:house" },
];

test("a read part ref round-trips, and a malformed one says why", () => {
  for (const r of refs) {
    expect(parseReadPartRef(readPartRefOf(r))).toEqual({
      ref: { before: undefined, span: undefined, ...r },
    });
  }
  const fourth = refs[3];
  if (!fourth) {
    throw new Error("missing fourth ref");
  }
  expect(readPartRefOf(fourth)).toBe(
    "person:inf_bo-2/evidence/2024/before/2024-03-15"
  );
  for (const bad of [
    "person:Ana/evidence",
    "person:ana",
    "person:ana/year",
    "person:ana/year/2024-03",
    "person:ana/month/2024",
    "person:ana/month/2024-03/before/2024-03-15",
    "person:ana/now/2024",
    "person:ana/story/before/2024-03-15",
    "person:ana/evidence/March",
    "person:ana/evidence/2024-03/2024-04",
    "person:ana/evidence/before/tomorrow",
  ]) {
    expect(parseReadPartRef(bad)).toHaveProperty("error");
  }
});

test("fetch by id: a subject's id is a part read (a malformed one is an error, never nothing found), and a part takes no fromTurn nor limit", async () => {
  expect(
    await openById("person:ana/oops", undefined, undefined, person)
  ).toContain('no part "oops"');
  expect(await openById("person:ana/evidence", 3, undefined, person)).toContain(
    "no fromTurn"
  );
  expect(await openById("person:ana/evidence", undefined, 5, person)).toContain(
    "no limit"
  );
  expect(
    await openById("area:home/now", undefined, undefined, person)
  ).toContain("no read parts for area:home");
  expect(
    JSON.stringify(
      await openById("person:ana/evidence", undefined, undefined, person)
    )
  ).not.toContain("nothing found");
});

const OLDER = /^Older: the same call with `before` 2024-03-\d\d\.$/;
const BEFORE = /before\/(\S+):/;
const day = (n: number) => `2024-03-${String(n).padStart(2, "0")}`;
const items = (kind: "observation" | "episode", days: number[], pad = 0) =>
  days.map((d) => ({
    day: day(d),
    kind,
    line: `- ${kind} ${day(d)}${"x".repeat(pad)}`,
  }));
const base = {
  candidates: [],
  exchange: null,
  fixed: [],
  heard: [],
  held: () => [],
  heldYears: [],
  offers: [],
  ref: "person:ana",
};

test("evidence: sized by characters, a day never cut, and it ends with the ref of the older read", () => {
  // Two observations and an episode on each of 20 days, about 1,500 characters a day.
  const timeline = [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
  ].flatMap((d) => [
    ...items("observation", [d, d], 700),
    ...items("episode", [d], 100),
  ]);
  const out = partLines({ ...base, part: "evidence", timeline });
  const size = out.join("\n").length;
  expect(size).toBeLessThan(PART_CHARS + 1500);
  // The newest day is whole: both its observations and its episode.
  expect(out.filter((l) => l.includes(` ${day(20)}`)).length).toBe(3);
  const next = out.at(-1) ?? "";
  const before = BEFORE.exec(next)?.[1] ?? "";
  expect(before).not.toBe("");
  expect(next).toContain(`- person:ana/evidence/before/${before}:`);
  // The day the next read pages from is the last one taken, and its lines are all in this part.
  expect(out.filter((l) => l.includes(` ${before}`)).length).toBe(3);
  expect(
    out.some((l) => l.includes(` ${day(Number(before.slice(-2)) - 1)}`))
  ).toBe(false);
});

test("evidence of one span: only its days, and nothing older says so", () => {
  const timeline = [
    { day: "2023-12-30", kind: "episode" as const, line: "- ep old" },
    { day: "2024-03-02", kind: "episode" as const, line: "- ep march" },
    { day: "2024-04-02", kind: "episode" as const, line: "- ep april" },
  ];
  const out = partLines({
    ...base,
    part: "evidence",
    span: "2024-03",
    timeline,
  });
  expect(out).toContain("- ep march");
  expect(out.join("\n")).not.toContain("ep april");
  expect(out.join("\n")).not.toContain("ep old");
  expect(out[0]).toBe("Evidence in 2024-03:");
  expect(out.at(-1)).toBe("(nothing older)");
});

test("next reads end a part with each read's ref and what it holds", () => {
  expect(
    nextReads([
      {
        ref: { part: "evidence", span: "2024", subject: "person:ana" },
        what: "the year",
      },
    ])
  ).toEqual([
    "Next reads (`fetch <ref>`):",
    "- person:ana/evidence/2024: the year",
  ]);
});

test("a part read by id takes the person with that id, not whoever goes by it as a name", () => {
  const ana = {
    aliases: [] as string[],
    id: "ana",
    kind: "contact" as const,
    name: "Ana",
    namesAndHandles: [] as string[],
    relation: "",
  };
  const bo = {
    aliases: ["ana"],
    id: "bo",
    kind: "contact" as const,
    name: "Bo",
    namesAndHandles: ["ana"],
    relation: "",
  };
  const meaning: Parameters<typeof personFor>[1] = {
    all: [ana, bo],
    known: "bo",
    same: [bo],
  };
  expect(personFor("ana", meaning, true).known).toBe("ana");
  expect(personFor("ana", meaning).known).toBe("bo");
  expect(personFor("zed", meaning, true).known).toBe("bo");
});

test("evidence of a person with no ref (only heard) ends with the older call, never a ref", () => {
  const timeline = Array.from({ length: 30 }, (_, i) => ({
    day: day(i + 1),
    kind: "episode" as const,
    line: `- ep ${i + 1} ${"x".repeat(500)}`,
  }));
  const out = partLines({
    ...base,
    part: "evidence",
    ref: undefined,
    timeline,
  });
  expect(out.at(-1)).toMatch(OLDER);
  expect(out.join("\n")).not.toContain("Next reads");
});

test("a person's ref: only for someone known, whose id a ref can hold", () => {
  expect(personRefOf("ana", "ana")).toBe("person:ana");
  expect(personRefOf(undefined, "ana")).toBeUndefined();
  // A name in another script slugs to nothing: `person:` is never a ref.
  expect(personRefOf("x", "")).toBeUndefined();
  expect(personRefOf(undefined, "")).toBeUndefined();
  expect(personRefOf("Ana", "Ana")).toBeUndefined();
});

test("a part ref opens its person by id: the reader gets byId, the id, the part and the span", async () => {
  const seen: unknown[][] = [];
  const read: Parameters<typeof openById>[3] = (...args) => {
    seen.push(args);
    return Promise.resolve("read");
  };
  await openById("person:ana/evidence/2024-03", undefined, undefined, read);
  expect(seen).toEqual([
    [
      "ana",
      { before: undefined, byId: true, part: "evidence", span: "2024-03" },
    ],
  ]);
});

test("the conversation part is his alone and takes the ref of a turn, never a year, a month or `before`", () => {
  const ref = "person:me/conversation/job-1:3@2026-10-14T10:00:00.000Z";
  const parsed = parseReadPartRef(ref);
  expect(parsed).toEqual({
    ref: {
      before: undefined,
      part: "conversation",
      span: "job-1:3@2026-10-14T10:00:00.000Z",
      subject: "person:me",
    },
  });
  if (!("ref" in parsed)) {
    throw new Error(parsed.error);
  }
  expect(readPartRefOf(parsed.ref)).toBe(ref);
  for (const bad of [
    "person:me/conversation",
    "person:me/conversation/2026-10",
    `${ref}/before/2026-10-15`,
  ]) {
    expect(parseReadPartRef(bad)).toHaveProperty("error");
  }
});

test("a part whose add-on is off is no part, and the parts are listed in the grammar's order", () => {
  const offered = READ_PARTS.filter((p) => p !== "persona");
  const error = partErrorOf({ part: "persona" }, offered);
  expect(error).toStartWith('no part "persona"');
  expect(error).toContain(`parts: ${offered.join(", ")}`);
  expect(CORE_READ_PARTS.every((p) => READ_PARTS.includes(p))).toBe(true);
});
