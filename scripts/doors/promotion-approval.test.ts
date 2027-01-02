// Unit tests for the promotion approval brief: per-PR review context, non-PR commits, bounded lookups and failure tolerance.
import { describe, expect, it } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import type { ApprovalContextIo } from "./promotion-approval";
import {
  approvalBriefOf,
  approvalScopeOf,
  approve,
} from "./promotion-approval";
import { commandOf } from "./promotion-io";
import type { Rehearsal } from "./promotion-rehearsal-fixture";
import {
  APPROVAL_TOKEN,
  advance,
  CASE_TIMEOUT_MS,
  coordinate,
  finishRun,
  git,
  ioOf,
  landReviewed,
  rehearsalOf,
  step,
  tip,
} from "./promotion-rehearsal-fixture";
import { readState } from "./promotion-state";

const SHA_LENGTH = 40;
const SHORT_SHA_LENGTH = 12;
const NOW_MS = 1000;
const TOKEN = "11111111-2222-3333-4444-555555555555";
const MERGE_COMMIT_SHA = "merge_commit_sha";
const REPOSITORY = "owner/life";
const PR_TIMEOUT_MAX_MS = 8000;
const GIT_TIMEOUT_MAX_MS = 5000;
const REMAINING_TIMEOUT_MS = 4000;
const CLOCK_STEP_SLOW_MS = 16_000;
const CLOCK_STEP_EXHAUST_MS = 5000;
const REAL_TIMEOUT_MS = 50;
const REAL_TIMEOUT_UPPER_MS = 1000;

const shaOf = (hex: string): string => hex.repeat(SHA_LENGTH);
const BASE = shaOf("a");
const CANDIDATE = shaOf("b");

const commitEntryOf = (sha: string, subject: string, files: string[]): string =>
  `\x1e${sha}\x1f${subject}\n\n${files.join("\n")}\n`;

const prPayloadOf = (fields: {
  body: string;
  headSha: string;
  mergeCommitSha?: string;
}): string =>
  JSON.stringify({
    body: fields.body,
    head: { sha: fields.headSha },
    ...(fields.mergeCommitSha === undefined
      ? {}
      : { [MERGE_COMMIT_SHA]: fields.mergeCommitSha }),
  });

const syntheticPrResponses = (
  reviewedCommit: string,
  reviewedHead: string,
  unreviewedCommit: string,
  unreviewedHead: string
): Map<string, string> =>
  new Map<string, string>([
    [
      `repos/${REPOSITORY}/pulls/101`,
      prPayloadOf({
        body: [
          "Summary.",
          "",
          "## Focused review",
          `Reviewed head: ${reviewedHead}`,
          "Result: clear",
          "Reviewer: independent-opus (neither builder nor coordinator)",
          "Proof: focused tests pass.",
        ].join("\n"),
        headSha: reviewedHead,
        mergeCommitSha: reviewedCommit,
      }),
    ],
    [
      `repos/${REPOSITORY}/pulls/103`,
      prPayloadOf({
        body: [
          "## Focused review",
          `Reviewed head: ${unreviewedHead}`,
          "Result: clear",
          "Proof: local test pass.",
        ].join("\n"),
        headSha: unreviewedHead,
        mergeCommitSha: unreviewedCommit,
      }),
    ],
  ]);

interface SyntheticMetadataFixture {
  ghCalls: { args: string[]; timeoutMs?: number }[];
  gitTimeouts: (number | undefined)[];
  io: ApprovalContextIo;
  reviewedHead: string;
  unreviewedHead: string;
}

const syntheticMetadataIo = (): SyntheticMetadataFixture => {
  const reviewedCommit = shaOf("1");
  const reviewedHead = shaOf("2");
  const unreviewedCommit = shaOf("3");
  const unreviewedHead = shaOf("4");
  const logOutput = [
    commitEntryOf(reviewedCommit, "Harden promotion gate (#101)", [
      ".github/workflows/portable.yml",
      "scripts/release/ota-signing.ts",
      "README.md",
    ]),
    commitEntryOf(shaOf("6"), "Update docs only (#102)", ["docs/notes.md"]),
    commitEntryOf(unreviewedCommit, "Adjust gate test (#103)", [
      "scripts/gates/design-decisions.test.ts",
    ]),
    commitEntryOf(shaOf("5"), "Tune release script (#104)", [
      "tools/release-main.sh",
    ]),
  ].join("");
  const responses = syntheticPrResponses(
    reviewedCommit,
    reviewedHead,
    unreviewedCommit,
    unreviewedHead
  );
  const ghCalls: { args: string[]; timeoutMs?: number }[] = [];
  const gitTimeouts: (number | undefined)[] = [];
  const io: ApprovalContextIo = {
    gh: (args: string[], timeoutMs?: number) => {
      ghCalls.push({ args, timeoutMs });
      const stdout = responses.get(args[1] ?? "");
      return stdout === undefined
        ? { code: 1, stderr: "HTTP 502", stdout: "" }
        : { code: 0, stderr: "", stdout };
    },
    git: (_args: string[], _cwd?: string, timeoutMs?: number): string => {
      gitTimeouts.push(timeoutMs);
      return logOutput;
    },
    now: () => NOW_MS,
    repository: REPOSITORY,
  };
  return { ghCalls, gitTimeouts, io, reviewedHead, unreviewedHead };
};

