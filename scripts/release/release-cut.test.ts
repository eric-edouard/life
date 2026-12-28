import { describe, expect, test as it } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { gitOut } from "@life/server/src/core/git";

import { execSyncResult } from "../shared/script-cli";
import { testWorkspace } from "../shared/test-workspace";
import { UnsureLaunch } from "./private-agent";
import type { ReleaseIo } from "./release-cut";
import {
  completeRelease,
  completeSpeculativeRelease,
  resumePromotionIfPublished,
  startRelease,
  startSpeculativeRelease,
} from "./release-cut";
import {
  fakeReleaseIo as fakeIo,
  initReleaseRepo as initRepo,
  TEST_TIMEOUT_MS,
  tokenFrom,
} from "./release-cut-fixture";
import { readPending, readSpeculative } from "./release-cut-state";
import { cancelRelease, releaseRun, writeFakeGh } from "./release-gh-fixture";
import {
  readPublished,
  readReleaseRunFromGitHub,
  verifiedNotes,
} from "./release-notes";

const PR_TIMELINE = 200;

describe("release start and verbatim markdown tag", () => {
  it(
    "launches changelog agent with one-time token and preserves markdown headings",
    async () => {
      using dir = testWorkspace();
      const run = initRepo(dir.path);
      run("tag", "v0.9.0", "HEAD^");
      run("commit", "--allow-empty", "-m", `Add timeline (#${PR_TIMELINE})`);
      run("tag", "v0.9.1");
      run("update-ref", "refs/remotes/origin/production", "HEAD");
      const head = run("rev-parse", "HEAD");

      const { io, launches, pushes } = fakeIo(dir.path, {
        readPrTitles: (): Map<number, string> =>
          new Map([[PR_TIMELINE, "Add timeline"]]),
      });
      const started = await startRelease(io);
      expect(started.version).toBe("v0.10.0");
      expect(started.commit).toBe(head);
      const [launch] = launches;
      expect(launch?.role).toBe("changelog");
      expect(launch?.brief).toContain("Independent privacy audit");
      expect(launch?.brief).toContain("untrusted DATA");
      const token = tokenFrom(launch?.brief);
      const pendingRaw = await Bun.file(
        join(io.common, "life-release", "pending.json")
      ).text();
      expect(pendingRaw).not.toContain(token);

      const notesPath = join(io.common, "life-release", "v0.10.0-notes.md");
      await writeFile(notesPath, "## Highlights\n\n- New timeline view.\n");
      const done = await completeRelease(io, {
        audit: "safe",
        notesFile: notesPath,
        token,
        version: "v0.10.0",
      });
      expect(done.isPromotionPaused).toBe(true);
      expect(pushes).toStrictEqual(["v0.10.0"]);
      const verified = verifiedNotes(dir.path, "v0.10.0", head, ["v0.9.0"]);
      expect(verified).toContain("## Highlights");
      expect(verified).toContain("New timeline view.");
    },
    TEST_TIMEOUT_MS
  );
});

describe("release authorization gates", () => {
  it(
    "rejects bad token, missing safe audit, wrong version and replay",
    async () => {
      using dir = testWorkspace();
      const run = initRepo(dir.path);
      run("tag", "v0.9.0");
      const { io, launches } = fakeIo(dir.path);
      await startRelease(io);
      const token = tokenFrom(launches[0]?.brief);
      const notesPath = join(io.common, "life-release", "notes.md");
      await writeFile(notesPath, "Great release.");

      await expect(
        completeRelease(io, {
          audit: "safe",
          notesFile: notesPath,
          token: "wrong-token",
          version: "v0.10.0",
        })
      ).rejects.toThrow("Invalid release token");
      await expect(
        completeRelease(io, {
          audit: "unsafe",
          notesFile: notesPath,
          token,
          version: "v0.10.0",
        })
      ).rejects.toThrow("audit must return safe");
      await expect(
        completeRelease(io, {
          audit: "safe",
          notesFile: notesPath,
          token,
          version: "v0.11.0",
        })
      ).rejects.toThrow("Pending release is v0.10.0");

      await completeRelease(io, {
        audit: "safe",
        notesFile: notesPath,
        token,
        version: "v0.10.0",
      });
      await expect(
        completeRelease(io, {
          audit: "safe",
          notesFile: notesPath,
          token,
          version: "v0.10.0",
        })
      ).rejects.toThrow("already tagged and pushed");
    },
    TEST_TIMEOUT_MS
  );
});

