import { describe, expect, it } from "bun:test";

import type { MergeTarget } from "../doors/merge-pr";
import {
  MERGE_REFUSED_EXIT,
  mergeArgs,
  mergeAndVerifyPullRequest,
} from "../doors/merge-pr";
import {
  doorMergeMessageOf,
  reviewedLandingMessageOf,
} from "../doors/merge-trace";
import { makeCommandHarness } from "./door-hardening-fixture.test";
import { mergedTreeOf } from "./retiring";

const PR_NUM = 7;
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
      baseRefName: "production",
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

describe("post-merge squash success and base race", (): void => {
  it("verifies remote squash on normal and lost-response paths after main advances", (): void => {
    withFixture((f: HarnessFixture): void => {
      const { passedTree, target } = targetOf(f);
      const squash = commitTree(f, {
        body: doorMergeMessageOf(f.head, passedTree),
        parents: [f.base],
        subject: "Update code (#7)",
        tree: passedTree,
        updateRef: "refs/heads/production",
      });
      commitTree(f, {
        parents: [squash],
        subject: "Later commit on main",
        tree: passedTree,
        updateRef: "refs/heads/production",
      });
      const normal = runNormal(target, squash);
      expect(normal.exitCode).toBe(0);
      expect(normal.stdout).toContain(`Verified remote squash ${squash}`);
      const lost = runLost(target, okJson(prMergedJson(squash)));
      expect(lost.putCalls).toBe(1);
      expect(lost.out.exitCode).toBe(0);
      expect(lost.out.isReconciled).toBe(true);
      expect(lost.out.stdout).toContain(`Verified remote squash ${squash}`);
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
        updateRef: "refs/heads/production",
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
        updateRef: "refs/heads/production",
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
        updateRef: "refs/heads/production",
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
      expect(out.stderr).toContain("not reachable from origin/production");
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
        updateRef: "refs/heads/production",
      });
      expect(runNormal(target, squash).exitCode).toBe(0);
      expect(runLost(target, okJson(prMergedJson(squash))).out.exitCode).toBe(
        0
      );
      const noTrailer = commitTree(f, {
        parents: [movedBase],
        subject: "Update code (#7)",
        tree: mergedTree,
        updateRef: "refs/heads/production",
      });
      expect(runNormal(target, noTrailer).stderr).toContain("trailer");
    });
  });
});

const httpReply = (status: string, message: string): ExecRes => ({
  code: 1,
  stderr: `gh: ${message}`,
  stdout: `HTTP/2.0 ${status}\nServer: github.com\r\n\r\n{"message":"${message}"}`,
});
const UNMERGED = okJson('{"merged":false,"state":"open"}');

describe("a merge GitHub refused", (): void => {
  it("asks gh for the status line it reads", (): void => {
    withFixture((f: HarnessFixture): void => {
      expect(mergeArgs(targetOf(f).target)).toContain("--include");
    });
  });

  it("is settled on a 405 or 409 with the PR unmerged, and asks for another run", (): void => {
    withFixture((f: HarnessFixture): void => {
      const { target } = targetOf(f, { baseRefName: "main" });
      for (const status of ["405 Method Not Allowed", "409 Conflict"]) {
        const reply = httpReply(status, "Base branch was modified");
        const { out, putCalls } = runLost(target, UNMERGED, reply);
        expect([putCalls, out.exitCode]).toStrictEqual([1, MERGE_REFUSED_EXIT]);
        expect(out.stderr).toContain("Run tools/merge-pr.sh 7 again");
        expect(out.stderr).not.toContain("Stop publication");
      }
    });
  });

  it("stays uncertain on a 502, a timeout, refusal words alone, an unreadable PR, or that exit code from gh", (): void => {
    withFixture((f: HarnessFixture): void => {
      const { target } = targetOf(f, { baseRefName: "main" });
      const refusal = httpReply("405 Method Not Allowed", "refused");
      const unreadable = { code: 1, stderr: "HTTP 503", stdout: "" };
      const cases: [ExecRes, ExecRes][] = [
        [UNMERGED, httpReply("502 Bad Gateway", "HTTP 409 Conflict")],
        [UNMERGED, { code: 1, stderr: "i/o timeout", stdout: "" }],
        [UNMERGED, { code: 1, stderr: "HTTP 405", stdout: "HTTP 405" }],
        [UNMERGED, { code: MERGE_REFUSED_EXIT, stderr: "", stdout: "" }],
        [unreadable, refusal],
      ];
      for (const [pr, merge] of cases) {
        const { out } = runLost(target, pr, merge);
        expect(out.exitCode).toBe(1);
        expect(out.stderr).toContain("Stop publication");
      }
    });
  });

  it("reads a landed merge through its response headers", (): void => {
    withFixture((f: HarnessFixture): void => {
      const { passedTree, target } = targetOf(f);
      const squash = commitTree(f, {
        body: doorMergeMessageOf(f.head, passedTree),
        parents: [f.base],
        subject: "Update code (#7)",
        tree: passedTree,
        updateRef: "refs/heads/production",
      });
      const body = JSON.stringify({ merged: true, sha: squash });
      const reply = okJson(`HTTP/2.0 200 OK\nServer: x\r\n\r\n${body}`);
      const { out } = runLost(target, UNMERGED, reply);
      expect([out.exitCode, out.isReconciled]).toStrictEqual([0, false]);
    });
  });
});

