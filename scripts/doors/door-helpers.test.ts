import { describe, expect, it, test } from "bun:test";

import {
  blockersOf,
  fetchPastRefRace,
  findUntickedCheckboxes,
  focusedReviewSectionOf,
  parseMarkdown,
  parseRepositoryFromRemote,
  reviewSectionOf,
  unfencedLines,
} from "./door-helpers";

test("merge-door-markdown-hardening: focused review section stops at next H2, ignores fences and rejects duplicates", () => {
  const section = focusedReviewSectionOf(
    unfencedLines(
      "Before\n## Focused review\n### Notes\nResult: clear\n## After\nFollow-up: #7000"
    )
  );
  expect(section.hasReview).toBe(true);
  expect(section.count).toBe(1);
  expect(section.review.map((line) => line.text)).toEqual([
    "### Notes",
    "Result: clear",
  ]);
  expect(section.outside.map((line) => line.text)).toEqual([
    "Before",
    "## After",
    "Follow-up: #7000",
  ]);
  expect(focusedReviewSectionOf(unfencedLines("Summary")).hasReview).toBe(
    false
  );
  expect(
    focusedReviewSectionOf(
      unfencedLines(
        "## Focused review\nResult: blocked\n## Focused review\nResult: clear"
      )
    ).count
  ).toBe(2);

  // Historical reader supports both focused review and legacy debt verdict.
  expect(
    reviewSectionOf(unfencedLines("## Focused review\nResult: clear")).kind
  ).toBe("focused");
  expect(
    reviewSectionOf(unfencedLines("## Debt verdict\nVerdict: debt reduced"))
      .kind
  ).toBe("legacy");
  expect(reviewSectionOf(unfencedLines("Summary")).kind).toBe("none");
});

test("merge-door-bold-bullet-items: unfenced priority markers still block", () => {
  expect(blockersOf(unfencedLines("- **P1**: stale guard"))).toHaveLength(1);
  expect(blockersOf(unfencedLines("- **P3**: cleanup"))).toEqual([]);
});
describe("merge-door-mixed-fences", () => {
  it("blocks unfinished issue fences without counting examples in closed blocks", () => {
    for (const fence of ["~~~", "```"]) {
      const body = `- [x] a #1\n${fence}\n- [ ] b`;
      expect(findUntickedCheckboxes(body)).toStrictEqual([
        { line: 2, text: "Unclosed Markdown fence in issue body" },
      ]);
      expect(findUntickedCheckboxes(`${body}\n${fence}`)).toStrictEqual([]);
    }
  });
  it("merge-door-mixed-fences: only a matching closer ends a fenced example", () => {
    for (const [open, other] of [
      ["~~~", "```"],
      ["```", "~~~"],
    ] as const) {
      const body = [open, other, "## Focused review", "Result: clear"].join(
        "\n"
      );
      expect(parseMarkdown(body).hasOpenFence).toBe(true);
      const closed = parseMarkdown(`${body}\n${open}${open}\nvisible`);
      expect(closed.hasOpenFence).toBe(false);
      expect(focusedReviewSectionOf(closed.lines).hasReview).toBe(false);
      expect(closed.lines.map(({ text }) => text)).toStrictEqual(["visible"]);
    }
  });
});

test("door-fetch-ref-race: a fetch that lost the ref to another worktree runs again, any other failure doesn't", () => {
  const race =
    "error: cannot lock ref 'refs/remotes/origin/main': is at 1 but expected 2";
  const run = (outcomes: string[]) => {
    let calls = 0;
    const last = fetchPastRefRace(() => {
      const stderr = outcomes[Math.min(calls, outcomes.length - 1)] ?? "";
      calls += 1;
      return { exitCode: stderr === "" ? 0 : 1, stderr };
    });
    return { calls, exitCode: last.exitCode, stderr: last.stderr };
  };
  expect(run([race, race, ""])).toEqual({ calls: 3, exitCode: 0, stderr: "" });
  expect(run([race])).toEqual({ calls: 5, exitCode: 1, stderr: race });
  const refused = "fatal: could not read from remote repository";
  expect(run([refused, ""])).toEqual({
    calls: 1,
    exitCode: 1,
    stderr: refused,
  });
});

test("parseRepositoryFromRemote parses GitHub HTTPS, SSH and SCP remotes and ignores local paths", () => {
  for (const url of [
    "https://github.com/acme/life.git",
    "https://github.com/acme/life",
    "https://github.com/acme/life/",
    "https://x-access-token:tok@github.com/acme/life.git",
    "ssh://git@github.com/acme/life.git",
    "ssh://git@github.com:22/acme/life.git",
    "git@github.com:acme/life.git",
    "git@github.com:acme/life",
  ]) {
    expect(parseRepositoryFromRemote(url)).toBe("acme/life");
  }
  expect(parseRepositoryFromRemote("/tmp/repo/.git/remote")).toBeUndefined();
  expect(parseRepositoryFromRemote("file:///tmp/repo")).toBeUndefined();
});