const failureMatrixIo = (): ApprovalContextIo => {
  const logOutput = [
    commitEntryOf(shaOf("1"), "Timeout PR (#201)", ["scripts/gates/check.ts"]),
    commitEntryOf(shaOf("2"), "Throw PR (#202)", ["scripts/gates/check.ts"]),
    commitEntryOf(shaOf("3"), "Bad JSON PR (#203)", ["scripts/gates/check.ts"]),
    commitEntryOf(shaOf("4"), "Spoofed PR (#204)", ["scripts/gates/check.ts"]),
  ].join("");
  return {
    gh: (args: string[]): { code: number; stderr: string; stdout: string } => {
      const path = args[1] ?? "";
      if (path.endsWith("/pulls/201")) {
        // Real Bun.spawnSync timeout (exitCode is null at runtime).
        return commandOf(["sleep", "5"], undefined, undefined, REAL_TIMEOUT_MS);
      }
      if (path.endsWith("/pulls/202")) {
        throw new Error("spawn failed");
      }
      if (path.endsWith("/pulls/203")) {
        return { code: 0, stderr: "", stdout: "{not-json" };
      }
      return {
        code: 0,
        stderr: "",
        stdout: prPayloadOf({
          body: `## Focused review\nReviewed head: ${shaOf("9")}\nReviewer: trusted-reviewer`,
          headSha: shaOf("9"),
          mergeCommitSha: shaOf("f"),
        }),
      };
    },
    git: (): string => logOutput,
    now: () => NOW_MS,
    repository: REPOSITORY,
  };
};

describe("approvalBriefOf: synthetic PR metadata", () => {
  it("lists reviewed and unreviewed verifier PRs as PR body claims, skips non-verifier PRs, and reports failed lookups as missing", () => {
    const { ghCalls, gitTimeouts, io, reviewedHead, unreviewedHead } =
      syntheticMetadataIo();
    const trust = [
      ".github/workflows/portable.yml",
      "scripts/release/ota-signing.ts",
      "scripts/gates/design-decisions.test.ts",
      "tools/release-main.sh",
    ];
    const brief = approvalBriefOf(io, {
      base: BASE,
      candidate: CANDIDATE,
      token: TOKEN,
      trust,
    });

    expect(brief).toContain(
      `Independently review the verifier changes in Life ${BASE}..${CANDIDATE} (production..main): ${trust.join(", ")}.`
    );
    expect(brief).toContain(
      "An independent review whose Reviewed head equals that PR's landed head is evidence you may reuse: spend your time on verifier changes nobody reviewed, though you still own the verdict and may recheck anything."
    );
    expect(brief).toContain(
      `- #101 (landed head ${reviewedHead}; files: .github/workflows/portable.yml, scripts/release/ota-signing.ts): PR body says: Reviewer: independent-opus (neither builder nor coordinator); Reviewed head: ${reviewedHead}`
    );
    expect(brief).not.toContain("README.md");
    expect(brief).toContain(
      `- #103 (landed head ${unreviewedHead}; files: scripts/gates/design-decisions.test.ts): PR body says: Reviewer: none; Reviewed head: ${unreviewedHead}`
    );
    expect(brief).not.toContain("- #104 ");
    expect(brief).toContain(
      "PR review metadata missing (lookup failed): #104."
    );
    expect(brief).not.toContain("#102");
    expect(brief).not.toContain("Verifier changes with no PR:");
    expect(brief).toContain(`${CANDIDATE} <your model and thread> ${TOKEN}`);
    expect(ghCalls.map((c) => c.args[1])).toStrictEqual([
      `repos/${REPOSITORY}/pulls/101`,
      `repos/${REPOSITORY}/pulls/103`,
      `repos/${REPOSITORY}/pulls/104`,
    ]);
    expect(gitTimeouts).toStrictEqual([GIT_TIMEOUT_MAX_MS]);
    for (const call of ghCalls) {
      expect(call.timeoutMs).toBeGreaterThan(0);
      expect(call.timeoutMs).toBeLessThanOrEqual(PR_TIMEOUT_MAX_MS);
    }
  });
});

