import { expect, test } from "bun:test";
import { checkRetiringMerge } from "../retiring";
import { execGhWithRetry, isRateLimitError } from "./door-helpers";
import {
  checkLineCapsMerge,
  checkPrForMerge,
  isOpenIssueJson,
  type PrMergeInput,
} from "./merge-pr";

const HEAD = "abcdef1234567890abcdef1234567890abcdef12";
const ALL_OPEN = () => true;
const validBody = (before = "", verdictExtra = "") =>
  `${before ? `${before}\n\n` : ""}Summary.\n\n## Debt verdict\nReviewed-by: a/b\nPlan: matched\nHead: abcdef123456\nVerdict: debt reduced\n${verdictExtra}`;
const check = (
  body: string,
  opts: Partial<Omit<PrMergeInput, "body" | "headRefOid">> = {}
) =>
  checkPrForMerge({
    body,
    closingIssues: opts.closingIssues,
    commitsAfter: opts.commitsAfter,
    files: opts.files ?? ["apps/server/src/a.ts"],
    headRefOid: HEAD,
    isOpenIssue: opts.isOpenIssue ?? ALL_OPEN,
    issueBody: opts.issueBody,
    retiringIssues: opts.retiringIssues,
    title: opts.title,
  });

// Regression case: epic-guards-merge-verdict
test("verdict passes when valid or pasted from verdict-review; non-production skips verdict", () => {
  expect(check(validBody())).toEqual([]);
  const pasted = [
    "Part of #2881",
    "## Debt verdict",
    "## Fix now",
    "none",
    "## Track as debt issue",
    "1. **Bridge stays** (`carry.ts:10`): needed by E2.",
    "Reviewed-by: anthropic/claude-opus-5-5",
    "Head: abcdef123456",
    "Epic: #2881 open: E2",
    "Plan: matched",
    "Compound: next step: leftover: prose in verdict is not scanned",
    "Verdict: debt added",
    "Tracked issues: #2901",
  ].join("\n");
  expect(check(pasted, { isOpenIssue: (id) => id === "2901" })).toEqual([]);
  expect(
    check("Updated mockups.", {
      files: ["docs/design/home/v1.html", "assets/brand/tokens.css"],
    })
  ).toEqual([]);
  expect(
    check("Updated workflow and gating scripts.", {
      files: [
        "AGENTS.md",
        "tools/merge-pr.sh",
        "scripts/doors/merge-pr.ts",
        ".githooks/pre-push",
        ".claude/rules/desk.md",
      ],
    })
  ).toEqual([]);
  expect(
    isOpenIssueJson('{"state":"OPEN","url":"https://github.com/o/r/issues/1"}')
  ).toBe(true);
  expect(
    isOpenIssueJson(
      '{"state":"open","url":"https://api.github.com/repos/o/r/issues/1"}'
    )
  ).toBe(true);
  expect(
    isOpenIssueJson(
      '{"state":"open","url":"https://api.github.com/repos/o/r/issues/1","pull_request":{"url":"https://api.github.com/repos/o/r/pulls/1"}}'
    )
  ).toBe(false);
  expect(
    isOpenIssueJson('{"state":"OPEN","url":"https://github.com/o/r/pull/1"}')
  ).toBe(false);
  expect(
    isOpenIssueJson(
      '{"state":"CLOSED","url":"https://github.com/o/r/issues/1"}'
    )
  ).toBe(false);
  expect(
    isOpenIssueJson(
      '{"state":"closed","url":"https://api.github.com/repos/o/r/issues/1"}'
    )
  ).toBe(false);
});

test("gh retry handles rate limits with backoff and skips plain 403/404", () => {
  expect(isRateLimitError("gh: You have exceeded a secondary rate limit")).toBe(
    true
  );
  expect(isRateLimitError("HTTP 429 Too Many Requests")).toBe(true);
  expect(isRateLimitError("HTTP 404 Not Found")).toBe(false);
  expect(isRateLimitError("HTTP 403 Resource not accessible")).toBe(false);

  const delays: number[] = [];
  let calls = 0;
  const ok = execGhWithRetry(["pr", "merge", "1"], {
    baseDelayMs: 100,
    exec: () => {
      calls += 1;
      return calls < 3
        ? {
            code: 1,
            stderr: "You have exceeded a secondary rate limit",
            stdout: "",
          }
        : { code: 0, stderr: "", stdout: "merged" };
    },
    maxAttempts: 4,
    sleep: (ms) => delays.push(ms),
  });
  expect(ok.code).toBe(0);
  expect(calls).toBe(3);
  expect(delays.length).toBe(2);

  let nonRetryCalls = 0;
  const fail = execGhWithRetry(["api", "repos/o/r/issues/9"], {
    exec: () => {
      nonRetryCalls += 1;
      return { code: 1, stderr: "HTTP 404 Not Found", stdout: "" };
    },
    sleep: () => undefined,
  });
  expect(fail.code).toBe(1);
  expect(nonRetryCalls).toBe(1);
});

