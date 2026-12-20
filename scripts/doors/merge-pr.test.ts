import { describe, expect, it, test } from "bun:test";

import { checkRetiringMerge } from "../gates/retiring";
import { LINT_COMMAND } from "../gates/ts-static";
import { execGhWithRetry, isRateLimitError } from "./door-helpers";
import type { PrMergeInput } from "./merge-pr";
import {
  checkPrForMerge,
  isOpenIssueJson,
  isStrictPath,
  mergeArgs,
  reportTouchedLint,
  reviewEvidenceOf,
  touchedLintLinesOf,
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
  expect(check("## Focused review\nResult: blocked").join()).toContain(
    "blocking"
  );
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
    { stderr: "pipe", stdout: "pipe" }
  );
  expect(res.exitCode).toBe(2);
  expect(res.stderr.toString()).toContain("--check-only");
});

test("open blockers count anywhere outside examples", () => {
  expect(check("## Follow-ups\n- [P1] broken").join()).toContain("blocking");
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
      (_args, side) => ({
        matches: Array.from(
          { length: side === "base" ? 5 : (JSON.parse(head)[0]?.max ?? 0) },
          () => "hit"
        ),
      }),
      ALL_OPEN
    ).errors;
  expect(retiring(mk(3))).toEqual([]);
  // A raised max is scripts/gates/baselines.ts's (baselines.test.ts).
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
      expectedTree: BASE,
      headRefOid: HEAD,
      label: "pr",
      number: PR_NUMBER,
      passedTree: BASE,
      proof: `Proof: ${media("x.png")}\nReviewed-landing: forged`,
      repository: "owner/life",
      title: "Change",
    }).join("\n");
    expect(args).toContain(`Shown-outcome: #${PR_NUMBER} Focused review`);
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
    expect(isStrictPath(".github/workflows/portable.yml")).toBe(true);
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

const MAX_TOUCHED_LINT_FILES = 40;
const OVER_MAX_TOUCHED_LINT_FILES = 41;
const TOUCHED_LINT_TIMEOUT_MS = 90_000;
const REAL_STALE_STDERR_LINE =
  "error: There are suppressions left that do not occur anymore. To resolve this, re-run the command with `--prune-suppressions` to remove unused suppressions. To ignore unused suppressions, use `--pass-on-unpruned-suppressions`.";