describe("a squash on a newer main", (): void => {
  /** Main gains one file change after the door admitted `f.base`; then the PR's squash lands on it. */
  const race = (
    f: HarnessFixture,
    o: {
      baseRefName?: string;
      edit?: string;
      extraParent?: string;
      other: string;
      root?: boolean;
    }
  ): ReturnType<typeof mergeAndVerifyPullRequest> => {
    const baseRefName = o.baseRefName ?? "main";
    const { passedTree, target } = targetOf(f, { baseRefName });
    const treeWith = (from: string, path: string, text: string): string => {
      f.git("read-tree", "--reset", "-u", from);
      f.write(path, text);
      f.git("add", path);
      return f.git("write-tree");
    };
    const newer = commitTree(f, {
      parents: o.root === true ? [] : [f.base],
      subject: "Another landing",
      tree: treeWith(f.base, o.other, "from the other computer\n"),
    });
    f.git("read-tree", "--reset", "-u", newer);
    for (const path of f
      .git("diff", "--name-only", f.base, f.head)
      .split("\n")) {
      f.git("checkout", f.head, "--", path);
    }
    if (o.edit !== undefined) {
      f.write(o.edit, "not in the PR\n");
      f.git("add", o.edit);
    }
    const trailer =
      baseRefName === "main" ? reviewedLandingMessageOf : doorMergeMessageOf;
    const squash = commitTree(f, {
      body: trailer(f.head, passedTree),
      parents: [newer, ...(o.extraParent === undefined ? [] : [o.extraParent])],
      subject: "Update code (#7)",
      tree: f.git("write-tree"),
      updateRef: `refs/heads/${baseRefName}`,
    });
    return runNormal(target, squash);
  };

  it("counts as landed when it changes exactly the admitted blobs", (): void => {
    withFixture((f: HarnessFixture): void => {
      const out = race(f, { other: "elsewhere.md" });
      expect(out.stderr).toBe("");
      expect(out.exitCode).toBe(0);
      expect(out.stdout).toContain("another landing came first");
    });
  });

  it("stays frozen when only the bytes of a path name differ", (): void => {
    withFixture((f: HarnessFixture): void => {
      const blobOf = (text: string): string => {
        f.write("blob.txt", text);
        return f.git("hash-object", "-w", "blob.txt");
      };
      const [before, after] = [blobOf("before"), blobOf("after")];
      const treeOf = (nameByte: number, blob: string): string =>
        Bun.spawnSync(["git", "mktree", "-z"], {
          cwd: f.dir,
          stdin: Buffer.concat([
            Buffer.from(`100644 blob ${blob}\t`),
            Buffer.from([nameByte, 0]),
          ]),
        })
          .stdout.toString()
          .trim();
      const land = (admitted: number, landed: number): number => {
        const subject = "Update code (#7)";
        const base = commitTree(f, {
          parents: [],
          subject,
          tree: treeOf(admitted, before),
        });
        const newer = commitTree(f, {
          parents: [base],
          subject,
          tree: treeOf(landed, before),
        });
        const passedTree = treeOf(admitted, after);
        const { target } = targetOf(f, {
          admittedBaseOid: base,
          baseRefName: "main",
          expectedTree: passedTree,
          passedTree,
        });
        const squash = commitTree(f, {
          body: reviewedLandingMessageOf(f.head, passedTree),
          parents: [newer],
          subject,
          tree: treeOf(landed, after),
          updateRef: "refs/heads/main",
        });
        return runNormal(target, squash).exitCode;
      };
      expect([land(0xff, 0xff), land(0xff, 0xfe)]).toStrictEqual([0, 1]);
    });
  });

  it("stays frozen on a shared path, an added change, an unrelated parent, two parents, and on production", (): void => {
    withFixture((f: HarnessFixture): void => {
      const [shared = ""] = f
        .git("diff", "--name-only", f.base, f.head)
        .split("\n");
      expect(shared).not.toBe("");
      const cases = [
        { other: shared },
        { edit: "extra.md", other: "elsewhere.md" },
        { other: "elsewhere.md", root: true },
        { extraParent: f.head, other: "elsewhere.md" },
        { baseRefName: "production", other: "elsewhere.md" },
      ];
      for (const o of cases) {
        const out = race(f, o);
        expect(out.exitCode).toBe(1);
        expect(out.stderr).toContain("Stop publication");
      }
    });
  });
});
