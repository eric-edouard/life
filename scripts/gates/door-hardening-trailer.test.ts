import { describe, expect, it } from "bun:test";
import type { MergeTarget } from "../doors/merge-pr";
import { mergeAndVerifyPullRequest } from "../doors/merge-pr";
import { doorMergeMessageOf } from "../doors/merge-trace";
import { isDoorMerge, makeCommandHarness } from "./door-hardening-fixture.test";
import { mergedTreeOf } from "./retiring";

const PR_NUM = 7;
const TIMEOUT_MS = 30_000;
const TRAILER_PATTERN =
  /^commit_message=Merged-through-door: [0-9a-f]{40} (?:[0-9a-f]{40}|none)$/u;
const GIT_AUTHOR = [
  "-c",
  "user.name=Test",
  "-c",
  "user.email=test@example.invalid",
  "-c",
  "commit.gpgsign=false",
];

interface ExecRes {
  code: number;
  stderr: string;
  stdout: string;
}

const okJson = (raw: string): ExecRes => ({ code: 0, stderr: "", stdout: raw });
const prMergedJson = (sha: string): string =>
  `{"merge_commit_sha":"${sha}","merged":true,"state":"closed"}`;

const cliHarness = makeCommandHarness();
type HarnessFixture = ReturnType<typeof cliHarness>;
const withFixture = (fn: (f: HarnessFixture) => void): void => {
  const f = cliHarness();
  try {
    fn(f);
  } finally {
    f.cleanup();
  }
};

const commitTree = (
  repo: HarnessFixture,
  opts: {
    body?: string;
    parents: string[];
    subject: string;
    tree: string;
    updateRef?: string;
  }
): string => {
  const parents = opts.parents.flatMap((p: string): string[] => ["-p", p]);
  const msg =
    opts.body !== undefined && opts.body.length > 0
      ? ["-m", opts.subject, "-m", opts.body]
      : ["-m", opts.subject];
  const sha = repo.git(
    ...GIT_AUTHOR,
    "commit-tree",
    opts.tree,
    ...parents,
    ...msg
  );
  if (opts.updateRef !== undefined) {
    repo.git("update-ref", opts.updateRef, sha);
  }
  return sha;
};

const targetOf = (
  f: HarnessFixture,
  overrides: Partial<MergeTarget> = {}
): { baseTree: string; passedTree: string; target: MergeTarget } => {
  const baseTree = f.git("rev-parse", `${f.base}^{tree}`);
  const passedTree = f.git("rev-parse", `${f.head}^{tree}`);
  return {
    baseTree,
    passedTree,
    target: {
      admittedBaseOid: f.base,
      baseRefName: "main",
      cwd: f.dir,
      expectedTree: passedTree,
      headRefOid: f.head,
      label: "https://github.com/example/repo/pull/7",
      number: PR_NUM,
      passedTree,
      repository: "example/repo",
      title: "Update code",
      ...overrides,
    },
  };
};

const runLost = (
  target: MergeTarget,
  prReply: ExecRes,
  mergeRes: ExecRes = {
    code: 1,
    stderr: "HTTP 429 Too Many Requests",
    stdout: "",
  }
): { out: ReturnType<typeof mergeAndVerifyPullRequest>; putCalls: number } => {
  let putCalls = 0;
  const out = mergeAndVerifyPullRequest(target, {
    execMerge: (): ExecRes => {
      putCalls += 1;
      return mergeRes;
    },
    execReadPr: (): ExecRes => prReply,
  });
  return { out, putCalls };
};

const runNormal = (
  target: MergeTarget,
  squashSha: string
): ReturnType<typeof mergeAndVerifyPullRequest> =>
  mergeAndVerifyPullRequest(target, {
    execMerge: (): ExecRes =>
      okJson(JSON.stringify({ merged: true, sha: squashSha })),
  });

describe("merge authorization", (): void => {
  // Regression case: door-merge-trailer
  it(
    "records the reviewed head in the merge trailer without telemetry",
    async (): Promise<void> => {
      const f = cliHarness();
      try {
        expect((await f.run("merge-pr.ts", ["7"])).exitCode).toBe(0);
        const call = f.calls().find(isDoorMerge) ?? [];
        expect(call).toContain(`sha=${f.head}`);
        const msg = call.find((a: string): boolean =>
          a.startsWith("commit_message=")
        );
        expect(msg).toMatch(TRAILER_PATTERN);
        expect(msg).toContain(f.head);
        expect(
          f
            .calls()
            .some((args: string[]): boolean =>
              args.some((arg: string): boolean => arg.includes("log.ts"))
            )
        ).toBe(false);
      } finally {
        f.cleanup();
      }
    },
    TIMEOUT_MS
  );
});