describe("approvalBriefOf: commits without a PR", () => {
  it("lists short SHAs of non-PR commits touching verifier paths and ignores non-verifier commits", () => {
    const directPush = shaOf("c");
    const foldMerge = shaOf("d");
    const unrelatedPush = shaOf("e");
    let didCallGh = false;
    const io: ApprovalContextIo = {
      gh: () => {
        didCallGh = true;
        return { code: 0, stderr: "", stdout: "{}" };
      },
      git: (): string =>
        [
          commitEntryOf(directPush, "Emergency hook fix", [
            ".githooks/pre-push",
          ]),
          commitEntryOf(unrelatedPush, "Direct docs edit", ["README.md"]),
          commitEntryOf(foldMerge, "Fold production into main", [
            "tools/promote.sh",
          ]),
        ].join(""),
      now: () => NOW_MS,
      repository: REPOSITORY,
    };

    const brief = approvalBriefOf(io, {
      base: BASE,
      candidate: CANDIDATE,
      token: TOKEN,
      trust: [".githooks/pre-push", "tools/promote.sh"],
    });

    expect(didCallGh).toBe(false);
    expect(brief).not.toContain("PRs touching verifier paths:");
    expect(brief).toContain(
      `Verifier changes with no PR: ${directPush.slice(0, SHORT_SHA_LENGTH)}, ${foldMerge.slice(0, SHORT_SHA_LENGTH)}.`
    );
    expect(brief).not.toContain(unrelatedPush.slice(0, SHORT_SHA_LENGTH));
    expect(brief).toContain(TOKEN);
  });
});

describe("approvalBriefOf: gh lookup failures", () => {
  it("handles real timeouts, throws, bad JSON, and merge_commit_sha mismatches without failing the brief", () => {
    const started = performance.now();
    const brief = approvalBriefOf(failureMatrixIo(), {
      base: BASE,
      candidate: CANDIDATE,
      token: TOKEN,
      trust: ["scripts/gates/check.ts"],
    });

    expect(performance.now() - started).toBeLessThan(REAL_TIMEOUT_UPPER_MS);
    expect(brief).not.toContain("PRs touching verifier paths:");
    expect(brief).not.toContain("trusted-reviewer");
    expect(brief).toContain(
      "PR review metadata missing (lookup failed): #201, #202, #203, #204."
    );
    expect(brief).toContain(TOKEN);
  });
});

describe("approvalBriefOf: git log fallback", () => {
  it("still sends the brief when git log fails or times out", () => {
    let didCallGh = false;
    const io: ApprovalContextIo = {
      gh: () => {
        didCallGh = true;
        return { code: 0, stderr: "", stdout: "{}" };
      },
      git: (): string => {
        throw new Error("git log timed out");
      },
      now: () => NOW_MS,
      repository: REPOSITORY,
    };

    const brief = approvalBriefOf(io, {
      base: BASE,
      candidate: CANDIDATE,
      token: TOKEN,
      trust: ["scripts/gates/check-scope.ts"],
    });

    expect(didCallGh).toBe(false);
    expect(brief).toContain(
      "PR review metadata missing (commit log lookup failed)."
    );
    expect(brief).toContain(TOKEN);
  });
});

describe("approvalBriefOf: empty repository fallback", () => {
  it("skips gh calls when repository name is empty while keeping non-PR commits and missing PRs", () => {
    const directPush = shaOf("c");
    let didCallGh = false;
    const io: ApprovalContextIo = {
      gh: () => {
        didCallGh = true;
        return { code: 0, stderr: "", stdout: "{}" };
      },
      git: (): string =>
        [
          commitEntryOf(shaOf("1"), "No repo (#501)", [
            "scripts/gates/check-scope.ts",
          ]),
          commitEntryOf(directPush, "Direct verifier push", [
            "scripts/gates/check-scope.ts",
          ]),
        ].join(""),
      now: () => NOW_MS,
      repository: "",
    };

    const brief = approvalBriefOf(io, {
      base: BASE,
      candidate: CANDIDATE,
      token: TOKEN,
      trust: ["scripts/gates/check-scope.ts"],
    });

    expect(didCallGh).toBe(false);
    expect(brief).toContain(
      `Verifier changes with no PR: ${directPush.slice(0, SHORT_SHA_LENGTH)}.`
    );
    expect(brief).toContain(
      "PR review metadata missing (lookup failed): #501."
    );
  });
});

