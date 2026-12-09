import { expect, test } from "bun:test";
import {
  labelledListOf,
  unfencedLines,
  verdictSectionOf,
} from "./door-helpers";

// Regression case: merge-door-markdown-hardening
test("merge-door-markdown-hardening: labelled lists share inline, bold and heading rules", () => {
  for (const label of ["Fix now", "Track as debt issue"]) {
    const cases: [string, string[]][] = [
      [`${label}: none\nTrack: strict`, []],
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
