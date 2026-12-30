import { describe, expect, test as it } from "bun:test";
import { writeFileSync } from "node:fs";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";

import { testWorkspace } from "../shared/test-workspace";
import type { SpeculativeRelease } from "./release-cut-state";
import {
  readSpeculative,
  speculativePathOf,
  writeSpeculative,
} from "./release-cut-state";
import type { RemoteTagDetails } from "./release-notes";
import type { ApprovalIo, PendingDeployment, TagRun } from "./release-run";
import {
  approveSpeculativeTagRun,
  approveTagRun,
  isPrepareSucceeded,
  PREPARE_JOB_NAME,
  readIsPrepareSucceeded,
  tagRunOf,
} from "./release-run";

const VERSION = "v0.15.0";
const COMMIT = "a".repeat(40);
const OTHER = "b".repeat(40);
const LIMITS = { pollMs: 1, runWaitMs: 50, tagWaitMs: 20 };
const OWNER_EXECUTABLE = 0o700;

const run = (overrides: Partial<TagRun> = {}): TagRun => ({
  attempt: 1,
  event: "push",
  headBranch: VERSION,
  headSha: COMMIT,
  id: 7,
  path: ".github/workflows/release.yml",
  status: "waiting",
  url: "https://example.test/run/7",
  ...overrides,
});

const tagMessage = (audit = "Independent privacy audit: safe"): string =>
  [
    `Life ${VERSION}`,
    `Commit: ${COMMIT}`,
    "Since: v0.14.0",
    "Voice server contract: unchanged",
    audit,
    "",
    "Notes.",
    "",
  ].join("\n");

const safeTag: RemoteTagDetails = {
  isAnnotated: true,
  message: tagMessage(),
  peeledCommit: COMMIT,
};

const releaseTags = (environmentId: number): PendingDeployment => ({
  canApprove: true,
  environmentId,
  environmentName: "release-tags",
});

/** A fake GitHub: each poll reads the next scripted step (the last one repeats). */
const fakeApproval = (
  steps: { pending?: PendingDeployment[]; runs: TagRun[] | Error }[],
  tag: RemoteTagDetails | null = safeTag
): { approvals: number[][]; io: ApprovalIo } => {
  const approvals: number[][] = [];
  let poll = 0;
  let clock = 0;
  const step = () => steps[Math.min(poll, steps.length - 1)];
  const io: ApprovalIo = {
    approve: (runId, ids) => {
      expect(runId).toBe(7);
      approvals.push(ids);
    },
    log: () => undefined,
    now: () => clock,
    readPendingDeployments: () => step()?.pending ?? [],
    readRemoteTagDetails: () => tag ?? undefined,
    readTagRuns: () => {
      const runs = step()?.runs ?? [];
      if (runs instanceof Error) throw runs;
      return runs;
    },
    sleep: () => {
      poll += 1;
      clock += 1;
      return Promise.resolve();
    },
  };
  return { approvals, io };
};

