import { expect, test } from "bun:test";
import { checkPrForMerge } from "./merge-pr";

const HEAD = "abcdef1234567890abcdef1234567890abcdef12";
const ALL_OPEN = () => true;

const validBody = (extra = "") => `
Summary of changes.

## Debt plan
Track: default

## Debt verdict
Head: abcdef123456
Verdict: debt reduced
${extra}
`;

// Regression case: epic-guards-merge-verdict
test("merge passes with a valid ## Debt verdict for the current head commit", () => {
  expect(
    checkPrForMerge({
      body: validBody(),
      files: ["apps/server/src/memory/matters/matter-store.ts"],
      headRefOid: HEAD,
      isOpenIssue: ALL_OPEN,
    })
  ).toEqual([]);
});

test("merge refuses when ## Debt verdict is missing or lacks Verdict/Head or Head is stale", () => {
  expect(
    checkPrForMerge({
      body: "PASS / LGTM",
      files: ["apps/server/src/a.ts"],
      headRefOid: HEAD,
      isOpenIssue: ALL_OPEN,
    })
  ).toEqual(["missing ## Debt verdict section in PR body"]);

  expect(
    checkPrForMerge({
      body: "## Debt verdict\nPASS / LGTM\nHead: abcdef123456\n",
      files: ["apps/server/src/a.ts"],
      headRefOid: HEAD,
      isOpenIssue: ALL_OPEN,
    })
  ).toEqual([
    "## Debt verdict must contain `Verdict: debt reduced` or `Verdict: debt added`",
  ]);

  expect(
    checkPrForMerge({
      body: "## Debt verdict\nVerdict: debt reduced\nHead: 111111111111\n",
      files: ["apps/server/src/a.ts"],
      headRefOid: HEAD,
      isOpenIssue: ALL_OPEN,
    })
  ).toEqual([
    "## Debt verdict Head (111111111111) does not match PR head (abcdef123456)",
  ]);

  expect(
    checkPrForMerge({
      body: "## Debt verdict\nVerdict: debt added\n",
      files: ["apps/server/src/a.ts"],
      headRefOid: HEAD,
      isOpenIssue: ALL_OPEN,
    })
  ).toEqual([
    "## Debt verdict must contain `Head: <sha>` for the PR's current head commit",
  ]);
});

test("design-only PRs skip the ## Debt verdict requirement", () => {
  expect(
    checkPrForMerge({
      body: "Updated mockups.",
      files: ["docs/design/home/v1.html", "assets/brand/tokens.css"],
      headRefOid: HEAD,
      isOpenIssue: ALL_OPEN,
    })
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
    const errors = checkPrForMerge({
      body: validBody(phrase),
      files: ["apps/server/src/a.ts"],
      headRefOid: HEAD,
      isOpenIssue: ALL_OPEN,
    });
    expect(errors.length).toBe(1);
    expect(errors[0]).toContain("defers work without a tracking issue");
  }

  expect(
    checkPrForMerge({
      body: validBody("Follow-up: clean up old callers (#2901)\n"),
      files: ["apps/server/src/a.ts"],
      headRefOid: HEAD,
      isOpenIssue: (id) => id === "2901",
    })
  ).toEqual([]);

  const closedErrors = checkPrForMerge({
    body: validBody("Follow-up: clean up old callers (#2901)\n"),
    files: ["apps/server/src/a.ts"],
    headRefOid: HEAD,
    isOpenIssue: () => false,
  });
  expect(closedErrors).toHaveLength(1);
  expect(closedErrors[0]).toContain("#2901 which is not an open issue");
});

test("referencing only the parent epic does not satisfy a deferral line", () => {
  const errors = checkPrForMerge({
    body: `Part of #2881\n${validBody("Follow-up: retiring writers belongs on #2881")}`,
    files: ["apps/server/src/a.ts"],
    headRefOid: HEAD,
    isOpenIssue: ALL_OPEN,
  });
  expect(errors.length).toBe(1);
  expect(errors[0]).toContain("defers work without a tracking issue");

  expect(
    checkPrForMerge({
      body: `Part of #2881\n${validBody("Follow-up: retiring writers tracked in #2902 (Part of #2881)")}`,
      files: ["apps/server/src/a.ts"],
      headRefOid: HEAD,
      isOpenIssue: (id) => id === "2902",
    })
  ).toEqual([]);
});

test("deferral check ignores bare later, headings, inline code spans, and fenced code blocks", () => {
  expect(
    checkPrForMerge({
      body: validBody(
        [
          "We can revisit the naming later when the new model lands.",
          "## Not in this PR (follow-ups)",
          "- Clean up `deferred` and `follow-up` flags (#2905)",
          "```txt",
          "follow-up: deferred out of scope not done",
          "```",
        ].join("\n")
      ),
      files: ["apps/server/src/a.ts"],
      headRefOid: HEAD,
      isOpenIssue: (id) => id === "2905",
    })
  ).toEqual([]);
});
