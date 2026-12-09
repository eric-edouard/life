import { expect, test } from "bun:test";
import { checkPrForMerge } from "./merge-pr";

const HEAD = "abcdef1234567890abcdef1234567890abcdef12";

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
    })
  ).toEqual([]);
});

test("merge refuses when ## Debt verdict is missing or lacks Verdict/Head or Head is stale", () => {
  expect(
    checkPrForMerge({
      body: "PASS / LGTM",
      files: ["apps/server/src/a.ts"],
      headRefOid: HEAD,
    })
  ).toEqual(["missing ## Debt verdict section in PR body"]);

  expect(
    checkPrForMerge({
      body: "## Debt verdict\nPASS / LGTM\nHead: abcdef123456\n",
      files: ["apps/server/src/a.ts"],
      headRefOid: HEAD,
    })
  ).toEqual([
    "## Debt verdict must contain `Verdict: debt reduced` or `Verdict: debt added`",
  ]);

  expect(
    checkPrForMerge({
      body: "## Debt verdict\nVerdict: debt reduced\nHead: 111111111111\n",
      files: ["apps/server/src/a.ts"],
      headRefOid: HEAD,
    })
  ).toEqual([
    "## Debt verdict Head (111111111111) does not match PR head (abcdef123456)",
  ]);

  expect(
    checkPrForMerge({
      body: "## Debt verdict\nVerdict: debt added\n",
      files: ["apps/server/src/a.ts"],
      headRefOid: HEAD,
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
    })
  ).toEqual([]);
});

// Regression case: epic-guards-unlinked-deferral
test("merge refuses unlinked deferral lines and accepts lines with a tracking issue #N", () => {
  for (const phrase of [
    "Follow-up: clean up old callers",
    "Deferred to next sprint",
    "Will handle this later",
    "This was out of this brief's scope",
    "Out of scope for this PR",
    "Left undone for now",
  ]) {
    const errors = checkPrForMerge({
      body: validBody(phrase),
      files: ["apps/server/src/a.ts"],
      headRefOid: HEAD,
    });
    expect(errors.length).toBe(1);
    expect(errors[0]).toContain("defers work without a tracking issue");
  }

  expect(
    checkPrForMerge({
      body: validBody("Follow-up: clean up old callers (#2901)\n"),
      files: ["apps/server/src/a.ts"],
      headRefOid: HEAD,
    })
  ).toEqual([]);
});

test("referencing only the parent epic does not satisfy a deferral line", () => {
  const errors = checkPrForMerge({
    body: `Part of #2443\n${validBody("Follow-up: retiring writers belongs on #2443")}`,
    files: ["apps/server/src/a.ts"],
    headRefOid: HEAD,
  });
  expect(errors.length).toBe(1);
  expect(errors[0]).toContain("defers work without a tracking issue");

  expect(
    checkPrForMerge({
      body: `Part of #2443\n${validBody("Follow-up: retiring writers tracked in #2902 (Part of #2443)")}`,
      files: ["apps/server/src/a.ts"],
      headRefOid: HEAD,
    })
  ).toEqual([]);
});

test("deferral words inside fenced code blocks are ignored", () => {
  expect(
    checkPrForMerge({
      body: validBody("```txt\nfollow-up later deferred out of scope\n```\n"),
      files: ["apps/server/src/a.ts"],
      headRefOid: HEAD,
    })
  ).toEqual([]);
});