describe("the tag's own release run", () => {
  it("finds the one push run of release.yml built from the tag's commit", () => {
    expect(tagRunOf([run()], { commit: COMMIT, version: VERSION })).toEqual({
      run: run(),
      status: "found",
    });
  });

  it("ignores rehearsals, other refs and other workflows", () => {
    for (const other of [
      run({ event: "workflow_dispatch", headBranch: "production" }),
      run({ headBranch: "main" }),
      run({ headBranch: "v0.14.0" }),
      run({ path: ".github/workflows/life-ci.yml" }),
    ]) {
      expect(tagRunOf([other], { commit: COMMIT, version: VERSION })).toEqual({
        status: "none",
      });
    }
  });

  it("refuses a run built from another commit, or two runs for one tag", () => {
    expect(
      tagRunOf([run({ headSha: OTHER })], { commit: COMMIT, version: VERSION })
        .status
    ).toBe("refused");
    expect(
      tagRunOf([run(), run({ id: 8 })], { commit: COMMIT, version: VERSION })
        .status
    ).toBe("refused");
  });

  it("has an approved prepare only when the latest attempt's prepare succeeded", () => {
    const found = tagRunOf([run({ attempt: 2 })], {
      commit: COMMIT,
      version: VERSION,
    });
    const job = (name: string, attempt: number, conclusion: string | null) => ({
      attempt,
      conclusion,
      name,
    });
    expect(
      isPrepareSucceeded(found, [job(PREPARE_JOB_NAME, 2, "success")])
    ).toBe(true);
    for (const jobs of [
      [],
      [job(PREPARE_JOB_NAME, 2, null)],
      [job(PREPARE_JOB_NAME, 2, "failure")],
      [job(PREPARE_JOB_NAME, 1, "success")],
      [job("Build, sign and notarize macOS", 2, "success")],
    ]) {
      expect(isPrepareSucceeded(found, jobs)).toBe(false);
    }
    expect(
      isPrepareSucceeded({ status: "none" }, [
        job(PREPARE_JOB_NAME, 1, "success"),
      ])
    ).toBe(false);
  });

  it("reads GitHub's real answer shape, and throws when GitHub is unreadable", async () => {
    using dir = testWorkspace();
    const gh = join(dir.path, "gh");
    const runs = JSON.stringify({
      workflow_runs: [
        {
          event: "push",
          head_branch: VERSION,
          head_sha: COMMIT,
          html_url: "https://example.test/run/7",
          id: 7,
          path: ".github/workflows/release.yml",
          run_attempt: 1,
          status: "in_progress",
        },
      ],
    });
    const jobs = JSON.stringify({
      jobs: [{ conclusion: "success", name: PREPARE_JOB_NAME, run_attempt: 1 }],
    });
    await writeFile(
      gh,
      `#!/bin/sh\ncase "$*" in\n  *runs/7/jobs*) printf '%s' '${jobs}' | jq "$4" ;;\n  *workflows/release.yml/runs*) printf '%s' '${runs}' | jq "$4" ;;\n  *) exit 1 ;;\nesac\n`
    );
    await chmod(gh, OWNER_EXECUTABLE);
    const env = { PATH: `${dir.path}:/usr/bin:/bin` };
    expect(
      readIsPrepareSucceeded(
        dir.path,
        { commit: COMMIT, version: VERSION },
        env
      )
    ).toBe(true);
    expect(
      readIsPrepareSucceeded(dir.path, { commit: OTHER, version: VERSION }, env)
    ).toBe(false);
    await writeFile(gh, "#!/bin/sh\nexit 1\n");
    expect(() =>
      readIsPrepareSucceeded(
        dir.path,
        { commit: COMMIT, version: VERSION },
        env
      )
    ).toThrow("Cannot read release runs");
  });
});