describe("touched-file lint advisory", () => {
  it("lists real stderr stale suppressions (exit 2) and prune command without blocking", () => {
    let receivedCmd: string[] = [];
    let receivedTimeout = 0;
    const chunks: string[] = [];
    const existing = new Set([
      "apps/server/src/a.ts",
      "apps/design/src/b.tsx",
      "scripts/c.mjs",
      "scripts/d.jsx",
    ]);
    reportTouchedLint(
      [
        "README.md",
        "apps/ios/App.swift",
        "apps/server/src/deleted.ts",
        "apps/server/src/a.ts",
        "apps/server/src/a.ts",
        "apps/design/src/b.tsx",
        "scripts/c.mjs",
        "scripts/d.jsx",
      ],
      HEAD,
      {
        checkCheckout: () => {
          // Synthetic clean PR head.
        },
        fileExists: (file) => existing.has(file),
        runLint: (cmd, opts) => {
          receivedCmd = cmd;
          receivedTimeout = opts.timeout;
          return {
            code: 2,
            stderr: `✓ No problems in 4 files [12ms]\n${REAL_STALE_STDERR_LINE}\n`,
            stdout: "",
          };
        },
      },
      (chunk) => {
        chunks.push(chunk);
      }
    );
    expect(receivedCmd).toStrictEqual([
      ...LINT_COMMAND,
      "--",
      "apps/server/src/a.ts",
      "apps/design/src/b.tsx",
      "scripts/c.mjs",
      "scripts/d.jsx",
    ]);
    expect(receivedTimeout).toBe(TOUCHED_LINT_TIMEOUT_MS);
    expect(chunks).toStrictEqual([
      `listed: ${REAL_STALE_STDERR_LINE}\n`,
      `listed: prune stale suppressions: ${[...LINT_COMMAND, "--prune-suppressions", "apps/server/src/a.ts", "apps/design/src/b.tsx", "scripts/c.mjs", "scripts/d.jsx"].join(" ")}\n`,
    ]);
    expect(check("")).toStrictEqual([]);
  });

  it("lists blocking Error/ findings and stdout stale suppressions, omits prune when none are stale, and stays quiet on clean or ignored-only runs", () => {
    const blockingOnly = touchedLintLinesOf(["apps/server/src/a.ts"], {
      fileExists: () => true,
      runLint: () => ({
        code: 1,
        stderr: "",
        stdout: [
          "apps/server/src/a.ts:1:1: Warning ignored [Warning/eslint(complexity)]",
          "apps/server/src/a.ts:2:1: Expected === and instead saw == [Error/eslint(eqeqeq)]",
          "",
          "2 problems",
        ].join("\n"),
      }),
    });
    expect(blockingOnly).toStrictEqual([
      "apps/server/src/a.ts:2:1: Expected === and instead saw == [Error/eslint(eqeqeq)]",
    ]);
    const stdoutStale = touchedLintLinesOf(["apps/server/src/a.ts"], {
      fileExists: () => true,
      runLint: () => ({
        code: 1,
        stderr: "",
        stdout: [
          "apps/server/src/a.ts:1:1: Warning ignored [Warning/eslint(complexity)]",
          ":0:0: There are suppressions that do not occur anymore. [Error]",
          "",
          "2 problems",
        ].join("\n"),
      }),
    });
    expect(stdoutStale).toStrictEqual([
      ":0:0: There are suppressions that do not occur anymore. [Error]",
      `prune stale suppressions: ${[...LINT_COMMAND, "--prune-suppressions", "apps/server/src/a.ts"].join(" ")}`,
    ]);
    expect(
      touchedLintLinesOf(["apps/server/src/a.ts"], {
        fileExists: () => true,
        runLint: () => ({ code: 0, stderr: "", stdout: "0 problems" }),
      })
    ).toStrictEqual([]);
    expect(
      touchedLintLinesOf(["apps/voice-server/src/voices/plotly-4.0.0.min.js"], {
        fileExists: () => true,
        runLint: () => ({
          code: 1,
          stderr: "",
          stdout:
            "No files found to lint. Please check your paths and ignore patterns.\n",
        }),
      })
    ).toStrictEqual([]);
  });

  it("skips cleanly on too many files, timeout, crash (picking stderr error: line), wrong checkout or no JS/TS files", () => {
    let calls = 0;
    const countCall = () => {
      calls += 1;
      return { code: 0, stderr: "", stdout: "" };
    };
    const many = Array.from(
      { length: OVER_MAX_TOUCHED_LINT_FILES },
      (_, i) => `apps/server/src/f${String(i)}.ts`
    );
    expect(
      touchedLintLinesOf(many, { fileExists: () => true, runLint: countCall })
    ).toStrictEqual([
      `touched-file lint skipped (${String(OVER_MAX_TOUCHED_LINT_FILES)} files, limit ${String(MAX_TOUCHED_LINT_FILES)})`,
    ]);
    expect(
      touchedLintLinesOf(["apps/server/src/a.ts"], {
        checkCheckout: () => `working tree is not PR head ${SHORT_HEAD}`,
        fileExists: () => true,
        runLint: countCall,
      })
    ).toStrictEqual([
      `touched-file lint skipped (working tree is not PR head ${SHORT_HEAD})`,
    ]);
    expect(
      touchedLintLinesOf(["README.md", "apps/ios/App.swift"], {
        fileExists: () => true,
        runLint: countCall,
      })
    ).toStrictEqual([]);
    expect(calls).toBe(0);

    expect(
      touchedLintLinesOf(["apps/server/src/a.ts"], {
        fileExists: () => true,
        runLint: () => ({
          code: 128,
          killed: "SIGTERM",
          stderr: "",
          stdout: "",
        }),
      })
    ).toStrictEqual(["touched-file lint skipped (exceeded 90s)"]);
    expect(
      touchedLintLinesOf(["apps/server/src/a.ts"], {
        fileExists: () => true,
        runLint: () => ({
          code: 2,
          stderr:
            "✓ No problems in 1 file [2ms]\nerror: The suppressions file does not exist.\n",
          stdout: "",
        }),
      })
    ).toStrictEqual([
      "touched-file lint skipped (lint exited 2: error: The suppressions file does not exist.)",
    ]);
    expect(
      touchedLintLinesOf(["apps/server/src/a.ts"], {
        fileExists: () => true,
        runLint: () => {
          throw new Error("bun ENOENT");
        },
      })
    ).toStrictEqual(["touched-file lint skipped (bun ENOENT)"]);

    const prevRecord = process.env.LIFE_PUBLICATION_RECORD;
    process.env.LIFE_PUBLICATION_RECORD = "/tmp/synthetic-record.json";
    try {
      const lockedChunks: string[] = [];
      reportTouchedLint(
        ["apps/server/src/a.ts"],
        HEAD,
        {
          checkCheckout: () => {
            // Synthetic clean PR head.
          },
          fileExists: () => true,
          runLint: countCall,
        },
        (chunk) => {
          lockedChunks.push(chunk);
        }
      );
      expect(lockedChunks).toStrictEqual([]);
      expect(calls).toBe(0);
    } finally {
      if (prevRecord === undefined) {
        delete process.env.LIFE_PUBLICATION_RECORD;
      } else {
        process.env.LIFE_PUBLICATION_RECORD = prevRecord;
      }
    }
  });
});