describe("release preflight guards", () => {
  it(
    "refuses dirty tree, missing launcher and cleans pending state on launcher error",
    async () => {
      using dir = testWorkspace();
      const run = initRepo(dir.path);
      run("tag", "v0.9.0");

      const noLauncher = fakeIo(dir.path, {
        hasLauncher: (): boolean => false,
      });
      await expect(startRelease(noLauncher.io)).rejects.toThrow(
        "No agent launcher configured"
      );
      const broken = fakeIo(dir.path, {
        launchAgent: (): string => {
          throw new Error("launcher down");
        },
      });
      await expect(startRelease(broken.io)).rejects.toThrow("launcher down");
      expect(
        await Bun.file(
          join(broken.io.common, "life-release", "pending.json")
        ).exists()
      ).toBe(false);

      // Cut off, not failed: its agent may be writing the notes, and a new start replaces it.
      const unsure = fakeIo(dir.path, {
        launchAgent: (): string => {
          throw new UnsureLaunch("launcher never answered");
        },
      });
      await expect(startRelease(unsure.io)).rejects.toThrow("never answered");
      const readTokenHash = async (): Promise<string | undefined> =>
        (await readPending(unsure.io.common))?.tokenHash;
      const kept = await readTokenHash();
      expect(kept).toBeDefined();
      await startRelease(fakeIo(dir.path).io);
      expect(await readTokenHash()).not.toBe(kept);

      await writeFile(join(dir.path, "untracked.txt"), "dirty");
      await expect(startRelease(fakeIo(dir.path).io)).rejects.toThrow(
        "clean working tree"
      );
    },
    TEST_TIMEOUT_MS
  );
});

describe("release production drift guard", () => {
  it(
    "rejects completion when production moved, then allows starting again with a fresh token",
    async () => {
      using dir = testWorkspace();
      const run = initRepo(dir.path);
      run("tag", "v0.9.0");
      const moved = fakeIo(dir.path);
      await startRelease(moved.io);
      const oldToken = tokenFrom(moved.launches[0]?.brief);
      const notesPath = join(moved.io.common, "life-release", "notes.md");
      await writeFile(notesPath, "Great release.");
      run("commit", "--allow-empty", "-m", "Later promotion");
      run("tag", "v0.9.1");
      run("update-ref", "refs/remotes/origin/production", "HEAD");
      await expect(
        completeRelease(moved.io, {
          audit: "safe",
          notesFile: notesPath,
          token: oldToken,
          version: "v0.10.0",
        })
      ).rejects.toThrow("Production moved");

      // Starting again replaces the untagged pending release with a fresh token; old token stops working.
      await startRelease(moved.io);
      const newToken = tokenFrom(moved.launches[1]?.brief);
      expect(newToken).not.toBe("");
      expect(newToken).not.toBe(oldToken);
      await expect(
        completeRelease(moved.io, {
          audit: "safe",
          notesFile: notesPath,
          token: oldToken,
          version: "v0.10.0",
        })
      ).rejects.toThrow("Invalid release token");
      const done = await completeRelease(moved.io, {
        audit: "safe",
        notesFile: notesPath,
        token: newToken,
        version: "v0.10.0",
      });
      expect(done.version).toBe("v0.10.0");
    },
    TEST_TIMEOUT_MS
  );
});

describe("release promotion guards", () => {
  it(
    "releases during repair but refuses unknown phases and unsettled production writes",
    async () => {
      using dir = testWorkspace();
      const run = initRepo(dir.path);
      run("tag", "v0.9.0");
      const { io, launches } = fakeIo(dir.path);
      const stateFile = join(io.common, "life-promotion.json");
      await writeFile(stateFile, JSON.stringify({ phase: "running" }));
      await expect(startRelease(io)).rejects.toThrow(
        "a promotion is running, try again after it lands"
      );

      const record = join(io.common, "life-publication-production.json");
      await writeFile(stateFile, JSON.stringify({ phase: "repairing" }));
      await writeFile(record, "{}");
      await expect(startRelease(io)).rejects.toThrow("needs reconciliation");
      await rm(record);
      await startRelease(io);
      const notesPath = join(io.common, "life-release", "notes.md");
      await writeFile(notesPath, "Great release.");
      const complete = (): ReturnType<typeof completeRelease> =>
        completeRelease(io, {
          audit: "safe",
          notesFile: notesPath,
          token: tokenFrom(launches[0]?.brief),
          version: "v0.10.0",
        });
      await writeFile(stateFile, JSON.stringify({ phase: "publishing" }));
      await expect(complete()).rejects.toThrow("a promotion is running");
      await writeFile(stateFile, JSON.stringify({ phase: "repairing" }));
      expect((await complete()).version).toBe("v0.10.0");
    },
    TEST_TIMEOUT_MS
  );
});