test("--ignore-base is refused without --check-only", () => {
  const res = Bun.spawnSync(
    ["bun", "scripts/doors/merge-pr.ts", "7", "--ignore-base"],
    {
      stderr: "pipe",
      stdout: "pipe",
    }
  );
  expect(res.exitCode).toBe(2);
  expect(res.stderr.toString()).toContain("--check-only");
});

test("verdict refuses missing fields, stale head, or untracked debt added / Track items", () => {
  const cases: [string, string][] = [
    ["PASS / LGTM", "missing ## Debt verdict"],
    [
      "## Debt verdict\nPlan: matched\nHead: abcdef123456\nVerdict: debt reduced",
      "Reviewed-by",
    ],
    [
      "## Debt verdict\nReviewed-by: a/b\nHead: abcdef123456\nVerdict: debt reduced",
      "Plan:",
    ],
    [
      "## Debt verdict\nReviewed-by: a/b\nPlan: matched\nHead: abcdef123456",
      "Verdict:",
    ],
    [
      "## Debt verdict\nReviewed-by: a/b\nPlan: matched\nVerdict: debt reduced\nHead: 111111111111",
      "!= PR head",
    ],
    [
      "## Debt verdict\nReviewed-by: a/b\nPlan: matched\nVerdict: debt reduced",
      "Head: <sha>",
    ],
    [
      "## Debt verdict\nReviewed-by: a/b\nPlan: matched\nHead: abcdef123456\nVerdict: debt added",
      "Tracked issues: #N",
    ],
    [
      "## Debt verdict\n### Track as debt issue\n- bridge stays\nReviewed-by: a/b\nPlan: matched\nHead: abcdef123456\nVerdict: debt reduced",
      "Tracked issues: #N",
    ],
    [
      "## Debt verdict\nReviewed-by: a/b\nPlan: matched\nHead: abcdef123456\nVerdict: debt added\nTracked issues: none",
      "must cite an open tracking issue",
    ],
  ];
  for (const [body, expected] of cases) {
    expect(check(body)[0]).toContain(expected);
  }
  const withEpic = check(
    "Part of #2881\n## Debt verdict\nReviewed-by: a/b\nPlan: matched\nHead: abcdef123456\nVerdict: debt added\nTracked issues: #2901, #2881",
    { isOpenIssue: (id) => id === "2901" }
  );
  expect(withEpic[0]).toContain("cites parent epic #2881");
});

// Regression case: epic-guards-unlinked-deferral
test("deferral labels require open non-epic issues; ordinary prose passes", () => {
  for (const label of [
    "Follow-up: x",
    "Follow up: x",
    "- **Followups**: x",
    "Leftover: x",
    "* Leftovers: x",
    "Not done: x",
    "Deferred: x",
    "Out of scope: x",
    "Out-of-scope: x",
    "Later: x",
    "Next step: x",
    "Next steps: x",
  ]) {
    expect(check(validBody(label))[0]).toContain("without a tracking issue");
  }
  expect(
    check(
      validBody(
        "The matter's next step now shows on the card.\nWe can revisit later.\n## Follow-up\n```txt\nFollow-up: fenced\n```\nFollow-up: tracked (#2901)"
      ),
      { isOpenIssue: (id) => id === "2901" }
    )
  ).toEqual([]);
  expect(
    check(validBody("Follow-up: x (#2901)"), { isOpenIssue: () => false })[0]
  ).toContain("not an open issue");
});

