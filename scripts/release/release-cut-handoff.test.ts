import { describe, expect, test as it } from "bun:test";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { execSyncResult } from "../shared/script-cli";
import { testWorkspace } from "../shared/test-workspace";
import {
  completeRelease,
  resumePromotionIfPublished,
  scrubReleaseText,
  startRelease,
} from "./release-cut";
import {
  fakeReleaseIo as fakeIo,
  initReleaseRepo as initRepo,
  OWNER_EXECUTABLE,
  REPO_ROOT,
  TEST_TIMEOUT_MS,
  tokenFrom,
} from "./release-cut-fixture";

const KEY_BODY_LEN = 24;
const FAKE_API_KEY: string = ["sk", "ant", "a".repeat(KEY_BODY_LEN)].join("-");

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
      // regression case: scrub-name-before-curly-apostrophe
      await expect(
        scrubReleaseText("Nothing until Test Ana’s match.", REPO_ROOT, {
          ...Bun.env,
          LANG: undefined,
          LC_ALL: "C",
        })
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

      // It started the repair agent once; later steps enqueue again in silence, until one ends in a recorded outcome.
      const repairs = (): typeof launches =>
        launches.filter(({ title }) => title === "TestFlight repair");
      const mailed = mails.length;
      expect(repairs().map(({ role }) => role)).toStrictEqual(["coordinate"]);
      expect(repairs()[0]?.brief).toContain("corrupt state");
      await resumePromotionIfPublished(io);
      expect(repairs()).toHaveLength(1);
      expect(mails).toHaveLength(mailed);
      io.enqueuePilots = enqueuePilots;
      await resumePromotionIfPublished(io);
      await resumePromotionIfPublished(io);
      expect(triggered).toHaveLength(4);
    },
    TEST_TIMEOUT_MS
  );
});
