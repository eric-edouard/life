import { expect, test } from "bun:test";

import { parseFrontmatter } from "../core/markdown-frontmatter";
import {
  goalPartsOf,
  goalStartsOf,
  goalsOf,
  ownerSection,
  parseOwnerText,
} from "./owner-text";
import { ownerNameOf, parseOwnerEntry } from "./people-file";

test("canonical truth parsers retain old text boundaries, unknown-key refusal and writer bytes", () => {
  const text =
    "# Me\n\nA made-up life.\n\n## Goals\n1. Grow. (`orchard`)\n   Keep this continuation.\n\n## What Life may keep\nOnly these words.\n\n## Notes\nUnchanged.\n";
  const me = parseOwnerText(text);
  expect(me).toEqual({
    about: "A made-up life.",
    goals: "1. Grow. (`orchard`)\n   Keep this continuation.",
    mayKeep: "Only these words.",
    text,
  });
  const lines = text.split("\n");
  const section = ownerSection(lines, "Goals");
  expect(section).toEqual({ at: 4, end: 7 });
  expect(goalStartsOf(lines, section ?? { at: 0, end: 0 })).toEqual([5]);
  expect(goalsOf(me.goals)).toEqual([
    { projects: ["orchard"], text: "Grow. Keep this continuation." },
  ]);
  expect(parseOwnerText("# Me\n\n## Goals").goals).toBeUndefined();
  expect(parseOwnerText("# Me\n\n## Goals\n").goals).toBe("");
  const project =
    "---\nschemaVersion: 1 # keep comment\nname: Orchard\n---\n\nNotes with  spaces.\n";
  expect(parseFrontmatter(project)).toEqual({
    body: "\nNotes with  spaces.\n",
    data: { name: "Orchard", schemaVersion: 1 },
    head: "schemaVersion: 1 # keep comment\nname: Orchard",
  });
  expect(parseFrontmatter("No header")).toBeUndefined();
  expect(() => parseFrontmatter("---\nname: [broken\n---\n")).toThrow();
  const people =
    "schemaVersion: 1\npeople:\n  - id: me\n    name: Morgan Example\n    called: Mo\n";
  expect(ownerNameOf(parseOwnerEntry(people))).toBe("Mo");
  expect(() => parseOwnerEntry(`${people}    retired: true\n`)).toThrow();
  expect(() => parseOwnerEntry("schemaVersion: 1\npeople: []\n")).toThrow(
    'has no "me"'
  );
});

test("me.md with CRLF line ends, bare number lines, and goal notes apart from the goal line (#5157)", () => {
  const crlf =
    "# Me\r\n\r\nA made-up life.\r\n\r\n## Goals\r\n1.\r\n2. Grow. (`orchard`)\r\n   Keep this note.\r\n3. Rest.\r\n\r\n## What Life may keep\r\nAll.\r\n";
  const me = parseOwnerText(crlf);
  expect(me.about).toBe("A made-up life.");
  expect(me.mayKeep).toBe("All.");
  const lines = crlf.split(/\r?\n/);
  const section = ownerSection(lines, "Goals");
  expect(section).toEqual({ at: 4, end: 9 });
  // Bare `1.` is ignored by both `goalStartsOf` and `goalsOf` / `goalPartsOf`.
  expect(goalStartsOf(lines, section ?? { at: 0, end: 0 })).toEqual([6, 8]);
  expect(goalsOf(me.goals)).toEqual([
    { projects: ["orchard"], text: "Grow. Keep this note." },
    { projects: [], text: "Rest." },
  ]);
  expect(goalPartsOf(me.goals)).toEqual([
    { notes: "Keep this note.", projects: ["orchard"], text: "Grow." },
    { projects: [], text: "Rest." },
  ]);
});