describe("approvalBriefOf: lookup budget", () => {
  it("bounds total lookup wait, clamps per-call timeouts, and skips remaining PRs once budget is spent", () => {
    const commit1 = shaOf("1");
    const commit2 = shaOf("2");
    const head1 = shaOf("a");
    const head2 = shaOf("b");
    const logOutput = [
      commitEntryOf(commit1, "First (#301)", ["scripts/gates/a.ts"]),
      commitEntryOf(commit2, "Second (#302)", ["scripts/gates/b.ts"]),
      commitEntryOf(shaOf("3"), "Third (#303)", ["scripts/gates/c.ts"]),
    ].join("");
    let clockMs = NOW_MS;
    const queried: { path: string; timeoutMs?: number }[] = [];
    const io: ApprovalContextIo = {
      gh: (args: string[], timeoutMs?: number) => {
        const path = args[1] ?? "";
        queried.push({ path, timeoutMs });
        const isFirst = path.endsWith("/pulls/301");
        clockMs += isFirst ? CLOCK_STEP_SLOW_MS : CLOCK_STEP_EXHAUST_MS;
        const head = isFirst ? head1 : head2;
        return {
          code: 0,
          stderr: "",
          stdout: prPayloadOf({
            body: `## Focused review\nReviewed head: ${head}\nReviewer: reviewer-${isFirst ? "one" : "two"}`,
            headSha: head,
            mergeCommitSha: isFirst ? commit1 : commit2,
          }),
        };
      },
      git: (): string => logOutput,
      now: () => clockMs,
      repository: REPOSITORY,
    };

    const brief = approvalBriefOf(io, {
      base: BASE,
      candidate: CANDIDATE,
      token: TOKEN,
      trust: ["scripts/gates/a.ts", "scripts/gates/b.ts", "scripts/gates/c.ts"],
    });

    expect(queried).toStrictEqual([
      { path: `repos/${REPOSITORY}/pulls/301`, timeoutMs: PR_TIMEOUT_MAX_MS },
      {
        path: `repos/${REPOSITORY}/pulls/302`,
        timeoutMs: REMAINING_TIMEOUT_MS,
      },
    ]);
    expect(brief).toContain("- #301 ");
    expect(brief).toContain("- #302 ");
    expect(brief).not.toContain("- #303 ");
    expect(brief).toContain(
      "PR review metadata missing (lookup failed): #303."
    );
  });
});

describe("approvalBriefOf: markdown section parsing", () => {
  it("ignores Reviewer and Reviewed head lines outside ## Focused review or inside fenced code blocks", () => {
    const commit = shaOf("7");
    const head = shaOf("8");
    const io: ApprovalContextIo = {
      gh: () => ({
        code: 0,
        stderr: "",
        stdout: prPayloadOf({
          body: [
            "Reviewer: spoofed-outside",
            `Reviewed head: ${shaOf("0")}`,
            "",
            "## Focused review",
            "```md",
            "Reviewer: spoofed-in-fence",
            `Reviewed head: ${shaOf("f")}`,
            "```",
            `Reviewed head: ${head}`,
            "Result: clear",
            "Proof: clean.",
          ].join("\n"),
          headSha: head,
          mergeCommitSha: commit,
        }),
      }),
      git: (): string =>
        commitEntryOf(commit, "Fenced body (#401)", [
          "scripts/gates/check-scope.ts",
        ]),
      now: () => NOW_MS,
      repository: REPOSITORY,
    };

    const brief = approvalBriefOf(io, {
      base: BASE,
      candidate: CANDIDATE,
      token: TOKEN,
      trust: ["scripts/gates/check-scope.ts"],
    });

    expect(brief).toContain(
      `- #401 (landed head ${head}; files: scripts/gates/check-scope.ts): PR body says: Reviewer: none; Reviewed head: ${head}`
    );
    expect(brief).not.toContain("spoofed");
  });
});

const first = "scripts/gates/first.ts";
const second = "tools/second.sh";
const answer = (
  r: Rehearsal,
  candidate: string
): Parameters<typeof approve>[1] => ({
  candidate,
  reviewer: "independent",
  note: "clear",
  token: APPROVAL_TOKEN.exec(r.agents.at(-1) ?? "")?.groups?.token ?? "",
});

