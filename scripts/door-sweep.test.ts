import { expect, test } from "bun:test";
import {
  inspectClosedIssue,
  mustBeEmptyArgsOf,
  shouldReportMergedPr,
  sweepSince,
} from "./door-sweep";

const issue = {
  body: "- [ ] unfinished",
  issueNumber: 7000,
  retiringEntries: [],
  search: () => ({ matches: [] }),
  stateReason: "COMPLETED",
};

// Regression case: door-sweep-hand-closed
test("door-sweep-hand-closed: sweep only reopens completed issues; not-planned issues stay closed", () => {
  expect(inspectClosedIssue(issue).reopen).toBe(true);
  const cancelled = inspectClosedIssue({
    ...issue,
    stateReason: "NOT_PLANNED",
  });
  expect(cancelled.reopen).toBe(false);
  expect(cancelled.errors).toHaveLength(1);
  expect(
    inspectClosedIssue({ ...issue, body: "- [x] finished" }).errors
  ).toEqual([]);
  expect(
    inspectClosedIssue({ ...issue, body: "- [ ] deferred → #7001" }).reopen
  ).toBe(true);
});

test("sweep checks retirement and Must be empty searches and reports search errors", () => {
  const body =
    "## Must be empty on origin/main\n```sh\ngit grep -n -P 'retiredToken' origin/main -- apps ':!*.test.ts'\n```";
  expect(mustBeEmptyArgsOf(body)).toEqual({
    args: [["retiredToken", "apps", ":!*.test.ts"]],
    errors: [],
  });
  expect(
    inspectClosedIssue({ ...issue, body, search: () => ({ matches: ["hit"] }) })
      .reopen
  ).toBe(true);
  const failed = inspectClosedIssue({
    ...issue,
    body,
    search: () => ({ error: "git failed", matches: [] }),
  });
  expect(failed.reopen).toBe(false);
  expect(failed.errors.join()).toContain("errored");
  expect(
    mustBeEmptyArgsOf("## Must be empty\ngit grep -z token | sh").errors
  ).toHaveLength(1);
  expect(
    inspectClosedIssue({
      ...issue,
      body: "",
      retiringEntries: [{ args: ["retiredToken"], issue: 7000, max: 1 }],
      search: () => ({ matches: ["hit"] }),
    }).reopen
  ).toBe(true);
});

test("sweep window is bounded by the doors landing and fourteen days", () => {
  expect(sweepSince(Date.parse("2026-12-10T12:00:00Z"))).toBe(
    "2026-12-09T00:00:00.000Z"
  );
  expect(sweepSince(Date.parse("2027-01-01T00:00:00Z"))).toBe(
    "2026-12-18T00:00:00.000Z"
  );
});

test("a missing-verdict merge is reported once; verdicts and designs are exempt", () => {
  const reported = new Set<number>();
  const pr = { body: "summary", files: ["apps/a.ts"], number: 7000 };
  expect(shouldReportMergedPr(pr, reported)).toBe(true);
  expect(shouldReportMergedPr(pr, reported)).toBe(false);
  expect(
    shouldReportMergedPr(
      { ...pr, body: "## Debt verdict\nVerdict: debt reduced", number: 7001 },
      reported
    )
  ).toBe(false);
  expect(
    shouldReportMergedPr(
      { ...pr, files: ["docs/design/sample.html"], number: 7002 },
      reported
    )
  ).toBe(false);
});
