import { expect, test } from "bun:test";
import { checkPrForMerge, isOpenIssueJson } from "./merge-pr";

const HEAD = "abcdef1234567890abcdef1234567890abcdef12";
const ALL_OPEN = () => true;
const validBody = (extra = "") =>
  `Summary.\n\n## Debt plan\nTrack: default\n\n## Debt verdict\nReviewed-by: anthropic/claude-opus-5-5\nPlan: matched\nHead: abcdef123456\nVerdict: debt reduced\n${extra}\n`;
const check = (
  body: string,
  files = ["apps/server/src/a.ts"],
  isOpenIssue: (id: string) => boolean = ALL_OPEN,
  retiring?: { base: string | null; head: string | null }
) => checkPrForMerge({ body, files, headRefOid: HEAD, isOpenIssue, retiring });

// Regression case: epic-guards-merge-verdict
test("merge passes with plain, bulleted, bold, or sub-headed ## Debt verdict", () => {
  expect(check(validBody())).toEqual([]);
  expect(
    check(
      [
        "## Debt verdict",
        "## Fix now",
        "- none",
        "## Track as debt issue",
        "- none",
        "- **Reviewed-by:** anthropic/claude-opus-5-5",
        "* Plan: matched",
        "- Head: abcdef123456",
        "- Verdict: debt reduced",
      ].join("\n")
    )
  ).toEqual([]);
});

test("merge refuses missing verdict, Reviewed-by, Plan, Verdict, Head, or stale Head", () => {
  expect(check("PASS / LGTM")).toEqual([
    "missing ## Debt verdict section in PR body",
  ]);
  expect(
    check(
      "## Debt verdict\nPlan: matched\nHead: abcdef123456\nVerdict: debt reduced\n"
    )
  ).toEqual(["## Debt verdict must contain `Reviewed-by: <provider>/<model>`"]);
  expect(
    check(
      "## Debt verdict\nReviewed-by: anthropic/claude-opus-5-5\nHead: abcdef123456\nVerdict: debt reduced\n"
    )
  ).toEqual(["## Debt verdict must contain `Plan:`"]);
  expect(
    check(
      "## Debt verdict\nReviewed-by: anthropic/claude-opus-5-5\nPlan: matched\nPASS / LGTM\nHead: abcdef123456\n"
    )
  ).toEqual([
    "## Debt verdict must contain `Verdict: debt reduced` or `Verdict: debt added`",
  ]);
  expect(
    check(
      "## Debt verdict\nReviewed-by: anthropic/claude-opus-5-5\nPlan: matched\nVerdict: debt reduced\nHead: 111111111111\n"
    )
  ).toEqual([
    "## Debt verdict Head (111111111111) does not match PR head (abcdef123456)",
  ]);
  expect(
    check(
      "## Debt verdict\nReviewed-by: anthropic/claude-opus-5-5\nPlan: matched\nVerdict: debt added\n"
    )
  ).toEqual([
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

test("isOpenIssueJson accepts open issues and refuses pull requests or closed issues", () => {
  expect(
    isOpenIssueJson(
      JSON.stringify({
        state: "OPEN",
        url: "https://github.com/org/repo/issues/2901",
      })
    )
  ).toBe(true);
  expect(
    isOpenIssueJson(
      JSON.stringify({
        state: "OPEN",
        url: "https://github.com/org/repo/pull/2444",
      })
    )
  ).toBe(false);
  expect(
    isOpenIssueJson(
      JSON.stringify({
        state: "CLOSED",
        url: "https://github.com/org/repo/issues/2901",
      })
    )
  ).toBe(false);
});

// Regression case: epic-guards-unlinked-deferral
test("merge refuses every §5 unlinked deferral phrase and checks Tracked issues lines", () => {
  for (const phrase of [
    "Follow-up: clean up old callers",
    "Deferred to next sprint",
    "This was out of this brief's scope",
    "Out of scope for this PR",
    "Left undone for now",
    "Not done: naming unknown numbers",
    "Leftover: migrate remaining callers",
    "Next step: delete the bridge",
    "Waits on E2 to land",
    "Kept on purpose until E2",
  ]) {
    const errors = check(validBody(phrase));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("defers work without a tracking issue");
  }
  expect(
    check(
      validBody(
        "Follow-up: clean up old callers (#2901)\n- Tracked issues: #2901"
      ),
      undefined,
      (id) => id === "2901"
    )
  ).toEqual([]);
  expect(check(validBody("- Tracked issues: none"))).toEqual([]);
  const closed = check(
    validBody(
      "Follow-up: clean up old callers (#2901)\n- Tracked issues: #2902"
    ),
    undefined,
    () => false
  );
  expect(closed).toHaveLength(2);
  expect(closed[0]).toContain("#2901 which is not an open issue");
  expect(closed[1]).toContain("#2902 which is not an open issue");
});

test("referencing only the parent epic (Part of, Refs, Epic:) never satisfies a deferral or Tracked issues", () => {
  for (const link of ["Part of #2881", "Refs #2881", "Epic: #2881"]) {
    const onlyEpic = check(
      `${link}\n${validBody("Leftover: retiring writers belongs on #2881\n- Tracked issues: #2881")}`
    );
    expect(onlyEpic).toHaveLength(2);
    expect(onlyEpic[0]).toContain("defers work without a tracking issue");
    expect(onlyEpic[1]).toContain("cites parent epic #2881");
  }
  expect(
    check(
      `Part of #2881\n${validBody("Follow-up: retiring writers tracked in #2902 (Part of #2881)")}`,
      undefined,
      (id) => id === "2902"
    )
  ).toEqual([]);
});

test("merge refuses raised max or removed entry in scripts/retiring.json", () => {
  const base = JSON.stringify([
    { args: ["-n", "oldHelper", "apps/server/src"], issue: 2881, max: 5 },
  ]);
  const lowered = JSON.stringify([
    { args: ["-n", "oldHelper", "apps/server/src"], issue: 2881, max: 3 },
  ]);
  const raised = JSON.stringify([
    { args: ["-n", "oldHelper", "apps/server/src"], issue: 2881, max: 6 },
  ]);
  expect(
    check(validBody(), undefined, ALL_OPEN, { base, head: lowered })
  ).toEqual([]);
  expect(
    check(validBody(), undefined, ALL_OPEN, { base: null, head: base })
  ).toEqual([]);
  expect(
    check(validBody(), undefined, ALL_OPEN, { base, head: raised })[0]
  ).toContain("raised max");
  expect(
    check(validBody(), undefined, ALL_OPEN, { base, head: "[]" })[0]
  ).toContain("removed entry");
  expect(
    check(validBody(), undefined, ALL_OPEN, { base, head: null })[0]
  ).toContain("was deleted");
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