const approvedFailure = async (r: Rehearsal): Promise<string> => {
  await landReviewed(r, first, "first");
  const candidate = await landReviewed(r, second, "second");
  advance(r);
  await step(r);
  await approve(r.common, answer(r, candidate));
  await step(r);
  finishRun(r, "failure", "Server & script tests (Linux)");
  await step(r);
  return candidate;
};

const repairWith = async (r: Rehearsal, file: string): Promise<string> => {
  const fix = await landReviewed(r, file, "changed");
  await coordinate(r, "repair", "repaired", [
    { id: "server", status: "fixed", landed: [fix] },
  ]);
  return fix;
};

describe("incremental verifier approval", () => {
  it(
    "reuses a failed candidate after restart for a non-verifier repair",
    async () => {
      await using r = await rehearsalOf();
      const prior = await approvedFailure(r);
      const fix = await repairWith(r, "README.md");
      expect((await readState(r.common)).approved?.candidate).toBe(prior);
      expect(await step(r)).toMatchObject({ phase: "hosted", candidate: fix });
      expect(r.agents.filter((a) => a.includes("\n[approve]\n"))).toHaveLength(
        1
      );
    },
    CASE_TIMEOUT_MS
  );
  it(
    "keeps unchanged files visible and requires a fresh approval for an edited verifier",
    async () => {
      await using r = await rehearsalOf();
      const prior = await approvedFailure(r);
      const fix = await repairWith(r, second);
      expect((await step(r)).phase).toBe("approval");
      const brief = r.agents.at(-1);
      expect(brief).toContain(`${first} (already approved at ${prior})`);
      expect(brief).toContain(
        `${prior}..${fix} (including any reversions): ${second}.`
      );
      await approve(r.common, answer(r, fix));
      expect((await step(r)).phase).toBe("hosted");
    },
    CASE_TIMEOUT_MS
  );
  it(
    "withdraws a narrow request if its earlier receipt disappears",
    async () => {
      await using r = await rehearsalOf();
      await approvedFailure(r);
      const fix = await repairWith(r, second);
      const narrow = await step(r);
      await rm(join(r.common, "life-promotion-approvals.jsonl"));
      await expect(approve(r.common, answer(r, fix))).rejects.toThrow(
        "Missing prior"
      );
      const full = await step(r);
      expect(full.phase).toBe("approval");
      expect(full.approval?.tokenHash).not.toBe(narrow.approval?.tokenHash);
      expect(r.agents.at(-1)).toContain(
        `(production..main): ${first}, ${second}.`
      );
    },
    CASE_TIMEOUT_MS
  );
});

describe("verifier range boundaries", () => {
  it(
    "requires full review for a sibling, second parent or moved production",
    async () => {
      await using r = await rehearsalOf();
      const prior = await approvedFailure(r);
      const state = await readState(r.common);
      const base = tip(r, "production");
      const tree = git(r.trusted, "rev-parse", `${prior}^{tree}`);
      const commit = (...parents: string[]): string =>
        git(
          r.trusted,
          "commit-tree",
          tree,
          "-m",
          "fixture",
          ...parents.flatMap((parent) => ["-p", parent])
        );
      const other = commit(base);
      const merge = commit(other, prior);
      const scopeFor = (
        candidate: string
      ): ReturnType<typeof approvalScopeOf> =>
        approvalScopeOf(ioOf(r), { ...state, candidate });
      expect(await scopeFor(other)).toStrictEqual({ trust: [first, second] });
      expect(await scopeFor(merge)).toStrictEqual({ trust: [first, second] });
      const moved = git(r.trusted, "rev-parse", `${prior}^`);
      expect(
        await approvalScopeOf(ioOf(r), {
          ...state,
          base: moved,
          candidate: commit(prior),
        })
      ).toStrictEqual({ trust: [second] });
      const revert = git(
        r.trusted,
        "commit-tree",
        `${moved}^{tree}`,
        "-p",
        prior,
        "-m",
        "remove second"
      );
      expect(
        await approvalScopeOf(ioOf(r), { ...state, candidate: revert })
      ).toStrictEqual({ prior, covered: [first], trust: [second] });
    },
    CASE_TIMEOUT_MS
  );
});

