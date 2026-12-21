import { describe, expect, test as it } from "bun:test";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { gitOut } from "@life/server/src/core/git";

import { execSyncResult } from "../shared/script-cli";
import { testWorkspace } from "../shared/test-workspace";
import type { ReleaseIo } from "./release-cut";
import {
  completeRelease,
  resumePromotionIfPublished,
  scrubReleaseText,
  startRelease,
} from "./release-cut";
import { cancelRelease, releaseRun, writeFakeGh } from "./release-gh-fixture";
import {
  readPublished,
  readReleaseRunFromGitHub,
  verifiedNotes,
} from "./release-notes";

const REPO_ROOT = join(import.meta.dir, "../..");
const OWNER_EXECUTABLE = 0o700;
const TEST_TIMEOUT_MS = 30_000;
const TOKEN_FLAG = /--token (?<token>[0-9a-f-]{36})/u;
const KEY_BODY_LEN = 24;
const FAKE_API_KEY: string = ["sk", "ant", "a".repeat(KEY_BODY_LEN)].join("-");
const PR_TIMELINE = 200;

const TEST_GIT = [
  "-c",
  "user.name=Test",
  "-c",
  "user.email=test@example.test",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "tag.gpgSign=false",
];

const initRepo = (cwd: string): ((...args: string[]) => string) => {
  const run = (...args: string[]): string =>
    gitOut(cwd, [...TEST_GIT, ...args]);
  run("init", "-b", "main");
  run("commit", "--allow-empty", "-m", "Start");
  run("commit", "--allow-empty", "-m", "Second");
  run("update-ref", "refs/remotes/origin/production", "HEAD");
  return run;
};

