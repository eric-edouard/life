import { expect, test } from "bun:test";
import { checkPrForMerge } from "./merge-pr";

const HEAD = "abcdef1234567890abcdef1234567890abcdef12";
const ALL_OPEN = () => true;
const validBody = (extra = "") =>
  `Summary.\n\n## Debt plan\nTrack: default\n\n## Debt verdict\nHead: abcdef123456\nVerdict: debt reduced\n${extra}\n`;
const check = (
  body: string,
  files = ["apps/server/src/a.ts"],
  isOpenIssue: (id: string) => boolean = ALL_OPEN
) => checkPrForMerge({ body, files, headRefOid: HEAD, isOpenIssue });

// Regression case: epic-guards-merge-verdict
test("merge passes with a valid ## Debt verdict for the current head commit", () => {
  expect(check(validBody())).toEqual([]);
});

test("merge refuses when ## Debt verdict is missing or lacks Verdict/Head or Head is stale", () => {
  expect(check("PASS / LGTM")).toEqual([
    "missing ## Debt verdict section in PR body",
  ]);
  expect(check("## Debt verdict\nPASS / LGTM\nHead: abcdef123456\n")).toEqual([
    "## Debt verdict must contain `Verdict: debt reduced` or `Verdict: debt added`",
  ]);
  expect(
    check("## Debt verdict\nVerdict: debt reduced\nHead: 111111111111\n")
  ).toEqual([
    "## Debt verdict Head (111111111111) does not match PR head (abcdef123456)",
  ]);
  expect(check("## Debt verdict\nVerdict: debt added\n")).toEqual([
    "## Debt verdict must contain `Head: <sha>` for the PR's current head commit",
  ]);
});

test("design-only PRs skip the ## Debt verdict requirement", () => {
  expect(
    check("Updated mockups.", [
      "docs/design/home/v1.html",
      "assets/brand/tokens.css",
    ])
  ).toEqual([]);
});

// Regression case: epic-guards-unlinked-deferral
test("merge refuses unlinked deferral lines and accepts lines with an open tracking issue #N", () => {
  for (const phrase of [
    "Follow-up: clean up old callers",
    "Deferred to next sprint",
    "This was out of this brief's scope",
    "Out of scope for this PR",
    "Left undone for now",
    "Not done: naming unknown numbers",
    "Leftover: migrate remaining callers",
  ]) {
    const errors = check(validBody(phrase));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("defers work without a tracking issue");
  }
  expect(
    check(
      validBody("Follow-up: clean up old callers (#2901)"),
      undefined,
      (id) => id === "2901"
    )
  ).toEqual([]);
  const closed = check(
    validBody("Follow-up: clean up old callers (#2901)"),
    undefined,
    () => false
  );
  expect(closed).toHaveLength(1);
  expect(closed[0]).toContain("#2901 which is not an open issue");
});

test("referencing only the parent epic does not satisfy a deferral line", () => {
  const onlyEpic = check(
    `Part of #2881\n${validBody("Follow-up: retiring writers belongs on #2881")}`
  );
  expect(onlyEpic).toHaveLength(1);
  expect(onlyEpic[0]).toContain("defers work without a tracking issue");
  expect(
    check(
      `Part of #2881\n${validBody("Follow-up: retiring writers tracked in #2902 (Part of #2881)")}`,
      undefined,
      (id) => id === "2902"
    )
  ).toEqual([]);
});

test("deferral check ignores bare later, headings, inline code spans, and fenced code blocks", () => {
  expect(
    check(
      validBody(
        [
          "We can revisit the naming later when the new model lands.",
          "## Not in this PR (follow-ups)",
          "- Clean up `deferred` and `follow-up` flags (#2905)",
          "```txt",
          "follow-up: deferred out of scope not done",
          "```",
        ].join("\n")
      ),
      undefined,
      (id) => id === "2905"
    )
  ).toEqual([]);
});