describe('approving the release the owner asked for ("release")', () => {
  it("approves each release-tags job of the tag's run as it appears, until the run completes", async () => {
    const { approvals, io } = fakeApproval([
      { runs: [] },
      { runs: new Error("GitHub down") },
      { pending: [releaseTags(1)], runs: [run()] },
      { runs: [run({ status: "in_progress" })] },
      { pending: [releaseTags(1)], runs: [run()] },
      { pending: [releaseTags(1)], runs: [run()] },
      { runs: [run({ conclusion: "success", status: "completed" })] },
    ]);
    expect(await approveTagRun(io, VERSION, LIMITS)).toEqual({
      approved: 3,
      conclusion: "success",
      runId: 7,
    });
    expect(approvals).toEqual([[1], [1], [1]]);
  });

  it("reports a failed run as failed, not as done", async () => {
    const { io } = fakeApproval([
      { runs: [run({ conclusion: "failure", status: "completed" })] },
    ]);
    expect((await approveTagRun(io, VERSION, LIMITS)).conclusion).toBe(
      "failure"
    );
  });

  it("approves a release of one side, and still refuses it without the safe audit", async () => {
    const message = tagMessage().replace(
      "unchanged\n",
      "unchanged\nShips: host\n"
    );
    const steps = [
      { pending: [releaseTags(1)], runs: [run()] },
      { runs: [run({ conclusion: "success", status: "completed" })] },
    ];
    const safe = fakeApproval(steps, { ...safeTag, message });
    await approveTagRun(safe.io, VERSION, LIMITS);
    expect(safe.approvals).toEqual([[1]]);
    const unsafe = fakeApproval(steps, {
      ...safeTag,
      message: message.replace("audit: safe", "audit: unsafe"),
    });
    await expect(approveTagRun(unsafe.io, VERSION, LIMITS)).rejects.toThrow(
      "nothing approved"
    );
  });

  it("refuses a tag that is not the safe-audited annotated release tag", async () => {
    for (const tag of [
      { ...safeTag, message: tagMessage("Independent privacy audit: unsafe") },
      { ...safeTag, message: tagMessage("") },
      { ...safeTag, isAnnotated: false },
      { ...safeTag, peeledCommit: OTHER },
      { ...safeTag, message: tagMessage().replace(VERSION, "v0.16.0") },
    ]) {
      const { approvals, io } = fakeApproval(
        [{ pending: [releaseTags(1)], runs: [run()] }],
        tag
      );
      await expect(approveTagRun(io, VERSION, LIMITS)).rejects.toThrow(
        "nothing approved"
      );
      expect(approvals).toEqual([]);
    }
    const { io } = fakeApproval([{ runs: [run()] }]);
    await expect(approveTagRun(io, "v0.15.1", LIMITS)).rejects.toThrow(
      "Expected a public release tag"
    );
  });

  it("refuses a run built from another commit", async () => {
    const { approvals, io } = fakeApproval([
      { pending: [releaseTags(1)], runs: [run({ headSha: OTHER })] },
    ]);
    await expect(approveTagRun(io, VERSION, LIMITS)).rejects.toThrow(
      "not the tag's commit"
    );
    expect(approvals).toEqual([]);
  });

  it("refuses any other pending environment, approving nothing of that poll", async () => {
    const { approvals, io } = fakeApproval([
      {
        pending: [
          releaseTags(1),
          { canApprove: true, environmentId: 2, environmentName: "production" },
        ],
        runs: [run()],
      },
    ]);
    await expect(approveTagRun(io, VERSION, LIMITS)).rejects.toThrow(
      "environment production"
    );
    expect(approvals).toEqual([]);
  });

  it("refuses when this account cannot approve", async () => {
    const { approvals, io } = fakeApproval([
      { pending: [{ ...releaseTags(1), canApprove: false }], runs: [run()] },
    ]);
    await expect(approveTagRun(io, VERSION, LIMITS)).rejects.toThrow(
      "cannot approve"
    );
    expect(approvals).toEqual([]);
  });

  it("never approves a branch run, and gives up when no tag run comes", async () => {
    const { approvals, io } = fakeApproval([
      { pending: [releaseTags(1)], runs: [run({ headBranch: "main" })] },
    ]);
    await expect(approveTagRun(io, VERSION, LIMITS)).rejects.toThrow(
      "did not finish in time"
    );
    expect(approvals).toEqual([]);
  });

  it("gives up when the tag never reaches origin", async () => {
    const { approvals, io } = fakeApproval([{ runs: [run()] }], null);
    await expect(approveTagRun(io, VERSION, LIMITS)).rejects.toThrow(
      "did not reach origin"
    );
    expect(approvals).toEqual([]);
  });

  it("kicks onReady once when prepare succeeds and once on completion without breaking on kick failure", async () => {
    const kicks: string[] = [];
    const { io } = fakeApproval([
      { runs: [run({ status: "in_progress" })] },
      { runs: [run({ status: "in_progress" })] },
      { runs: [run({ conclusion: "success", status: "completed" })] },
    ]);
    let jobPoll = 0;
    io.readRunJobs = () => {
      jobPoll += 1;
      return jobPoll === 1
        ? [{ attempt: 1, conclusion: null, name: PREPARE_JOB_NAME }]
        : [{ attempt: 1, conclusion: "success", name: PREPARE_JOB_NAME }];
    };
    io.onReady = (reason) => {
      kicks.push(reason);
      if (reason === "prepare") {
        throw new Error("spawn hiccup");
      }
    };
    expect((await approveTagRun(io, VERSION, LIMITS)).conclusion).toBe(
      "success"
    );
    expect(kicks).toEqual(["prepare", "completed"]);
  });
});