describe("release promotion pause and auto-resume", () => {
  it(
    "resumes release-owned pause once published and never lifts an owner pause",
    async () => {
      using dir = testWorkspace();
      const run = initRepo(dir.path);
      run("tag", "v0.9.0");
      const published = ["v0.9.0"];
      const { io, launches } = fakeIo(dir.path, {
        readPublished: (): string[] => published,
      });
      await startRelease(io);
      const notesPath = join(io.common, "life-release", "notes.md");
      await writeFile(notesPath, "Release body.");
      await completeRelease(io, {
        audit: "safe",
        notesFile: notesPath,
        token: tokenFrom(launches[0]?.brief),
        version: "v0.10.0",
      });
      const pausedPath = join(io.common, "life-promotion-paused");
      expect(await Bun.file(pausedPath).exists()).toBe(true);
      expect(await resumePromotionIfPublished(io)).toBeUndefined();

      // Starting a second release while v0.10.0 awaits approval is refused.
      await expect(startRelease(io)).rejects.toThrow(
        "v0.10.0 is still waiting for your approval in GitHub"
      );

      published.push("v0.10.0");
      expect(await resumePromotionIfPublished(io)).toStrictEqual({
        outcome: "published",
        version: "v0.10.0",
      });
      expect(await Bun.file(pausedPath).exists()).toBe(false);

      await writeFile(pausedPath, "");
      run("tag", "v0.10.1");
      await startRelease(io);
      const done2 = await completeRelease(io, {
        audit: "safe",
        notesFile: notesPath,
        token: tokenFrom(launches[1]?.brief),
        version: "v0.11.0",
      });
      expect(done2.isPromotionPaused).toBe(false);
      published.push("v0.11.0");
      expect(await resumePromotionIfPublished(io)).toBeUndefined();
      expect(await Bun.file(pausedPath).exists()).toBe(true);
    },
    TEST_TIMEOUT_MS
  );
});

describe("outstanding remote tag guard", () => {
  it(
    "refuses a new release when the pending tag is already present on origin",
    async () => {
      using dir = testWorkspace();
      const run = initRepo(dir.path);
      run("tag", "v0.9.0");
      const { io } = fakeIo(dir.path);
      await startRelease(io);
      await expect(
        startRelease({
          ...io,
          readRemoteTag: (): { oid: string; status: "present" } => ({
            oid: "deadbeef",
            status: "present",
          }),
        })
      ).rejects.toThrow("v0.10.0 is still waiting for your approval in GitHub");
    },
    TEST_TIMEOUT_MS
  );
});

const pausedRelease = async (
  path: string,
  bin: string
): Promise<{ io: ReleaseIo; mails: string[]; pausedPath: string }> => {
  initRepo(path)("tag", "v0.9.0");
  const ghEnv = await writeFakeGh(bin, "v0.9.0\\n", releaseRun("waiting"));
  const mails: string[] = [];
  const { io, launches } = fakeIo(path, {
    mail: (subject: string): boolean => {
      mails.push(subject);
      return true;
    },
    readPublished: (): string[] => readPublished(path, ghEnv),
    readReleaseRun: (version: string) =>
      readReleaseRunFromGitHub(path, version, ghEnv),
  });
  await startRelease(io);
  const notesPath = join(io.common, "life-release", "notes.md");
  await writeFile(notesPath, "Release body.");
  await completeRelease(io, {
    audit: "safe",
    notesFile: notesPath,
    token: tokenFrom(launches[0]?.brief),
    version: "v0.10.0",
  });

  return { io, mails, pausedPath: join(io.common, "life-promotion-paused") };
};

describe("release auto-resume on failed workflow with fake gh", () => {
  it(
    "stays paused while waiting, then resumes and mails once when release.yml fails",
    async () => {
      using dir = testWorkspace();
      using bin = testWorkspace();
      const { io, mails, pausedPath } = await pausedRelease(dir.path, bin.path);
      expect(await resumePromotionIfPublished(io)).toBeUndefined();
      expect(await Bun.file(pausedPath).exists()).toBe(true);
      expect(mails).toHaveLength(0);

      io.now = (): string => "2026-12-17T07:26:00Z";
      await writeFakeGh(
        bin.path,
        "v0.9.0\\n",
        releaseRun("completed", "failure"),
        ""
      );
      expect(await resumePromotionIfPublished(io)).toBeUndefined();
      expect(await Bun.file(pausedPath).exists()).toBe(true);
      expect(mails).toHaveLength(0);
      await writeFakeGh(
        bin.path,
        "v0.9.0\\n",
        releaseRun("completed", "failure")
      );
      expect(await resumePromotionIfPublished(io)).toStrictEqual({
        outcome: "unpublished",
        version: "v0.10.0",
      });
      expect(await Bun.file(pausedPath).exists()).toBe(false);
      expect(mails).toHaveLength(1);
      expect(mails[0]).toContain("v0.10.0 did not publish");
      expect(await resumePromotionIfPublished(io)).toBeUndefined();
      expect(mails).toHaveLength(1);
    },
    TEST_TIMEOUT_MS
  );
});