describe("post-merge squash success and base race", (): void => {
  it("verifies remote squash on normal and lost-response paths after main advances", (): void => {
    withFixture((f: HarnessFixture): void => {
      const { passedTree, target } = targetOf(f);
      const squash = commitTree(f, {
        body: doorMergeMessageOf(f.head, passedTree),
        parents: [f.base],
        subject: "Update code (#7)",
        tree: passedTree,
        updateRef: "refs/heads/main",
      });
      commitTree(f, {
        parents: [squash],
        subject: "Later commit on main",
        tree: passedTree,
        updateRef: "refs/heads/main",
      });
      expect(runNormal(target, squash).exitCode).toBe(0);
      const lost = runLost(target, okJson(prMergedJson(squash)));
      expect(lost.putCalls).toBe(1);
      expect(lost.out.exitCode).toBe(0);
      expect(lost.out.isReconciled).toBe(true);
    });
  });

  it("fails closed on outside base race wrong first parent and wrong tested tree", (): void => {
    withFixture((f: HarnessFixture): void => {
      const { baseTree, passedTree, target } = targetOf(f);
      const outside = commitTree(f, {
        parents: [f.base],
        subject: "Outside push",
        tree: baseTree,
      });
      const raced = commitTree(f, {
        body: doorMergeMessageOf(f.head, passedTree),
        parents: [outside],
        subject: "Update code (#7)",
        tree: baseTree,
        updateRef: "refs/heads/main",
      });
      const res = runNormal(target, raced);
      expect(res.exitCode).toBe(1);
      expect(res.stderr).toContain("first parent");
      expect(res.stderr).toContain("admitted base");
      expect(res.stderr).toContain("tested tree");
      expect(res.stderr).toContain("Stop publication. Do not blindly retry");
    });
  });
});

describe("post-merge mismatch and reachability failures", (): void => {
  it("fails closed on merge commit, missing trailer, wrong subject, or prod none trailer", (): void => {
    withFixture((f: HarnessFixture): void => {
      const { passedTree, target } = targetOf(f);
      const uiMerge = commitTree(f, {
        parents: [f.base, f.head],
        subject: "Merge pull request #7",
        tree: passedTree,
        updateRef: "refs/heads/main",
      });
      const ui = runLost(target, okJson(prMergedJson(uiMerge)));
      expect(ui.putCalls).toBe(1);
      expect(ui.out.exitCode).toBe(1);
      expect(ui.out.stderr).toContain("2 parents");
      expect(ui.out.stderr).toContain("lacks (#7)");
      expect(ui.out.stderr).toContain("trace trailer mismatch");
      const prodNone = commitTree(f, {
        body: `Merged-through-door: ${f.head} none`,
        parents: [f.base],
        subject: "Update code (#7)",
        tree: passedTree,
        updateRef: "refs/heads/main",
      });
      expect(runNormal(target, prodNone).stderr).toContain("trace trailer");
    });
  });

  it("fails closed when remote squash is unreachable from remote base", (): void => {
    withFixture((f: HarnessFixture): void => {
      const { passedTree, target } = targetOf(f);
      const orphan = commitTree(f, {
        body: doorMergeMessageOf(f.head, passedTree),
        parents: [f.base],
        subject: "Update code (#7)",
        tree: passedTree,
      });
      const { out, putCalls } = runLost(target, okJson(prMergedJson(orphan)));
      expect(putCalls).toBe(1);
      expect(out.exitCode).toBe(1);
      expect(out.stderr).toContain("not reachable from origin/main");
      expect(out.stderr).toContain("Stop publication");
    });
  });
});

describe("post-merge unresolved state and non-production fast path", (): void => {
  it("fails closed on unresolved, unmerged, or missing-sha PR state with zero retries", (): void => {
    withFixture((f: HarnessFixture): void => {
      const { target } = targetOf(f);
      const unresolved = runLost(target, {
        code: 1,
        stderr: "HTTP 503",
        stdout: "",
      });
      expect([unresolved.putCalls, unresolved.out.exitCode]).toStrictEqual([
        1, 1,
      ]);
      expect(unresolved.out.stderr).toContain("Unresolved post-merge state");
      const unmerged = runLost(
        target,
        okJson('{"merged":false,"state":"open"}'),
        okJson('{"merged":false}')
      );
      expect(unmerged.out.exitCode).toBe(1);
      expect(unmerged.out.stderr).toContain("did not land");
      const noSha = runLost(target, okJson('{"merged":true,"state":"closed"}'));
      expect(noSha.out.exitCode).toBe(1);
      expect(noSha.out.stderr).toContain("without valid merge_commit_sha");
    });
  });

  it("preserves non-production fast path without tested tree while checking base and trailer", (): void => {
    withFixture((f: HarnessFixture): void => {
      const { baseTree } = targetOf(f);
      const movedBase = commitTree(f, {
        parents: [f.base],
        subject: "Moved main",
        tree: baseTree,
      });
      const mergedTree = mergedTreeOf(movedBase, f.head, f.dir);
      const { target } = targetOf(f, {
        admittedBaseOid: movedBase,
        expectedTree: mergedTree,
        passedTree: undefined,
      });
      const squash = commitTree(f, {
        body: `Merged-through-door: ${f.head} none`,
        parents: [movedBase],
        subject: "Update code (#7)",
        tree: mergedTree,
        updateRef: "refs/heads/main",
      });
      expect(runNormal(target, squash).exitCode).toBe(0);
      expect(runLost(target, okJson(prMergedJson(squash))).out.exitCode).toBe(
        0
      );
      const noTrailer = commitTree(f, {
        parents: [movedBase],
        subject: "Update code (#7)",
        tree: mergedTree,
        updateRef: "refs/heads/main",
      });
      expect(runNormal(target, noTrailer).stderr).toContain("trailer");
    });
  });
});