describe("explicit speculative approval", () => {
  const RC_TAG = `${VERSION}-rc.${COMMIT.slice(0, 8)}`;
  const specTagMessage = (audit = "Independent privacy audit: safe"): string =>
    [
      `Speculative release candidate for ${VERSION}`,
      `Commit: ${COMMIT}`,
      `Intended-Version: ${VERSION}`,
      "Since: v0.14.0",
      "Voice server contract: unchanged",
      audit,
      "",
      "Notes.",
      "",
    ].join("\n");
  const NOTES_SHA = "2".repeat(64);
  const validSpecRecord: SpeculativeRelease = {
    auditReceiptHash: sha256Hex(`${COMMIT}:${VERSION}:${NOTES_SHA}:safe`),
    authorizedAt: "2026-12-28T00:00:00Z",
    candidate: COMMIT,
    completedAt: "2026-12-28T00:01:00Z",
    header: `Life ${VERSION}\nCommit: ${COMMIT}\nSince: v0.14.0\nVoice server contract: unchanged`,
    intendedVersion: VERSION,
    notesPath: "/tmp/notes.md",
    notesSha256: NOTES_SHA,
    rcTag: RC_TAG,
    verifierReceiptHash: "none",
  };

  it("refuses -rc.* tags in generic numeric approve", async () => {
    const { io } = fakeApproval([{ runs: [run({ headBranch: RC_TAG })] }]);
    await expect(approveTagRun(io, RC_TAG, LIMITS)).rejects.toThrow(
      "Expected a public release tag vX.Y.0"
    );
  });

  it("approves speculative RC run only when speculative.json, remote RC tag, and single push run head SHA all match", async () => {
    const { approvals, io } = fakeApproval(
      [
        { pending: [releaseTags(1)], runs: [run({ headBranch: RC_TAG })] },
        {
          runs: [
            run({
              conclusion: "success",
              headBranch: RC_TAG,
              status: "completed",
            }),
          ],
        },
      ],
      { isAnnotated: true, message: specTagMessage(), peeledCommit: COMMIT }
    );
    io.readSpeculative = () => Promise.resolve(validSpecRecord);
    const res = await approveSpeculativeTagRun(
      io,
      { candidate: COMMIT, rcTag: RC_TAG, version: VERSION },
      LIMITS
    );
    expect(res).toEqual({ approved: 1, conclusion: "success", runId: 7 });
    expect(approvals).toEqual([[1]]);
  });

  it("refuses speculative approval when speculative.json is missing/mismatched, RC tag lacks audit, or run headSha differs", async () => {
    const { approvals: a1, io: io1 } = fakeApproval(
      [{ pending: [releaseTags(1)], runs: [run({ headBranch: RC_TAG })] }],
      { isAnnotated: true, message: specTagMessage(), peeledCommit: COMMIT }
    );
    io1.readSpeculative = () => Promise.resolve(undefined);
    await expect(
      approveSpeculativeTagRun(
        io1,
        { candidate: COMMIT, rcTag: RC_TAG, version: VERSION },
        LIMITS
      )
    ).rejects.toThrow("speculative.json does not authorize");
    expect(a1).toEqual([]);

    const { approvals: a2, io: io2 } = fakeApproval(
      [{ pending: [releaseTags(1)], runs: [run({ headBranch: RC_TAG })] }],
      {
        isAnnotated: true,
        message: specTagMessage("Independent privacy audit: unsafe"),
        peeledCommit: COMMIT,
      }
    );
    io2.readSpeculative = () => Promise.resolve(validSpecRecord);
    await expect(
      approveSpeculativeTagRun(
        io2,
        { candidate: COMMIT, rcTag: RC_TAG, version: VERSION },
        LIMITS
      )
    ).rejects.toThrow("nothing approved");
    expect(a2).toEqual([]);

    const { approvals: a3, io: io3 } = fakeApproval(
      [
        {
          pending: [releaseTags(1)],
          runs: [run({ headBranch: RC_TAG, headSha: OTHER })],
        },
      ],
      { isAnnotated: true, message: specTagMessage(), peeledCommit: COMMIT }
    );
    io3.readSpeculative = () => Promise.resolve(validSpecRecord);
    await expect(
      approveSpeculativeTagRun(
        io3,
        { candidate: COMMIT, rcTag: RC_TAG, version: VERSION },
        LIMITS
      )
    ).rejects.toThrow("not the tag's commit");
    expect(a3).toEqual([]);
  });

  it("never approves a pending/uncompleted speculative record and waits until audit completes", async () => {
    const pendingRecord: SpeculativeRelease = {
      ...validSpecRecord,
      auditReceiptHash: "",
      completedAt: undefined,
      notesSha256: "",
      tokenHash: "3".repeat(64),
    };
    const { approvals: aPending, io: ioPending } = fakeApproval(
      [{ pending: [releaseTags(1)], runs: [run({ headBranch: RC_TAG })] }],
      { isAnnotated: true, message: specTagMessage(), peeledCommit: COMMIT }
    );
    ioPending.readSpeculative = () => Promise.resolve(pendingRecord);
    await expect(
      approveSpeculativeTagRun(
        ioPending,
        { candidate: COMMIT, rcTag: RC_TAG, version: VERSION },
        { pollMs: 1, runWaitMs: 10, tagWaitMs: 5 }
      )
    ).rejects.toThrow("did not complete audit");
    expect(aPending).toEqual([]);

    // Completes after 2 polls -> then approves.
    let reads = 0;
    const { approvals: aWait, io: ioWait } = fakeApproval(
      [
        { runs: [] },
        { pending: [releaseTags(1)], runs: [run({ headBranch: RC_TAG })] },
        {
          runs: [
            run({
              conclusion: "success",
              headBranch: RC_TAG,
              status: "completed",
            }),
          ],
        },
      ],
      { isAnnotated: true, message: specTagMessage(), peeledCommit: COMMIT }
    );
    ioWait.readSpeculative = () => {
      reads += 1;
      // Call 1: initial check; Call 2: first waitForSpeculativeTag poll (pending -> sleeps once); Call 3+: authorized.
      return Promise.resolve(reads <= 2 ? pendingRecord : validSpecRecord);
    };
    const res = await approveSpeculativeTagRun(
      ioWait,
      { candidate: COMMIT, rcTag: RC_TAG, version: VERSION },
      LIMITS
    );
    expect(res).toEqual({ approved: 1, conclusion: "success", runId: 7 });
    expect(aWait).toEqual([[1]]);
  });

  it("aborts cleanly on revocation or supersession between successive approvals and never overwrites a newer candidate's speculative.json", async () => {
    using dir = testWorkspace();
    const common = dir.path;
    await writeSpeculative(common, validSpecRecord);

    const newerRcTag = `${VERSION}-rc.${OTHER.slice(0, 8)}`;
    const newerRecord: SpeculativeRelease = {
      ...validSpecRecord,
      auditReceiptHash: sha256Hex(`${OTHER}:${VERSION}:${NOTES_SHA}:safe`),
      candidate: OTHER,
      rcTag: newerRcTag,
    };

    let pollCount = 0;
    const { approvals, io } = fakeApproval(
      [
        { pending: [releaseTags(1)], runs: [run({ headBranch: RC_TAG })] },
        { pending: [releaseTags(2)], runs: [run({ headBranch: RC_TAG })] },
        {
          runs: [
            run({
              conclusion: "success",
              headBranch: RC_TAG,
              status: "completed",
            }),
          ],
        },
      ],
      { isAnnotated: true, message: specTagMessage(), peeledCommit: COMMIT }
    );
    io.readSpeculative = () => readSpeculative(common);
    const expectedNewerRaw = `${JSON.stringify(newerRecord, undefined, 2)}\n`;
    const origApprove = io.approve;
    io.approve = (runId, ids) => {
      origApprove(runId, ids);
      pollCount += 1;
      if (pollCount === 1) {
        // Supersede speculative.json with a newer candidate before the second deployment approval.
        writeFileSync(speculativePathOf(common), expectedNewerRaw);
      }
    };

    await expect(
      approveSpeculativeTagRun(
        io,
        { candidate: COMMIT, rcTag: RC_TAG, version: VERSION },
        LIMITS
      )
    ).rejects.toThrow("speculative.json does not authorize");
    expect(approvals).toEqual([[1]]);
    // Approver is strictly read-only on speculative.json and never overwrites the newer candidate.
    expect(await Bun.file(speculativePathOf(common)).text()).toBe(
      expectedNewerRaw
    );
  });
});