const fakeIo = (
  cwd: string,
  overrides: Partial<ReleaseIo> = {}
): {
  io: ReleaseIo;
  launches: { brief: string; role: string; title: string }[];
  pushes: string[];
} => {
  const common = gitOut(cwd, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  const launches: { brief: string; role: string; title: string }[] = [];
  const pushes: string[] = [];
  const io: ReleaseIo = {
    common,
    createTag: (version: string, commit: string, messageFile: string): void => {
      gitOut(cwd, [
        ...TEST_GIT,
        "tag",
        "-a",
        "--cleanup=verbatim",
        version,
        commit,
        "-F",
        messageFile,
      ]);
    },
    cwd,
    deleteLocalTag: (version: string): void => {
      execSyncResult(["git", "tag", "-d", version], { cwd });
    },
    hasLauncher: (): boolean => true,
    launchAgent: (brief: string, title: string, role: "changelog"): string => {
      launches.push({ brief, role, title });
      return "thread-fake-1";
    },
    mail: (): boolean => true,
    now: (): string => "2026-12-17T07:00:00.000Z",
    pushTag: (
      version: string
    ): { code: number; stderr: string; stdout: string } => {
      pushes.push(version);
      return { code: 0, stderr: "", stdout: "" };
    },
    readPrTitles: (): Map<number, string> => new Map(),
    readIsPrepareSucceeded: (): boolean => false,
    readPublished: (): string[] => ["v0.9.0"],
    readReleaseRun: (): undefined => undefined,
    readRemoteTag: (): { status: "absent" } => ({ status: "absent" }),
    readRemoteTagDetails: (): undefined => undefined,
    root: REPO_ROOT,
    scrubNotes: async (): Promise<void> => {
      await Promise.resolve();
    },
    ...overrides,
  };
  return { io, launches, pushes };
};

const tokenFrom = (brief: string | undefined): string =>
  TOKEN_FLAG.exec(brief ?? "")?.groups?.token ?? "";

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

describe("release notes privacy scrub", () => {
  it(
    "scrubs credentials and synthetic truth personal traces before tagging",
    async () => {
      await expect(
        scrubReleaseText("Clean public release notes.", REPO_ROOT)
      ).resolves.toBeUndefined();
      await expect(
        scrubReleaseText(`Leaked token ${FAKE_API_KEY}`, REPO_ROOT)
      ).rejects.toThrow("privacy scrub");
      await expect(
        scrubReleaseText("Fixed messaging for Test Ana.", REPO_ROOT)
      ).rejects.toThrow("privacy scrub");
      await expect(
        scrubReleaseText("Contact owner@example.com for help.", REPO_ROOT)
      ).rejects.toThrow("privacy scrub");
    },
    TEST_TIMEOUT_MS
  );
});

describe("promote.sh lock retention", () => {
  it(
    "keeps the lock directory alive while the command body runs and cleans up on exit",
    async () => {
      using dir = testWorkspace();
      const repoDir = join(dir.path, "repo");
      const stateDir = join(dir.path, "state");
      const binDir = join(dir.path, "bin");
      const homeDir = join(dir.path, "home");
      await Promise.all([
        mkdir(repoDir, { recursive: true }),
        mkdir(stateDir, { recursive: true }),
        mkdir(binDir, { recursive: true }),
        mkdir(homeDir, { recursive: true }),
      ]);
      initRepo(repoDir);
      const fakeBun = join(binDir, "bun");
      await writeFile(
        fakeBun,
        '#!/bin/sh\n[ -d "$LIFE_PROMOTION_STATE/lock" ] || exit 42\nexit 0\n'
      );
      await chmod(fakeBun, OWNER_EXECUTABLE);
      const res = execSyncResult(
        ["zsh", join(REPO_ROOT, "tools/promote.sh"), "approve"],
        {
          env: Object.fromEntries([
            ["HOME", homeDir],
            ["LIFE_PROMOTION_ROOT", repoDir],
            ["LIFE_PROMOTION_STATE", stateDir],
            ["LIFE_RELEASE_REPO", repoDir],
            ["PATH", `${binDir}:/usr/bin:/bin`],
          ]),
        }
      );
      expect(res.code).toBe(0);
      expect(await Bun.file(join(stateDir, "lock", "pid")).exists()).toBe(
        false
      );
    },
    TEST_TIMEOUT_MS
  );

  it(
    "runs promote.sh testflight on its own lock independently of promotion's lock",
    async () => {
      using dir = testWorkspace();
      const repoDir = join(dir.path, "repo");
      const stateDir = join(dir.path, "state");
      const binDir = join(dir.path, "bin");
      const homeDir = join(dir.path, "home");
      await Promise.all([
        mkdir(repoDir, { recursive: true }),
        mkdir(join(stateDir, "lock"), { recursive: true }),
        mkdir(binDir, { recursive: true }),
        mkdir(homeDir, { recursive: true }),
      ]);
      initRepo(repoDir);
      // Simulate promotion actively holding $ST/lock with our live PID.
      await writeFile(join(stateDir, "lock", "pid"), `${process.pid}\n`);
      const fakeBun = join(binDir, "bun");
      await writeFile(
        fakeBun,
        '#!/bin/sh\n[ -d "$LIFE_PROMOTION_STATE/testflight.lock" ] || exit 43\n[ "$2" = "run" ] || exit 44\nexit 0\n'
      );
      await chmod(fakeBun, OWNER_EXECUTABLE);
      const res = execSyncResult(
        ["zsh", join(REPO_ROOT, "tools/promote.sh"), "testflight"],
        {
          env: Object.fromEntries([
            ["HOME", homeDir],
            ["LIFE_PROMOTION_ROOT", repoDir],
            ["LIFE_PROMOTION_STATE", stateDir],
            ["LIFE_RELEASE_REPO", repoDir],
            ["PATH", `${binDir}:/usr/bin:/bin`],
          ]),
        }
      );
      expect(res.code, res.stderr).toBe(0);
      expect(
        await Bun.file(join(stateDir, "testflight.lock", "pid")).exists()
      ).toBe(false);
      // Promotion's lock remained untouched.
      expect(await Bun.file(join(stateDir, "lock", "pid")).exists()).toBe(true);
    },
    TEST_TIMEOUT_MS
  );
});

describe("release publication TestFlight handoff", () => {
  it(
    "triggers enqueuePilots once on new tag publication, ignores legacy pending.json and failed workflows, and respects owner pause",
    async () => {
      using dir = testWorkspace();
      const run = initRepo(dir.path);
      run("tag", "v0.9.0");
      const head = run("rev-parse", "HEAD");
      const published = ["v0.9.0"];
      const triggered: { commit: string; version: string }[] = [];
      const mails: string[] = [];

      const { io, launches } = fakeIo(dir.path, {
        mail: (subject: string): boolean => {
          mails.push(subject);
          return true;
        },
        enqueuePilots: (info): Promise<void> => {
          triggered.push({ commit: info.commit, version: info.version });
          return Promise.resolve();
        },
        readPublished: (): string[] => [...published],
      });

      // Legacy pending.json from an already-published release without awaitingTestFlight never triggers.
      await mkdir(join(io.common, "life-release"), { recursive: true });
      await writeFile(
        join(io.common, "life-release", "pending.json"),
        JSON.stringify({
          changesFile: "/tmp/old.md",
          commit: head,
          completedAt: "2026-12-16T00:00:00Z",
          header: "Life v0.9.0",
          launchedAt: "2026-12-16T00:00:00Z",
          version: "v0.9.0",
        })
      );
      expect(await resumePromotionIfPublished(io)).toBeUndefined();
      expect(triggered).toHaveLength(0);

      // New release cut sets awaitingTestFlight and triggers once on publication while resuming promotion.
      await startRelease(io);
      const notesPath = join(io.common, "life-release", "notes.md");
      await writeFile(notesPath, "Release body.");
      await completeRelease(io, {
        audit: "safe",
        notesFile: notesPath,
        token: tokenFrom(launches[0]?.brief),
        version: "v0.10.0",
      });
      expect(await resumePromotionIfPublished(io)).toBeUndefined();
      expect(triggered).toHaveLength(0);

      published.push("v0.10.0");
      expect(await resumePromotionIfPublished(io)).toStrictEqual({
        outcome: "published",
        version: "v0.10.0",
      });
      expect(triggered).toStrictEqual([{ commit: head, version: "v0.10.0" }]);
      expect(
        await Bun.file(join(io.common, "life-promotion-paused")).exists()
      ).toBe(false);
      // Second call does not re-trigger.
      expect(await resumePromotionIfPublished(io)).toBeUndefined();
      expect(triggered).toHaveLength(1);

      // Owner-paused release still triggers enqueuePilots without lifting owner pause.
      const pausedPath = join(io.common, "life-promotion-paused");
      await writeFile(pausedPath, "");
      run("tag", "v0.10.1");
      await startRelease(io);
      await completeRelease(io, {
        audit: "safe",
        notesFile: notesPath,
        token: tokenFrom(launches[1]?.brief),
        version: "v0.11.0",
      });
      published.push("v0.11.0");
      expect(await resumePromotionIfPublished(io)).toBeUndefined();
      expect(await Bun.file(pausedPath).exists()).toBe(true);
      expect(triggered).toHaveLength(2);
      expect(triggered[1]).toStrictEqual({ commit: head, version: "v0.11.0" });

      // A failed run resumes promotion. A successful rerun of the same tag still delivers once.
      await rm(pausedPath);
      run("tag", "v0.11.1");
      await startRelease(io);
      await completeRelease(io, {
        audit: "safe",
        notesFile: notesPath,
        token: tokenFrom(launches[2]?.brief),
        version: "v0.12.0",
      });
      io.readReleaseRun = () => ({
        attempt: 1,
        isFailed: true,
        updatedAt: "2026-12-17T06:55:00Z",
        url: "https://example.test/run/2",
      });
      expect(await resumePromotionIfPublished(io)).toStrictEqual({
        outcome: "unpublished",
        version: "v0.12.0",
      });
      expect(triggered).toHaveLength(2);

      published.push("v0.12.0");
      const enqueuePilots = io.enqueuePilots;
      io.enqueuePilots = () => Promise.resolve("pending" as const);
      await resumePromotionIfPublished(io);
      expect(triggered).toHaveLength(2);
      io.enqueuePilots = enqueuePilots;
      await resumePromotionIfPublished(io);
      await resumePromotionIfPublished(io);
      expect(triggered).toHaveLength(3);
      expect(triggered[2]).toStrictEqual({ commit: head, version: "v0.12.0" });

      // Unexpected enqueuePilots throw does NOT prevent promotion from resuming and alerts owner.
      io.readReleaseRun = () => undefined;
      run("tag", "v0.12.1");
      await startRelease(io);
      await completeRelease(io, {
        audit: "safe",
        notesFile: notesPath,
        token: tokenFrom(launches[3]?.brief),
        version: "v0.13.0",
      });
      io.enqueuePilots = (): Promise<void> =>
        Promise.reject(new Error("corrupt state"));
      published.push("v0.13.0");
      expect(await resumePromotionIfPublished(io)).toStrictEqual({
        outcome: "published",
        version: "v0.13.0",
      });
      expect(await Bun.file(pausedPath).exists()).toBe(false);
      expect(
        mails.some((subject) => subject.includes("v0.13.0 TestFlight enqueue"))
      ).toBe(true);
    },
    TEST_TIMEOUT_MS
  );
});
