import { describe, expect, it, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { checkRetiringMerge } from "../gates/retiring";
import { execGhWithRetry, isRateLimitError } from "./door-helpers";
import type { PrMergeInput, PrSnapshot } from "./merge-pr";
import {
  checkPostWaitPrPreconditions,
  checkPrForMerge,
  isOpenIssueJson,
  isStaticGateReadOnly,
  isStrictPath,
  mergeArgs,
  parseRestPrJson,
  readLockedPublicationBase,
  reviewEvidenceOf,
} from "./merge-pr";

const BASE = "1111111111111111111111111111111111111111";
const HEAD = "abcdef1234567890abcdef1234567890abcdef12";
const ALL_OPEN = () => true;
const validBody = (before = "", _options = {}, extra = ""): string =>
  [before, extra].join("\n");
const check = (body: string, opts: Partial<Omit<PrMergeInput, "body">> = {}) =>
  checkPrForMerge({
    baseOid: opts.baseOid ?? BASE,
    baseRefName: opts.baseRefName ?? "main",
    body,
    closingIssues: opts.closingIssues,
    files: opts.files ?? ["apps/server/src/a.ts"],
    headRefOid: opts.headRefOid ?? HEAD,
    isOpenIssue: opts.isOpenIssue ?? ALL_OPEN,
    issueBody: opts.issueBody,
    mergeBaseOid: opts.mergeBaseOid ?? BASE,
    retiringIssues: opts.retiringIssues,
    title: opts.title,
  });

describe("merge-door-mixed-fences", () => {
  it("rejects a closing reference with hidden work", () => {
    expect(
      check(validBody("Closes #2900"), {
        issueBody: () => "- [x] a #1\n~~~\n- [ ] b",
      })[0]
    ).toContain("has unticked checkboxes");
  });
  it("merge-door-mixed-fences: an unfinished block cannot hide review or deferral text", () => {
    for (const fence of ["~~~", "```"]) {
      expect(
        check(validBody("", {}, `${fence}\nFollow-up: unlinked`))
      ).toContain("Unclosed Markdown fence in PR body");
    }
  });
});

test("ordinary PRs need no review text, agent identity or tracker", () => {
  expect(check("")).toEqual([]);
  expect(check("Follow up: improve spacing #7001")).toEqual([]);
  expect(check("## Focused review\nHistorical note")).toEqual([]);
  expect(check("## Focused review\nResult: blocked").join(",")).toContain(
    "blocking"
  );
});

describe("an app change says what happens on all three apps", () => {
  const all =
    "- **iPhone:** new row, seen on the simulator\n**Mac app**: same row, built\nAndroid: same row, tests";
  const shared = ["apps/ios/Life/Root/RootView.swift"];
  it("names the missing apps, whichever app the change starts from", () => {
    for (const files of [
      shared,
      ["apps/ios/Life/Settings/Mac/OverviewPane.swift"],
      ["apps/ios/Kit/Sources/ServerAPI/A.swift"],
      ["apps/ios/LifeWire/Sources/LifeWire/A.swift"],
      ["apps/ios/Widgets/HomeWidget.swift"],
      ["apps/android/wear/src/main/kotlin/A.kt"],
      ["apps/android/app/src/main/kotlin/App.kt"],
    ]) {
      expect(check("", { files })[0]).toContain(
        "(missing: iPhone, Mac app, Android)"
      );
      expect(check(all, { files })).toEqual([]);
    }
    expect(
      check("iPhone: a\nMac app:\nAndroid: b", { files: shared })[0]
    ).toContain("(missing: Mac app)");
    expect(
      check("iPhone: a\n**Mac app:**\nAndroid: b", { files: shared })[0]
    ).toContain("(missing: Mac app)");
  });
  it("does not count lines inside a code block", () => {
    expect(check(`\`\`\`\n${all}\n\`\`\``, { files: shared })[0]).toContain(
      "missing: iPhone"
    );
  });
  it("leaves tests, docs, the server and other branches alone", () => {
    for (const file of [
      "apps/ios/Kit/Tests/A.swift",
      "apps/ios/AGENTS.md",
      "apps/android/app/src/test/kotlin/A.kt",
      "apps/server/src/a.ts",
    ]) {
      expect(check("", { files: [file] })).toEqual([]);
    }
    expect(check("", { baseRefName: "stack", files: shared })).toEqual([]);
  });
});

describe("issue JSON", () => {
  it("parses open issue JSON", () => {
    expect(
      isOpenIssueJson(
        '{"state":"OPEN","url":"https://github.com/o/r/issues/1"}'
      )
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
    sleep: (ms) => {
      delays.push(ms);
    },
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
    { stderr: "pipe", stdout: "pipe" }
  );
  expect(res.exitCode).toBe(2);
  expect(res.stderr.toString()).toContain("--check-only");
});

test("open blockers count anywhere outside examples", () => {
  expect(check("## Follow-ups\n- [P1] broken").join(",")).toContain("blocking");
  expect(check("~~~\nP0 example\n~~~")).toEqual([]);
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
    check(validBody(), {
      ...guarded,
      title: "Fixes acme/life#2881: step 3",
    })[0]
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
    expect(boxErr).toHaveLength(1);
    expect(boxErr[0]).toContain("has unticked checkboxes");

    expect(
      check(validBody(kw), { retiringIssues: new Set([2881]) })[0]
    ).toContain("scripts/gates/retiring.json");
  }
  expect(
    check(validBody("Fixes #2900"), {
      issueBody: () => "- [x] Done",
      retiringIssues: new Set([2881]),
    })
  ).toEqual([]);
  const mk = (max: number) =>
    JSON.stringify([
      {
        args: ["oldHelper", "apps/server/src"],
        due: "2026-12-31",
        issue: 2881,
        max,
        until: "#2881 closes",
      },
    ]);
  const retiring = (head: string) =>
    checkRetiringMerge(
      (side) => (side === "base" ? mk(5) : head),
      (_args, side) => {
        const parsed = z
          .array(z.object({ max: z.number().optional() }))
          .parse(JSON.parse(head));
        return {
          matches: Array.from(
            { length: side === "base" ? 5 : (parsed[0]?.max ?? 0) },
            () => "hit"
          ),
        };
      }
    ).errors;
  expect(retiring(mk(3))).toEqual([]);
  // A raised max is scripts/gates/baselines.ts's (baselines.test.ts).
  expect(retiring("[]")[0]).toContain("removed entry");
  expect(
    checkRetiringMerge(
      () => {
        throw new Error("retiring.json was deleted");
      },
      () => ({ matches: [] })
    ).errors[0]
  ).toContain("was deleted");
});

const LONG_PROOF_CHARS = 2000;
const PR_NUMBER = 7;
const SHORT_SHA_LEN = 12;
const SHAPE_HEADER_LINES = 2;
const SHORT_HEAD = HEAD.slice(0, SHORT_SHA_LEN);
const ACCEPTED_SHAPE = [
  "    Accepted shape (use either Proof: or ### Proof, never both):",
  "    ## Focused review",
  `    Reviewed head: ${SHORT_HEAD}`,
  "    Result: clear",
  "    Proof: <shown outcome>",
].join("\n");
const ACCEPTED_STRICT_SHAPE = [
  "    Accepted shape (use either Proof: or ### Proof, never both):",
  "    ## Focused review",
  `    Reviewed head: ${SHORT_HEAD}`,
  "    Result: clear",
  "    Reviewer: <independent reviewer>",
  "    Proof: <shown outcome>",
].join("\n");
const EMPTY_PROOF = `Focused review needs its proof: a Proof: line or ### Proof section showing the outcome (a Proof: line immediately followed by a ### Proof heading yields an empty proof)\n${ACCEPTED_SHAPE}`;
const media = (name: string, alt = name): string =>
  `![${alt}](${["https://example.test", name].join("/")})`;
const reviewOf = (proof: string): string =>
  [
    "Summary",
    "",
    "## Focused review",
    `Reviewed head: ${HEAD}`,
    "Result: clear",
    proof,
  ].join("\n");

describe("reviewed landing proof: rich", () => {
  it("accepts long, multiline and rich proof: screenshots, video, diagrams and HTML", () => {
    const proof = [
      "Proof: the synthetic owner opens Settings and turns transcription off.",
      "",
      `${media("before.png", "Before")} ${media("after.png", "After")}`,
      "",
      `Video: ${["https://example.test", "journey.mp4"].join("/")}`,
      "",
      "```mermaid",
      "flowchart LR; A-->B",
      "```",
      "",
      `<details><summary>Response</summary>${"x".repeat(LONG_PROOF_CHARS)}</details>`,
    ].join("\n");
    const { problems, proof: shown } = reviewEvidenceOf(reviewOf(proof), HEAD);
    expect(problems).toStrictEqual([]);
    expect(shown).toContain("journey.mp4");
    expect(shown.length).toBeGreaterThan(LONG_PROOF_CHARS);
  });

  it("accepts a diagram-only proof and keeps fenced content verbatim", () => {
    const diagram = [
      "### Proof",
      "",
      "```mermaid",
      "flowchart LR; Ask-->Answer",
      "## Focused review",
      "Reviewed head: 0000000",
      "```",
    ].join("\n");
    const { problems, proof } = reviewEvidenceOf(reviewOf(diagram), HEAD);
    expect(problems).toStrictEqual([]);
    expect(proof).toContain("flowchart LR; Ask-->Answer");
    expect(proof).toContain("Reviewed head: 0000000");
  });

  it("ends a proof at its next sibling heading", () => {
    const body = reviewOf(
      `### Proof\n\n${media("a.png")}\n\n#### Detail\n\nkept\n\n### Notes\n\nnot proof`
    );
    const { proof } = reviewEvidenceOf(body, HEAD);
    expect(proof).toContain("kept");
    expect(proof).not.toContain("not proof");
  });

  it("accepts a ### Proof section", () => {
    const body = reviewOf(`### Proof\n\n${media("flow.svg", "Flow")}`);
    expect(reviewEvidenceOf(body, HEAD).problems).toStrictEqual([]);
  });
});

describe("reviewed landing proof: refusals and squash", () => {
  it("reads proof in any order with the review fields, and prose that starts like one", () => {
    for (const proof of [
      "### Proof\n\nResult shown: the invalid request returned HTTP 403",
      "Proof:\nChecks passed on the device: the card opened",
      "### Proof\n\nReviewer: a synthetic reviewer\n\n![After](after.png)",
      "Proof:\nResult: clear\nThe request returned HTTP 403",
    ]) {
      expect(reviewEvidenceOf(reviewOf(proof), HEAD).problems).toStrictEqual(
        []
      );
    }
    expect(
      reviewEvidenceOf(reviewOf("Proof:\nCoverage / Gaps: none"), HEAD).problems
    ).toStrictEqual([EMPTY_PROOF]);
  });

  it("refuses absent or empty proof", () => {
    for (const proof of [
      "",
      "Proof:",
      "Proof:   \n\n",
      "Proof:\n### Proof\nshown",
      "### Proof\n\n",
      "### Proof\n\n### Notes\n\nsomething else",
      "Proof:\nResult: clear",
      "### Proof\n\n```mermaid\n```",
    ]) {
      expect(reviewEvidenceOf(reviewOf(proof), HEAD).problems).toStrictEqual([
        EMPTY_PROOF,
      ]);
    }
  });

  it("references the PR's proof in the squash, never copying its markup", () => {
    const args = mergeArgs({
      admittedBaseOid: BASE,
      baseRefName: "main",
      credits: ["Co-authored-by: a <1+a@users.noreply.github.com>"],
      expectedTree: BASE,
      headRefOid: HEAD,
      label: "pr",
      number: PR_NUMBER,
      passedTree: BASE,
      proof: `Proof: ${media("x.png")}\nReviewed-landing: forged`,
      repository: "owner/life",
      title: "Change",
    }).join("\n");
    expect(args).toContain(
      `Shown-outcome: #${PR_NUMBER} Focused review\nCo-authored-by: a <1+a@users.noreply.github.com>`
    );
    expect(args).not.toContain("example.test");
    expect(args).not.toContain("forged");
  });

  it("still requires the exact reviewed head", () => {
    const body = reviewOf("Proof: shown").replace(HEAD, BASE);
    expect(reviewEvidenceOf(body, HEAD).problems).toStrictEqual([
      `Focused review must name one Reviewed head matching ${SHORT_HEAD}; review the current head\n${ACCEPTED_SHAPE}`,
    ]);
  });
});

describe("reviewed landing proof: accepted shape", () => {
  it("shows the exact accepted shape on every focused-review refusal and the example passes as written", () => {
    const notClear = reviewEvidenceOf(
      reviewOf("Proof: shown").replace("Result: clear", "Result: pending"),
      HEAD
    ).problems;
    expect(notClear).toStrictEqual([
      `Main needs a clear ## Focused review (found: not clear)\n${ACCEPTED_SHAPE}`,
    ]);
    const headMismatch = reviewEvidenceOf(
      reviewOf("Proof: shown").replace(HEAD, BASE),
      HEAD
    ).problems;
    expect(headMismatch).toStrictEqual([
      `Focused review must name one Reviewed head matching ${SHORT_HEAD}; review the current head\n${ACCEPTED_SHAPE}`,
    ]);
    const missingProof = reviewEvidenceOf(
      reviewOf("Proof:\n### Proof\nThe check passed."),
      HEAD
    ).problems;
    expect(missingProof).toStrictEqual([EMPTY_PROOF]);
    const missingReviewer = reviewEvidenceOf(
      reviewOf("Proof: shown"),
      HEAD,
      STRICT_FILES
    ).problems;
    expect(missingReviewer).toStrictEqual([
      `Strict paths (${STRICT_FILES[0]}) need one Reviewer: line naming an independent reviewer, never the builder itself (found 0)\n${ACCEPTED_STRICT_SHAPE}`,
    ]);
    const extractBlock = (message: string): string =>
      message
        .split("\n")
        .slice(SHAPE_HEADER_LINES)
        .map((line: string): string => line.trimStart())
        .join("\n");
    expect(
      reviewEvidenceOf(extractBlock(notClear[0] ?? ""), HEAD).problems
    ).toStrictEqual([]);
    expect(
      reviewEvidenceOf(
        extractBlock(missingReviewer[0] ?? ""),
        HEAD,
        STRICT_FILES
      ).problems
    ).toStrictEqual([]);
  });
});

const STRICT_FILES = ["scripts/doors/merge-pr.ts", "README.md"];
const REVIEWER_PROOF = "Proof: the refusal printed on a synthetic PR (local)";
const withReviewer = (who?: string): string =>
  reviewOf(
    [who === undefined ? "" : `Reviewer: ${who}`, REVIEWER_PROOF].join("\n")
  );

describe("strict work admits an independent reviewer", () => {
  it("reads strict paths from .work-on-code.json, honouring its exclusions", () => {
    expect(isStrictPath("scripts/doors/merge-pr.ts")).toBe(true);
    expect(isStrictPath("scripts/doors/merge-pr.test.ts")).toBe(true);
    expect(isStrictPath("scripts/gates/foo.test.ts")).toBe(true);
    expect(isStrictPath(".github/workflows/portable.yml")).toBe(true);
    expect(isStrictPath("prompts/ask-qr-page.v3.md")).toBe(true);
    expect(
      isStrictPath("apps/server/src/agent-service/wakes/wake-order.ts")
    ).toBe(true);
    expect(isStrictPath("apps/server/src/host/http/server.ts")).toBe(true);
    expect(isStrictPath("apps/server/src/host/connector/tools.ts")).toBe(true);
    expect(isStrictPath("scripts/release/release.ts")).toBe(true);
    expect(
      isStrictPath("apps/server/src/agent-service/wakes/wake-order.test.ts")
    ).toBe(false);
    expect(isStrictPath("apps/server/src/host/http/server.test.tsx")).toBe(
      false
    );
    expect(isStrictPath("apps/server/src/host/connector/tools.test.ts")).toBe(
      false
    );
    expect(isStrictPath("prompts/rechecks/ask-qr-page.json")).toBe(false);
    expect(isStrictPath("scripts/release/ota-server.ts")).toBe(false);
    expect(isStrictPath("apps/server/src/core/clip-words.ts")).toBe(false);
  });

  it("admits strict work reviewed by a named independent reviewer", () => {
    for (const who of [
      "Codex gpt-6.3-astra, independent",
      "Claude Opus 5.5, separate session",
      "Claude Opus 5.5, independent of the builder",
      "Codex, did not author this",
      "Opus, same model as the build but a fresh session",
      // The promoter's deterministic formatter autofix (promotion-io.ts) may touch strict files.
      "the formatters themselves (deterministic, no model)",
      "Codex, independent of the builder and the coordinator",
      "Codex, neither builder nor coordinator",
      "Claude Opus 5.5 (spawned by the coordinator, reviewed the diff cold)",
      "Claude Opus 5.5, independent strict review (neither builder nor coordinator)",
      "Claude Opus 5.5, reviewed the builder's diff and the coordinator's notes",
      "Gemini 4 Neon (independent; the coordinator only routed it)",
    ]) {
      expect(
        reviewEvidenceOf(withReviewer(who), HEAD, STRICT_FILES).problems
      ).toStrictEqual([]);
    }
  });
});

describe("strict work refuses a missing or self reviewer", () => {
  it("refuses strict work with no reviewer, a self-review or two reviewers", () => {
    for (const body of [
      withReviewer(),
      withReviewer(""),
      withReviewer("self-review of a bounded fix"),
      withReviewer("the builder"),
      withReviewer("repair coordinator (independent; wrote none of this diff)"),
      withReviewer("none — mechanical fix"),
      withReviewer("n/a"),
      withReviewer("TBD"),
      withReviewer("me"),
      withReviewer("the worker"),
      withReviewer("pending"),
      withReviewer("no one (mechanical)"),
      withReviewer("—"),
      withReviewer("?"),
      withReviewer("the implementer"),
      withReviewer("this session"),
      withReviewer("the same model"),
      withReviewer("skipped"),
      withReviewer("Claude Opus 5.5 (primary), coordinator delta check"),
      withReviewer("Claude Opus 5.5, then the builder re-checked the fix"),
      withReviewer(
        "Codex (independent at abc123); later changes reviewed by the coordinator"
      ),
      withReviewer("Opus 5.5, worker's self-review of the last commit"),
      withReviewer("Opus 5.5, coordinator cleared the delta"),
      reviewOf(`Reviewer: Codex\nReviewer: Claude\n${REVIEWER_PROOF}`),
    ]) {
      expect(
        reviewEvidenceOf(body, HEAD, STRICT_FILES).problems.join("\n")
      ).toContain("need one Reviewer: line naming an independent reviewer");
    }
  });

  it("leaves non-strict work on its focused review alone", () => {
    expect(
      reviewEvidenceOf(withReviewer(), HEAD, [
        "apps/server/src/core/clip-words.ts",
      ]).problems
    ).toStrictEqual([]);
  });
});

describe("post-wait PR precondition re-check", () => {
  const before: PrSnapshot = {
    baseRefName: "main",
    body: "## Focused review\nReviewed head: abcdef123456\nResult: clear\nProof: ok",
    headRefOid: HEAD,
    mergeable: "MERGEABLE",
    state: "OPEN",
    title: "Add static gate auto-dispatch",
  };

  it("passes when PR head and mutable preconditions are unchanged", () => {
    expect(checkPostWaitPrPreconditions(before, { ...before })).toEqual([]);
    expect(
      checkPostWaitPrPreconditions(before, { ...before, mergeable: "UNKNOWN" })
    ).toEqual([]);
  });

  it("refuses if head moved, PR closed/conflicted, body/title changed, or re-fetch failed", () => {
    expect(
      checkPostWaitPrPreconditions(before, { ...before, headRefOid: BASE })[0]
    ).toContain("PR head moved while waiting");
    expect(
      checkPostWaitPrPreconditions(before, { ...before, state: "CLOSED" })[0]
    ).toContain("no longer OPEN");
    expect(
      checkPostWaitPrPreconditions(before, {
        ...before,
        mergeable: "CONFLICTING",
      })[0]
    ).toContain("CONFLICTING");
    expect(
      checkPostWaitPrPreconditions(before, {
        ...before,
        baseRefName: "production",
      })[0]
    ).toContain("base branch changed");
    expect(
      checkPostWaitPrPreconditions(before, {
        ...before,
        body: `${before.body}\n- [P1] blocker`,
      })[0]
    ).toContain("title or body changed");
    expect(checkPostWaitPrPreconditions(before, undefined)[0]).toContain(
      "Could not re-fetch PR state"
    );
  });

  it("rejects --prepare combined with --check-only", () => {
    const res = Bun.spawnSync(
      ["bun", "scripts/doors/merge-pr.ts", "7", "--prepare", "--check-only"],
      { stderr: "pipe", stdout: "pipe" }
    );
    expect(res.exitCode).toBe(2);
    expect(res.stderr.toString()).toContain("--prepare");
  });

  it("restricts static-gate dispatch/wait strictly to --prepare without prior errors", () => {
    expect(isStaticGateReadOnly(true, false)).toBe(false);
    expect(isStaticGateReadOnly(true, true)).toBe(true);
    expect(isStaticGateReadOnly(false, false)).toBe(true);
    expect(isStaticGateReadOnly(false, true)).toBe(true);
  });

  it("reads the locked admitted base from LIFE_PUBLICATION_RECORD only when phase, PR, branch and SHA match", () => {
    const dir = mkdtempSync(join(tmpdir(), "life-merge-rec-"));
    try {
      const recordPath = join(dir, "life-publication.json");
      const freshBase = "2222222222222222222222222222222222222222";
      writeFileSync(
        recordPath,
        JSON.stringify({
          base: freshBase.toUpperCase(),
          branch: "main",
          head: HEAD,
          phase: "preparing",
          target: "42",
        })
      );
      expect(readLockedPublicationBase(recordPath, "42", "main")).toBe(
        freshBase
      );
      expect(
        readLockedPublicationBase(recordPath, "99", "main")
      ).toBeUndefined();
      expect(
        readLockedPublicationBase(recordPath, "42", "production")
      ).toBeUndefined();
      expect(
        readLockedPublicationBase(undefined, "42", "main")
      ).toBeUndefined();
      expect(
        readLockedPublicationBase(join(dir, "missing.json"), "42", "main")
      ).toBeUndefined();

      writeFileSync(
        recordPath,
        JSON.stringify({
          base: freshBase,
          branch: "main",
          head: HEAD,
          phase: "publishing",
          target: "42",
        })
      );
      expect(
        readLockedPublicationBase(recordPath, "42", "main")
      ).toBeUndefined();
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});

describe("REST PR parsing and zero GraphQL calls on merge door", () => {
  const restPr = (overrides: Record<string, unknown> = {}): string =>
    JSON.stringify({
      base: { ref: "main", repo: { full_name: "acme/life" }, sha: BASE },
      body: "Summary",
      draft: false,
      head: { ref: "feat/test", repo: { full_name: "acme/life" }, sha: HEAD },
      html_url: "https://github.com/acme/life/pull/42",
      mergeable: true,
      merged: false,
      number: 42,
      state: "open",
      title: "Test PR",
      user: { login: "alice" },
      ...overrides,
    });

  it("maps REST fields, mergeable states, PR states and cross-repo safety", () => {
    const open = parseRestPrJson(restPr());
    expect(open).toEqual({
      author: { login: "alice" },
      baseRefName: "main",
      body: "Summary",
      headRefName: "feat/test",
      headRefOid: HEAD,
      headRepository: { nameWithOwner: "acme/life" },
      isCrossRepository: false,
      isDraft: false,
      mergeable: "MERGEABLE",
      number: 42,
      state: "OPEN",
      title: "Test PR",
      url: "https://github.com/acme/life/pull/42",
    });

    expect(
      parseRestPrJson(restPr({ merged: true, state: "closed" }))?.state
    ).toBe("MERGED");
    expect(
      parseRestPrJson(restPr({ merged: false, state: "closed" }))?.state
    ).toBe("CLOSED");
    expect(parseRestPrJson(restPr({ mergeable: false }))?.mergeable).toBe(
      "CONFLICTING"
    );
    expect(parseRestPrJson(restPr({ mergeable: null }))?.mergeable).toBe(
      "UNKNOWN"
    );
    expect(parseRestPrJson(restPr({ mergeable: undefined }))?.mergeable).toBe(
      "UNKNOWN"
    );
    expect(parseRestPrJson(restPr({ draft: true }))?.isDraft).toBe(true);
    expect(parseRestPrJson(restPr({ body: null }))?.body).toBe("");
    expect(
      parseRestPrJson(
        restPr({
          head: { ref: "feat", repo: { full_name: "fork/life" }, sha: HEAD },
        })
      )?.isCrossRepository
    ).toBe(true);
    expect(
      parseRestPrJson(restPr({ head: { ref: "feat", repo: null, sha: HEAD } }))
        ?.isCrossRepository
    ).toBe(true);
    expect(parseRestPrJson("not json")).toBeUndefined();
  });

  it("issues zero gh pr view or gh repo view GraphQL calls in merge door sources", () => {
    for (const file of ["merge-pr.ts", "publication.py", "door-helpers.ts"]) {
      const src = readFileSync(join(import.meta.dir, file), "utf8");
      expect(src).not.toMatch(/["']pr["']\s*,\s*["']view["']/u);
      expect(src).not.toMatch(/["']repo["']\s*,\s*["']view["']/u);
    }
  });
});