describe("approval wait timeout and relaunch", () => {
  it(
    "waits before 10 min, relaunches at 10 min, rejects stale tokens across replacements, escalates after 3rd timeout, and retries failed launches immediately",
    async () => {
      await using r = await rehearsalOf();
      await landReviewed(r, first, "first");
      advance(r);

      // Failed launch retries immediately on the next step without waiting 10 min.
      r.agentFailures = 1;
      const failedLaunch = await step(r);
      expect(failedLaunch.phase).toBe("approval");
      expect(failedLaunch.approval?.thread).toContain("failed:");
      expect(failedLaunch.approval?.launches).toBe(1);

      const launched = await step(r);
      expect(launched.phase).toBe("approval");
      expect(launched.approval?.launches).toBe(2);
      const firstToken =
        APPROVAL_TOKEN.exec(r.agents.at(-1) ?? "")?.groups?.token ?? "";

      // Fresh rehearsal for clean 3-launch timeout flow (9 min wait, 10 min relaunch, stale tokens rejected across both replacements, 3rd timeout escalates).
      await using r2 = await rehearsalOf();
      const cand2 = await landReviewed(r2, first, "first");
      advance(r2);
      const firstReq = await step(r2);
      expect(firstReq.phase).toBe("approval");
      expect(firstReq.approval?.launches).toBe(1);
      const token1 =
        APPROVAL_TOKEN.exec(r2.agents.at(-1) ?? "")?.groups?.token ?? "";

      // At 9 minutes: still waiting, no relaunch.
      advance(r2, 9);
      const stillWaiting = await step(r2);
      expect(stillWaiting.approval?.launches).toBe(1);
      expect(r2.agents).toHaveLength(1);

      // At 10 minutes: relaunches with a fresh token (launch 2).
      advance(r2, 1);
      const relaunched2 = await step(r2);
      expect(relaunched2.phase).toBe("approval");
      expect(relaunched2.approval?.launches).toBe(2);
      expect(r2.agents).toHaveLength(2);
      const token2 =
        APPROVAL_TOKEN.exec(r2.agents.at(-1) ?? "")?.groups?.token ?? "";

      // Stale token from launch 1 is rejected after launch 2.
      await expect(
        approve(r2.common, {
          candidate: cand2,
          note: "late 1",
          reviewer: "astra",
          token: token1,
        })
      ).rejects.toThrow("token was not issued");

      // At 10 more minutes: relaunches a 3rd time (launch 3).
      advance(r2, 10);
      const relaunched3 = await step(r2);
      expect(relaunched3.phase).toBe("approval");
      expect(relaunched3.approval?.launches).toBe(3);
      expect(r2.agents).toHaveLength(3);

      // Stale tokens from both launch 1 and launch 2 are rejected after launch 3.
      await expect(
        approve(r2.common, {
          candidate: cand2,
          note: "late 2",
          reviewer: "astra",
          token: token2,
        })
      ).rejects.toThrow("token was not issued");

      // After another 10 minutes with no answer: escalates.
      advance(r2, 10);
      const escalated = await step(r2);
      expect(escalated.phase).toBe("escalated");
      expect(escalated.note).toContain("no independent approval");
      expect(firstToken).not.toBe("");
    },
    CASE_TIMEOUT_MS
  );
});

describe("TRUST_BOUNDARY Android release scripts (#5191)", () => {
  it("treats apps/android/release/** changes as verifier trust-boundary paths", async () => {
    const scope = await approvalScopeOf(
      {
        agent: () => Promise.resolve(""),
        autofix: () => Promise.resolve({ landed: "", patch: "" }),
        common: "/nonexistent",
        gh: () => ({ code: 0, stderr: "", stdout: "" }),
        git: () =>
          [
            "apps/android/release/sign.sh",
            "apps/android/release/check.sh",
            "apps/android/release/signer.sha256",
            "scripts/shared/diff-hunks.ts",
            "apps/android/app/src/main/kotlin/Other.kt",
          ].join("\0"),
        gitOk: () => false,
        hasSwiftMac: false,
        localCheck: () => Promise.resolve({ isPassed: true, log: "" }),
        log: () => Promise.resolve(),
        mail: () => Promise.resolve(true),
        now: () => NOW_MS,
        publication: () => Promise.resolve({ code: 0, out: "" }),
        pushed: () => new Set<string>(),
        repository: REPOSITORY,
      },
      { base: BASE, candidate: CANDIDATE, phase: "idle" }
    );
    expect(scope.trust).toEqual([
      "apps/android/release/sign.sh",
      "apps/android/release/check.sh",
      "apps/android/release/signer.sha256",
      "scripts/shared/diff-hunks.ts",
    ]);
  });
});