test("every closing form is guarded, and an unreadable closed issue refuses", () => {
  const guarded = { retiringIssues: new Set([2881]) };
  for (const body of [
    "Fixes acme/life#2881",
    "Closes https://github.com/acme/life/issues/2881",
  ]) {
    expect(check(validBody(body), guarded)[0]).toContain("retiring.json");
  }
  expect(
    check(validBody(), { ...guarded, closingIssues: ["2881"] })[0]
  ).toContain("retiring.json");
  expect(
    check(validBody(), { ...guarded, title: "Fixes acme/life#2881: step 3" })[0]
  ).toContain("retiring.json");
  expect(
    check(validBody("Fixes #2900"), { issueBody: () => null })[0]
  ).toContain("could not be read");
});

test("closing keywords refuse guarded epics, count as parent refs, and retiring merge guards max", () => {
  for (const kw of ["Closes #2881", "Fixes #2881", "Resolves #2881"]) {
    const boxErr = check(validBody(`${kw}\nNot done: E2 (#2881)`), {
      issueBody: () => "- [ ] E2",
    });
    expect(boxErr).toHaveLength(2);
    expect(boxErr[0]).toContain("has unticked checkboxes");
    expect(boxErr[1]).toContain("without a tracking issue");
    expect(
      check(validBody(kw), { retiringIssues: new Set([2881]) })[0]
    ).toContain("scripts/retiring.json");
  }
  expect(
    check(validBody("Fixes #2900"), {
      issueBody: () => "- [x] Done",
      retiringIssues: new Set([2881]),
    })
  ).toEqual([]);
  const mk = (max: number) =>
    JSON.stringify([
      { args: ["oldHelper", "apps/server/src"], issue: 2881, max },
    ]);
  const retiring = (head: string) =>
    checkRetiringMerge(
      (side) => (side === "base" ? mk(5) : head),
      (_args, side) => ({
        matches: Array.from(
          { length: side === "base" ? 5 : (JSON.parse(head)[0]?.max ?? 0) },
          () => "hit"
        ),
      }),
      ALL_OPEN
    ).errors;
  expect(retiring(mk(3))).toEqual([]);
  expect(retiring(mk(6))[0]).toContain("raised max");
  expect(retiring("[]")[0]).toContain("removed entry");
  expect(
    checkRetiringMerge(
      () => {
        throw new Error("retiring.json was deleted");
      },
      () => ({ matches: [] }),
      ALL_OPEN
    ).errors[0]
  ).toContain("was deleted");
});

test("fix commits after the reviewed head pass once listed; anything else needs a new verdict", () => {
  const stale = (fixes: string) =>
    `Summary.\n\n## Debt verdict\nReviewed-by: a/b\nPlan: matched\nHead: 111111111111\nVerdict: debt reduced\nFixes after review: ${fixes}`;
  const fix = "fix lint\n\nAgent-Model: a/b\nAgent-Step: fix-1";
  const reviewFix = "typo\n\nAgent-Step: review-fix";
  expect(
    check(stale("lint"), { commitsAfter: () => [fix, reviewFix] })
  ).toEqual([]);
  // [] = the reviewed head after a clean rebase, nothing since.
  expect(check(stale("none"), { commitsAfter: () => [] })).toEqual([]);
  for (const [fixes, commitsAfter] of [
    ["lint", () => [fix, "new feature\n\nAgent-Step: build"]],
    ["none", () => [fix]],
    ["lint", () => null],
  ] as const) {
    expect(check(stale(fixes), { commitsAfter })[0]).toContain(
      "Head (111111111111) != PR head"
    );
  }
});

test("a board.madworks.ai debt item counts as a tracking issue", () => {
  const body = validBody(
    "",
    "## Track as debt issue\n- Split the parser (`a.ts:3`)\nTracked issues: https://board.madworks.ai/life/issue/LIFE-247"
  );
  expect(check(body, { isOpenIssue: () => false })).toEqual([]);
  expect(
    check(
      validBody(
        "",
        "## Track as debt issue\n- Split the parser\nTracked issues: none"
      )
    )[0]
  ).toContain("must cite an open tracking issue");
});

test("checkLineCapsMerge refuses raised ceilings or removed entries and allows equal or lowered caps", () => {
  expect(
    checkLineCapsMerge((side) =>
      side === "base" ? { a: 6800, b: 560 } : { a: 6200, b: 560 }
    )
  ).toEqual([]);
  expect(
    checkLineCapsMerge(
      (side): Record<string, number> =>
        side === "base" ? { a: 6800, b: 560 } : { a: 6801 }
    )
  ).toEqual([
    'scripts/gates/line-caps.json raised cap for "a" (6800 -> 6801)',
    'scripts/gates/line-caps.json removed cap for "b"',
  ]);
});