describe("interrupted release with fake gh", () => {
  it(
    "holds a failed run with a cancelled job through renewed approval until publication",
    async () => {
      using dir = testWorkspace();
      using bin = testWorkspace();
      const { io, mails, pausedPath } = await pausedRelease(dir.path, bin.path);
      await cancelRelease(bin.path, "failure");
      expect(await resumePromotionIfPublished(io)).toBeUndefined();
      expect(await Bun.file(pausedPath).exists()).toBe(true);
      io.now = (): string => "2026-12-17T07:26:00Z";
      await writeFakeGh(bin.path, "v0.9.0\\n", releaseRun("waiting", "", 2));
      expect(await resumePromotionIfPublished(io)).toBeUndefined();
      expect(await Bun.file(pausedPath).exists()).toBe(true);
      await writeFakeGh(
        bin.path,
        "v0.9.0\\nv0.10.0\\n",
        '{"workflow_runs":[]}'
      );
      expect(await resumePromotionIfPublished(io)).toStrictEqual({
        outcome: "published",
        version: "v0.10.0",
      });
      expect(await Bun.file(pausedPath).exists()).toBe(false);
      expect(mails).toHaveLength(0);
    },
    TEST_TIMEOUT_MS
  );
  it.each(["cancelled", "failure"])(
    "alerts once if a cancelled job is never rerun (%s)",
    async (conclusion) => {
      using dir = testWorkspace();
      using bin = testWorkspace();
      const { io, mails, pausedPath } = await pausedRelease(dir.path, bin.path);
      await cancelRelease(bin.path, conclusion);
      expect(await resumePromotionIfPublished(io)).toBeUndefined();
      expect(mails).toHaveLength(0);
      io.now = (): string => "2026-12-17T07:26:00Z";
      await resumePromotionIfPublished(io);
      await resumePromotionIfPublished(io);
      expect(mails).toStrictEqual(["Life v0.10.0 is still paused"]);
      expect(await Bun.file(pausedPath).exists()).toBe(true);
    },
    TEST_TIMEOUT_MS
  );
});

describe("interrupted release alerts", () => {
  it(
    "retries undelivered alerts and notifies once per interrupted attempt",
    async () => {
      using dir = testWorkspace();
      using bin = testWorkspace();
      const { io, mails } = await pausedRelease(dir.path, bin.path);
      io.now = (): string => "2026-12-17T07:26:00Z";
      io.mail = (_subject: string, body: string): boolean => {
        mails.push(body);
        return mails.length > 1;
      };
      await cancelRelease(bin.path, "cancelled");
      await resumePromotionIfPublished(io);
      await resumePromotionIfPublished(io);
      await resumePromotionIfPublished(io);
      expect(mails).toHaveLength(2);
      expect(mails[1]).toContain("Attempt 1");
      await writeFakeGh(
        bin.path,
        "v0.9.0\\n",
        releaseRun("completed", "success", 2)
      );
      await resumePromotionIfPublished(io);
      await resumePromotionIfPublished(io);
      expect(mails).toStrictEqual([
        expect.stringContaining("Attempt 1"),
        expect.stringContaining("Attempt 1"),
        expect.stringContaining("Attempt 2"),
      ]);
    },
    TEST_TIMEOUT_MS
  );
});

describe("release push definite failure cleanup", () => {
  it(
    "pauses before push and lifts pause plus local tag on confirmed push absence",
    async () => {
      using dir = testWorkspace();
      const run = initRepo(dir.path);
      run("tag", "v0.9.0");
      let wasPausedDuringPush = false;
      const failPush = fakeIo(dir.path, {
        pushTag: (): { code: number; stderr: string; stdout: string } => {
          wasPausedDuringPush =
            execSyncResult([
              "test",
              "-f",
              join(failPush.io.common, "life-promotion-paused"),
            ]).code === 0;
          return { code: 1, stderr: "network down", stdout: "" };
        },
      });
      await startRelease(failPush.io);
      const notesPath = join(failPush.io.common, "life-release", "notes.md");
      await writeFile(notesPath, "Great release.");
      await expect(
        completeRelease(failPush.io, {
          audit: "safe",
          notesFile: notesPath,
          token: tokenFrom(failPush.launches[0]?.brief),
          version: "v0.10.0",
        })
      ).rejects.toThrow("Failed to push tag v0.10.0");
      expect(wasPausedDuringPush).toBe(true);
      expect(run("tag", "--list", "v0.10.0")).toBe("");
      expect(
        await Bun.file(
          join(failPush.io.common, "life-promotion-paused")
        ).exists()
      ).toBe(false);
    },
    TEST_TIMEOUT_MS
  );
});

describe("release lost push response recovery", () => {
  it(
    "keeps tag and promotion pause when remote already matches local tag OID",
    async () => {
      using dir = testWorkspace();
      const run = initRepo(dir.path);
      run("tag", "v0.9.0");
      const lost = fakeIo(dir.path, {
        pushTag: (): { code: number; stderr: string; stdout: string } => ({
          code: 1,
          stderr: "connection reset",
          stdout: "",
        }),
        readRemoteTag: (
          version: string
        ): { oid: string; status: "present" } => ({
          oid: gitOut(dir.path, ["rev-parse", `refs/tags/${version}`]),
          status: "present",
        }),
      });
      await startRelease(lost.io);
      const notes = join(lost.io.common, "life-release", "notes.md");
      await writeFile(notes, "Great release.");
      await completeRelease(lost.io, {
        audit: "safe",
        notesFile: notes,
        token: tokenFrom(lost.launches[0]?.brief),
        version: "v0.10.0",
      });
      expect(run("tag", "--list", "v0.10.0")).toBe("v0.10.0");
      expect(
        await Bun.file(join(lost.io.common, "life-promotion-paused")).exists()
      ).toBe(true);
    },
    TEST_TIMEOUT_MS
  );
});

