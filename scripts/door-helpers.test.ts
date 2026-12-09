import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  labelledListOf,
  unfencedLines,
  verdictSectionOf,
} from "./door-helpers";

const LOCAL_GRAMMAR = /\b(?:const|let|var)\s+(?:NONE|HEADING|PREFIX)\s*=/;

// Regression case: merge-door-markdown-hardening
test("merge-door-markdown-hardening: labelled lists share inline, bold and heading rules", () => {
  for (const label of ["Fix now", "Track as debt issue"]) {
    const cases: [string, string[]][] = [
      [`${label}: none\nTrack: strict`, []],
      ...[
        "Signed",
        "Regression case",
        "Inventory",
        "Shape",
        "State",
        "Deletes",
        "Other label",
      ].map((next): [string, string[]] => [
        `## ${label}\nnone\n${next}: value`,
        [],
      ]),
      [`**${label}:** none\nFix now: none`, []],
      [`**${label}**: none\nTrack as debt issue: none`, []],
      [`## ${label}\nnone\n## Track as debt issue\nnone`, []],
      [`### ${label}\n- first\n+ second\nTrack: strict`, ["first", "second"]],
      [`${label}: first\n- not part of inline list`, ["first"]],
      [`${label}:\n1. first\nFix now: none`, ["first"]],
      [`${label}:\n- first\nTrack as debt issue: none`, ["first"]],
    ];
    for (const [text, expected] of cases) {
      expect(labelledListOf(unfencedLines(text), label)).toEqual(expected);
    }
  }
  // #2193 puts both labels on one line, with either an empty or a real tracking list.
  const twoLabels = unfencedLines("Fix now: none. Track as debt issue: none.");
  expect(labelledListOf(twoLabels, "Fix now")).toEqual([]);
  expect(labelledListOf(twoLabels, "Track as debt issue")).toEqual([]);
  expect(
    labelledListOf(
      unfencedLines("Fix now: none. Track as debt issue: #7000 real debt"),
      "Track as debt issue"
    )
  ).toEqual(["#7000 real debt"]);
  // #2795's inline empty lists must not turn the next label into an item.
  const inline = unfencedLines(
    "Fix now: none\nTrack as debt issue: none\nTrack: default"
  );
  expect(labelledListOf(inline, "Fix now")).toEqual([]);
  expect(labelledListOf(inline, "Track as debt issue")).toEqual([]);
  expect(
    labelledListOf(unfencedLines("```md\nFix now: example\n```"), "Fix now")
  ).toEqual([]);
});

test("verdict section stops before other sections and handles an absent heading", () => {
  const section = verdictSectionOf(
    unfencedLines(
      "Before\n## Debt verdict\n## Fix now\nnone\nVerdict: debt reduced\n## After\nFollow-up: #7000"
    )
  );
  expect(section.hasVerdict).toBe(true);
  expect(section.verdict.map((line) => line.text)).toEqual([
    "## Fix now",
    "none",
    "Verdict: debt reduced",
  ]);
  expect(section.outside.map((line) => line.text)).toEqual([
    "Before",
    "## After",
    "Follow-up: #7000",
  ]);
  expect(verdictSectionOf(unfencedLines("Summary")).hasVerdict).toBe(false);
});

test("merge-door-markdown-hardening: merge-pr imports its NONE, HEADING and PREFIX grammar", () => {
  const source = readFileSync(
    new URL("./merge-pr.ts", import.meta.url),
    "utf8"
  );
  expect(source).not.toMatch(LOCAL_GRAMMAR);
});

// Regression case: merge-door-bold-bullet-items
test("merge-door-bold-bullet-items: raw bullets are items even when their text contains labels", () => {
  for (const label of ["Fix now", "Track as debt issue"]) {
    for (const marker of ["-", "1."]) {
      expect(
        labelledListOf(
          unfencedLines(
            `## ${label}\n${marker} **Title**: description. Other label: detail`
          ),
          label
        )
      ).toEqual(["Title: description. Other label: detail"]);
    }
  }
});