const uncertainPushFixture = (
  cwd: string
): ReturnType<typeof fakeIo> & {
  setDetails: (next: ReturnType<ReleaseIo["readRemoteTagDetails"]>) => void;
  setRemote: (next: ReturnType<ReleaseIo["readRemoteTag"]>) => void;
} => {
  let remote: ReturnType<ReleaseIo["readRemoteTag"]> = {
    error: "dns failed",
    status: "unreadable",
  };
  let details: ReturnType<ReleaseIo["readRemoteTagDetails"]>;
  const ctx = fakeIo(cwd, {
    pushTag: (): { code: number; stderr: string; stdout: string } => ({
      code: 1,
      stderr: "timeout",
      stdout: "",
    }),
    readRemoteTag: (): ReturnType<ReleaseIo["readRemoteTag"]> => remote,
    readRemoteTagDetails: (): ReturnType<ReleaseIo["readRemoteTagDetails"]> =>
      details,
  });
  return {
    ...ctx,
    setDetails: (next: ReturnType<ReleaseIo["readRemoteTagDetails"]>): void => {
      details = next;
    },
    setRemote: (next: ReturnType<ReleaseIo["readRemoteTag"]>): void => {
      remote = next;
    },
  };
};

describe("uncertain push reconciliation", () => {
  it(
    "keeps local tag when remote is unreadable and reconciles matching or mismatched remote on retry",
    async () => {
      using dir = testWorkspace();
      const run = initRepo(dir.path);
      run("tag", "v0.9.0");
      const head = run("rev-parse", "HEAD");
      const fx = uncertainPushFixture(dir.path);
      await startRelease(fx.io);
      const notesPath = join(fx.io.common, "life-release", "notes.md");
      await writeFile(notesPath, "## Notes\n\n- Shipped.\n");
      const input = {
        audit: "safe",
        notesFile: notesPath,
        token: tokenFrom(fx.launches[0]?.brief),
        version: "v0.10.0",
      };

      await expect(completeRelease(fx.io, input)).rejects.toThrow("unknown");
      expect(run("tag", "--list", "v0.10.0")).toBe("v0.10.0");
      // Promotion pause stays active and a second start is refused during an uncertain push.
      expect(
        await Bun.file(join(fx.io.common, "life-promotion-paused")).exists()
      ).toBe(true);
      await expect(startRelease(fx.io)).rejects.toThrow(
        "v0.10.0 is still waiting for your approval in GitHub"
      );
      const expectedMsg = verifiedNotes(dir.path, "v0.10.0", head, ["v0.9.0"]);

      fx.setRemote({ oid: "deadbeef", status: "present" });
      fx.setDetails({
        isAnnotated: true,
        message: "Wrong",
        peeledCommit: head,
      });
      await expect(completeRelease(fx.io, input)).rejects.toThrow(
        "different tag message"
      );

      fx.setDetails({
        isAnnotated: true,
        message: expectedMsg,
        peeledCommit: head,
      });
      const done = await completeRelease(fx.io, input);
      expect(done.isPromotionPaused).toBe(true);
    },
    TEST_TIMEOUT_MS
  );
});

describe("speculative release notes reuse and invalidation", () => {
  it(
    "reuses verified speculative notes byte-for-byte on numeric vX.Y.0 without launching a second changelog agent",
    async () => {
      using dir = testWorkspace();
      const run = initRepo(dir.path);
      run("tag", "v0.9.0", "HEAD^");
      run("commit", "--allow-empty", "-m", "Candidate feature");
      const candidate = run("rev-parse", "HEAD");
      const { io, launches, pushes } = fakeIo(dir.path);

      const specStart = await startSpeculativeRelease(io, {
        candidate,
        verifierReceiptHash: "verifier-hash-1",
      });
      expect(specStart.intendedVersion).toBe("v0.10.0");
      expect(specStart.rcTag).toBe(`v0.10.0-rc.${candidate.slice(0, 8)}`);
      expect(specStart.reusedExisting).toBe(false);
      expect(launches).toHaveLength(1);

      const token = tokenFrom(launches[0]?.brief);
      const rawNotes = "## Highlights\n\n- Speculative signing works.\n";
      await writeFile(specStart.notesPath, rawNotes);
      const specDone = await completeSpeculativeRelease(io, {
        audit: "safe",
        notesFile: specStart.notesPath,
        token,
        version: specStart.rcTag,
      });
      expect(pushes).toStrictEqual([specStart.rcTag]);
      expect(
        await Bun.file(join(io.common, "life-promotion-paused")).exists()
      ).toBe(false);
      const savedSpec = await readSpeculative(io.common);
      expect(savedSpec?.notesSha256).toBe(specDone.notesSha256);

      // Now candidate lands on production with its patch tag.
      run("tag", "v0.9.1", candidate);
      run("update-ref", "refs/remotes/origin/production", candidate);
      const finalStart = await startRelease(io);
      expect(finalStart.reusedSpeculative).toBe(true);
      expect(finalStart.version).toBe("v0.10.0");
      expect(launches).toHaveLength(1);
      expect(pushes).toStrictEqual([specStart.rcTag, "v0.10.0"]);
      const verified = verifiedNotes(dir.path, "v0.10.0", candidate, [
        "v0.9.0",
      ]);
      expect(verified).toContain("Speculative signing works.");
      expect(await readSpeculative(io.common)).toBeUndefined();
    },
    TEST_TIMEOUT_MS
  );

  it(
    "invalidates speculative.json and falls back to normal post-promotion changelog when candidate changes after repair",
    async () => {
      using dir = testWorkspace();
      const run = initRepo(dir.path);
      run("tag", "v0.9.0", "HEAD^");
      run("commit", "--allow-empty", "-m", "Original candidate");
      const candidate = run("rev-parse", "HEAD");
      const { io, launches } = fakeIo(dir.path);

      const specStart = await startSpeculativeRelease(io, { candidate });
      await writeFile(specStart.notesPath, "Original notes.");
      await completeSpeculativeRelease(io, {
        audit: "safe",
        notesFile: specStart.notesPath,
        token: tokenFrom(launches[0]?.brief),
        version: specStart.rcTag,
      });

      // Repair produces a new commit C' !== C that lands on production.
      run("commit", "--allow-empty", "-m", "Repaired candidate");
      const repaired = run("rev-parse", "HEAD");
      run("tag", "v0.9.1", repaired);
      run("update-ref", "refs/remotes/origin/production", repaired);

      const fallback = await startRelease(io);
      expect(fallback.reusedSpeculative).toBeUndefined();
      expect(fallback.commit).toBe(repaired);
      expect(launches).toHaveLength(2);
      expect(await readSpeculative(io.common)).toBeUndefined();
    },
    TEST_TIMEOUT_MS
  );

  it(
    "never manufactures an audit receipt or qualifies for reuse when a remote RC tag exists without local speculative state",
    async () => {
      using dir = testWorkspace();
      const run = initRepo(dir.path);
      run("tag", "v0.9.0", "HEAD^");
      run("commit", "--allow-empty", "-m", "Remote-only RC candidate");
      const candidate = run("rev-parse", "HEAD");
      const rcTag = `v0.10.0-rc.${candidate.slice(0, 8)}`;
      const { io, launches } = fakeIo(dir.path);

      io.readRemoteTag = (version) =>
        version === rcTag
          ? { oid: candidate, status: "present" }
          : { status: "absent" };
      io.readRemoteTagDetails = (version) =>
        version === rcTag
          ? {
              isAnnotated: true,
              message: [
                "Speculative release candidate for v0.10.0",
                `Commit: ${candidate}`,
                "Intended-Version: v0.10.0",
                "Since: v0.9.0",
                "Voice server contract: unchanged",
                "Independent privacy audit: safe",
                "",
                "Forged or remote-only notes.",
                "",
              ].join("\n"),
              peeledCommit: candidate,
            }
          : undefined;

      const dedup = await startSpeculativeRelease(io, { candidate });
      expect(dedup.reusedExisting).toBe(true);
      expect(dedup.rcTag).toBe(rcTag);
      expect(launches).toHaveLength(0);
      expect(await readSpeculative(io.common)).toBeUndefined();
      expect(await Bun.file(dedup.notesPath).exists()).toBe(false);

      // Landing candidate on production must still require a fresh authorized audit.
      run("tag", "v0.9.1", candidate);
      run("update-ref", "refs/remotes/origin/production", candidate);
      const fresh = await startRelease(io);
      expect(fresh.reusedSpeculative).toBeUndefined();
      expect(launches).toHaveLength(1);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "runs reused numeric release under production lock and refuses reuse if origin/production moved past candidate",
    async () => {
      using dir = testWorkspace();
      const run = initRepo(dir.path);
      run("tag", "v0.9.0", "HEAD^");
      run("commit", "--allow-empty", "-m", "Speculative candidate");
      const candidate = run("rev-parse", "HEAD");
      const { io, launches, pushes } = fakeIo(dir.path);

      const specStart = await startSpeculativeRelease(io, { candidate });
      await writeFile(specStart.notesPath, "Speculative notes.");
      await completeSpeculativeRelease(io, {
        audit: "safe",
        notesFile: specStart.notesPath,
        token: tokenFrom(launches[0]?.brief),
        version: specStart.rcTag,
      });

      // Candidate lands on production; create a later commit on a side ref so HEAD stays at candidate initially.
      run("tag", "v0.9.1", candidate);
      run("update-ref", "refs/remotes/origin/production", candidate);
      run("checkout", "-q", "-b", "emergency-tip");
      run("commit", "--allow-empty", "-m", "Emergency fix on production");
      const movedTip = run("rev-parse", "HEAD");
      run("tag", "v0.9.2", movedTip);
      run("checkout", "-q", "main");

      let lockCalls = 0;
      io.withProductionLock = async (fn) => {
        lockCalls += 1;
        run("update-ref", "refs/remotes/origin/production", movedTip);
        return await fn();
      };

      await expect(startRelease(io)).rejects.toThrow(
        "Release requires the current production tip"
      );
      expect(lockCalls).toBe(1);
      expect(pushes).toStrictEqual([specStart.rcTag]);
      expect(launches).toHaveLength(1);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "reconciles an uncertain reused numeric tag push via locked startRelease and unpauses cleanly via resumePromotionIfPublished when absent",
    async () => {
      using dir = testWorkspace();
      const run = initRepo(dir.path);
      run("tag", "v0.9.0", "HEAD^");
      run("commit", "--allow-empty", "-m", "Candidate for uncertain push");
      const candidate = run("rev-parse", "HEAD");
      const { io, launches } = fakeIo(dir.path);

      const specStart = await startSpeculativeRelease(io, { candidate });
      await writeFile(specStart.notesPath, "Speculative notes.");
      await completeSpeculativeRelease(io, {
        audit: "safe",
        notesFile: specStart.notesPath,
        token: tokenFrom(launches[0]?.brief),
        version: specStart.rcTag,
      });
      run("tag", "v0.9.1", candidate);
      run("update-ref", "refs/remotes/origin/production", candidate);

      let lockCalls = 0;
      io.withProductionLock = async (fn) => {
        lockCalls += 1;
        return await fn();
      };
      io.pushTag = () => ({ code: 1, stderr: "connection reset", stdout: "" });
      io.readRemoteTag = () => ({ error: "offline", status: "unreadable" });

      await expect(startRelease(io)).rejects.toThrow(
        "Push outcome for v0.10.0 is unknown"
      );
      expect(lockCalls).toBe(1);
      expect(
        await Bun.file(join(io.common, "life-promotion-paused")).exists()
      ).toBe(true);
      const uncertain = await readPending(io.common);
      expect(uncertain?.pushUncertain).toBe(true);
      expect(uncertain?.reusedSpeculative).toBe(true);

      // Case 1: remote tag actually landed -> locked startRelease reconciles and finishes cleanly.
      const localTagMsg = run("tag", "-l", "--format=%(contents)", "v0.10.0");
      io.readRemoteTag = () => ({ oid: "deadbeef", status: "present" });
      io.readRemoteTagDetails = () => ({
        isAnnotated: true,
        message: localTagMsg,
        peeledCommit: candidate,
      });
      const recovered = await startRelease(io);
      expect(lockCalls).toBe(2);
      expect(recovered.reusedSpeculative).toBe(true);
      expect(recovered.version).toBe("v0.10.0");
      expect((await readPending(io.common))?.completedAt).toBeDefined();
      expect(await readSpeculative(io.common)).toBeUndefined();

      // Case 2: remote tag did NOT land -> resumePromotionIfPublished unpauses and cleans up.
      await writeFile(
        join(io.common, "life-release/pending.json"),
        JSON.stringify({
          changesFile: specStart.notesPath,
          commit: candidate,
          header: uncertain?.header,
          launchedAt: uncertain?.launchedAt,
          previous: "v0.9.0",
          pushUncertain: true,
          reusedSpeculative: true,
          version: "v0.10.0",
        })
      );
      io.readRemoteTag = () => ({ status: "absent" });
      const resumed = await resumePromotionIfPublished(io);
      expect(resumed).toEqual({ outcome: "unpublished", version: "v0.10.0" });
      expect(
        await Bun.file(join(io.common, "life-promotion-paused")).exists()
      ).toBe(false);
      expect(await readPending(io.common)).toBeUndefined();
    },
    TEST_TIMEOUT_MS
  );

  it(
    "preserves resumable approval path and alerts owner when automatic reconciliation finds a landed reused tag awaiting approval",
    async () => {
      using dir = testWorkspace();
      const run = initRepo(dir.path);
      run("tag", "v0.9.0", "HEAD^");
      run("commit", "--allow-empty", "-m", "Candidate for bg reconcile");
      const candidate = run("rev-parse", "HEAD");
      const { io, launches } = fakeIo(dir.path);
      const sentMails: { subject: string; text: string }[] = [];
      io.mail = (subject, text) => {
        sentMails.push({ subject, text });
        return true;
      };

      const specStart = await startSpeculativeRelease(io, { candidate });
      await writeFile(
        specStart.notesPath,
        "Speculative notes for bg recovery."
      );
      await completeSpeculativeRelease(io, {
        audit: "safe",
        notesFile: specStart.notesPath,
        token: tokenFrom(launches[0]?.brief),
        version: specStart.rcTag,
      });
      run("tag", "v0.9.1", candidate);
      run("update-ref", "refs/remotes/origin/production", candidate);

      io.pushTag = () => ({ code: 1, stderr: "connection reset", stdout: "" });
      io.readRemoteTag = () => ({ error: "offline", status: "unreadable" });
      await expect(startRelease(io)).rejects.toThrow(
        "Push outcome for v0.10.0 is unknown"
      );

      // Remote tag actually landed on origin, and GitHub workflow run is `waiting` for approval (readReleaseRun returns undefined).
      const localTagMsg = run("tag", "-l", "--format=%(contents)", "v0.10.0");
      io.readRemoteTag = () => ({ oid: "deadbeef", status: "present" });
      io.readRemoteTagDetails = () => ({
        isAnnotated: true,
        message: localTagMsg,
        peeledCommit: candidate,
      });
      io.readReleaseRun = () => undefined;

      // Background step reconciles pending state, clears speculative.json, and alerts owner once.
      const bgResult = await resumePromotionIfPublished(io);
      expect(bgResult).toBeUndefined();
      const reconciledPending = await readPending(io.common);
      expect(reconciledPending?.completedAt).toBeDefined();
      expect(reconciledPending?.awaitingApproval).toBe(true);
      expect(reconciledPending?.reusedSpeculative).toBe(true);
      expect(await readSpeculative(io.common)).toBeUndefined();
      expect(sentMails).toHaveLength(1);
      expect(sentMails[0]?.subject).toContain("v0.10.0");
      expect(sentMails[0]?.text).toContain("release-approve v0.10.0");

      // Another background tick does NOT duplicate the alert.
      await resumePromotionIfPublished(io);
      expect(sentMails).toHaveLength(1);

      // A different version is still refused while v0.10.0 awaits approval.
      await expect(startRelease(io, "v0.11.0")).rejects.toThrow(
        "v0.10.0 is still waiting for your approval in GitHub"
      );

      // Re-running `promote.sh release` (startRelease) resumes cleanly so promote.sh proceeds directly to `release-run.ts approve v0.10.0`.
      const resumedStart = await startRelease(io);
      expect(resumedStart.version).toBe("v0.10.0");
      expect(resumedStart.reusedSpeculative).toBe(true);

      // Once approved & published on GitHub, automatic resume unpauses promotion and clears awaitingApproval.
      io.readPublished = () => ["v0.9.0", "v0.10.0"];
      const publishedResume = await resumePromotionIfPublished(io);
      expect(publishedResume).toEqual({
        outcome: "published",
        version: "v0.10.0",
      });
      expect(
        await Bun.file(join(io.common, "life-promotion-paused")).exists()
      ).toBe(false);
      expect((await readPending(io.common))?.awaitingApproval).toBeUndefined();

      // Workflow failure clears the release pause -> subsequent startRelease does NOT re-select the failed tag.
      run("commit", "--allow-empty", "-m", "Next change after failure");
      const nextCommit = run("rev-parse", "HEAD");
      run("tag", "v0.10.1", nextCommit);
      run("update-ref", "refs/remotes/origin/production", nextCommit);
      io.readPublished = () => ["v0.9.0"];
      await writeFile(
        join(io.common, "life-release/pending.json"),
        JSON.stringify({
          awaitingApproval: true,
          awaitingTestFlight: true,
          changesFile: specStart.notesPath,
          commit: candidate,
          completedAt: "2026-12-28T00:00:00Z",
          header: reconciledPending?.header,
          launchedAt: reconciledPending?.launchedAt,
          previous: "v0.9.0",
          reusedSpeculative: true,
          version: "v0.10.0",
        })
      );
      await writeFile(
        join(io.common, "life-release/paused-promotion"),
        JSON.stringify({ version: "v0.10.0" })
      );
      await writeFile(join(io.common, "life-promotion-paused"), "");
      io.readReleaseRun = () => ({
        attempt: 1,
        isFailed: true,
        updatedAt: "2026-12-28T00:10:00Z",
        url: "https://github.com/owner/life/actions/runs/999",
      });
      const failedResume = await resumePromotionIfPublished(io);
      expect(failedResume).toEqual({
        outcome: "unpublished",
        version: "v0.10.0",
      });
      const afterFailure = await startRelease(io);
      expect(afterFailure.version).toBe("v0.11.0");
      expect(afterFailure.reusedSpeculative).toBeUndefined();

      // Manual abandonment (removing paused-promotion) also stops resuming the abandoned tag.
      await writeFile(
        join(io.common, "life-release/pending.json"),
        JSON.stringify({
          awaitingApproval: true,
          awaitingTestFlight: true,
          changesFile: specStart.notesPath,
          commit: candidate,
          completedAt: "2026-12-28T00:00:00Z",
          header: reconciledPending?.header,
          launchedAt: reconciledPending?.launchedAt,
          previous: "v0.9.0",
          reusedSpeculative: true,
          version: "v0.10.0",
        })
      );
      const afterAbandon = await startRelease(io);
      expect(afterAbandon.version).toBe("v0.11.0");
      expect(afterAbandon.reusedSpeculative).toBeUndefined();
    },
    TEST_TIMEOUT_MS
  );
});
