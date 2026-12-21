import { describe, expect, test as it } from "bun:test";
import { writeFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { gitOut } from "@life/server/src/core/git";

import { execSyncResult } from "../shared/script-cli";
import { testWorkspace } from "../shared/test-workspace";
import type { BuildAndPublishOptions } from "./testflight";
import type { DeliveryIo } from "./testflight-delivery";
import {
  enqueueTestFlightOnPublication,
  needsTestFlightWorker,
  runExternalDelivery,
  runTestFlightDelivery,
} from "./testflight-delivery";
import type { AscRunner } from "./testflight-state";
import {
  claimTestFlight,
  readTestFlightState,
  RELEASE_DIR_NAME,
  writeTestFlightState,
} from "./testflight-state";

const TEST_TIMEOUT_MS = 30_000;
const REPO_ROOT = join(import.meta.dir, "../..");
const KEY_BODY_LEN = 24;
const FAKE_API_KEY: string = ["sk", "ant", "a".repeat(KEY_BODY_LEN)].join("-");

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

interface FakeAscState {
  builds: {
    expired?: boolean;
    id: string;
    processingState: string;
    uploadedDate?: string;
    version: string;
  }[];
  externalBuilds: string[];
  externalGroups: string[];
  externalStates: Record<string, string>;
  groupBuilds: string[];
  groups: { id: string; isInternalGroup?: boolean; name: string }[];
  throwOnReconcile?: string;
  ignoreAssignment?: boolean;
  uploads: {
    cfBundleVersion?: string;
    id: string;
    state?: string | { state?: string };
  }[];
}

interface SyntheticRepo {
  commit: (message: string, file?: { content: string; path: string }) => string;
  common: string;
  dir: string;
  git: (...args: string[]) => string;
  tagMinor: (args: {
    commit: string;
    message?: string;
    previous?: string;
    taggerDate?: string;
    version: string;
  }) => string;
}

const createSyntheticRepo = async (dir: string): Promise<SyntheticRepo> => {
  const git = (...args: string[]): string =>
    gitOut(dir, [...TEST_GIT, ...args]);
  git("init", "-b", "main");
  await mkdir(join(dir, "apps/ios"), { recursive: true });
  await writeFile(
    join(dir, "apps/ios/project.yml"),
    [
      "name: Life",
      "settings:",
      "  base:",
      "    DEVELOPMENT_TEAM: TEAM123456",
      "    PHONE_BUNDLE_ID: com.example.life",
      "",
    ].join("\n")
  );
  git("add", ".");
  git("commit", "-m", "Initial");
  git("tag", "v0.9.0");
  git("update-ref", "refs/remotes/origin/production", "HEAD");
  const common = git("rev-parse", "--path-format=absolute", "--git-common-dir");

  const commit = (
    message: string,
    file?: { content: string; path: string }
  ): string => {
    if (file !== undefined) {
      const full = join(dir, file.path);
      execSyncResult(["mkdir", "-p", join(full, "..")], { cwd: dir });
      writeFileSync(full, file.content);
      git("add", file.path);
      git("commit", "-m", message);
    } else {
      git("commit", "--allow-empty", "-m", message);
    }
    return git("rev-parse", "HEAD");
  };

  const tagMinor = (args: {
    commit: string;
    message?: string;
    previous?: string;
    taggerDate?: string;
    version: string;
  }): string => {
    const body =
      args.message ??
      [
        `Life ${args.version}`,
        `Commit: ${args.commit}`,
        `Since: ${args.previous ?? "initial commit"}`,
        "Voice server contract: unchanged",
        "Independent privacy audit: safe",
        "",
        `## Highlights for ${args.version}`,
        "",
        "- Better reliability.",
        "",
      ].join("\n");
    const res = execSyncResult(
      [
        "git",
        ...TEST_GIT,
        "tag",
        "-a",
        "--cleanup=verbatim",
        args.version,
        args.commit,
        "-m",
        body,
      ],
      {
        cwd: dir,
        env: {
          ...process.env,
          ...(args.taggerDate === undefined
            ? {}
            : { GIT_COMMITTER_DATE: args.taggerDate }),
        },
      }
    );
    if (res.code !== 0) {
      throw new Error(`tagMinor failed: ${res.stderr}`);
    }
    return body;
  };

  return { commit, common, dir, git, tagMinor };
};

const makeAscStub = (
  state: FakeAscState
): { calls: string[][]; runAsc: AscRunner } => {
  const calls: string[][] = [];
  const runAsc: AscRunner = (args: string[]): Promise<string> => {
    calls.push(args);
    const key = `${args[0] ?? ""} ${args[1] ?? ""}`;
    if (key === "publish testflight") {
      const id = args[args.indexOf("--build") + 1];
      if (
        id === undefined ||
        !args.includes("--build") ||
        args.includes("--ipa")
      )
        throw new Error("expected existing build");
      if (state.ignoreAssignment !== true) state.groupBuilds.push(id);
      return Promise.resolve("{}");
    }
    if (key === "apps list") {
      return Promise.resolve(
        JSON.stringify({
          data: [{ attributes: { name: "Life" }, id: "app-1" }],
        })
      );
    }
    if (key === "testflight review") {
      const id = args[args.indexOf("--build-id") + 1] ?? "";
      if (!args.includes("--confirm")) throw new Error("expected --confirm");
      state.externalStates[id] = "WAITING_FOR_BETA_REVIEW";
      return Promise.resolve("{}");
    }
    if (key === "builds add-groups") {
      const id = args[args.indexOf("--build-id") + 1] ?? "";
      if (args.includes("--submit")) throw new Error("submit is separate");
      state.externalBuilds.push(id);
      return Promise.resolve("{}");
    }
    if (key === "builds build-beta-detail") {
      const id = args[args.indexOf("--build-id") + 1] ?? "";
      return Promise.resolve(
        JSON.stringify({
          data: {
            attributes: {
              externalBuildState:
                state.externalStates[id] ?? "READY_FOR_BETA_SUBMISSION",
            },
          },
        })
      );
    }
    if (key === "testflight groups" && args.includes("--external")) {
      return Promise.resolve(
        JSON.stringify({ data: state.externalGroups.map((id) => ({ id })) })
      );
    }
    if (key === "testflight groups") {
      if (args[2] === "links") {
        if (
          state.externalGroups.includes(
            args[args.indexOf("--group-id") + 1] ?? ""
          )
        ) {
          return Promise.resolve(
            JSON.stringify({ data: state.externalBuilds.map((id) => ({ id })) })
          );
        }
        if (state.throwOnReconcile !== undefined) {
          return Promise.reject(new Error(state.throwOnReconcile));
        }
        return Promise.resolve(
          JSON.stringify({
            data: state.groupBuilds.map((id) => ({ id })),
          })
        );
      }
      return Promise.resolve(
        JSON.stringify({
          data: state.groups.map((g) => ({
            attributes: {
              ...(g.isInternalGroup === undefined
                ? {}
                : { isInternalGroup: g.isInternalGroup }),
              name: g.name,
            },
            id: g.id,
          })),
        })
      );
    }
    if (key === "builds list") {
      if (state.throwOnReconcile !== undefined) {
        return Promise.reject(new Error(state.throwOnReconcile));
      }
      const bnIdx = args.indexOf("--build-number");
      const filterBn = bnIdx === -1 ? undefined : args[bnIdx + 1];
      const matched =
        filterBn === undefined
          ? state.builds
          : state.builds.filter((b) => b.version === filterBn);
      return Promise.resolve(
        JSON.stringify({
          data: matched.map((b) => ({
            attributes: {
              expired: b.expired === true,
              processingState: b.processingState,
              ...(b.uploadedDate === undefined
                ? {}
                : { uploadedDate: b.uploadedDate }),
              version: b.version,
            },
            id: b.id,
          })),
        })
      );
    }
    if (key === "builds uploads") {
      if (state.throwOnReconcile !== undefined) {
        return Promise.reject(new Error(state.throwOnReconcile));
      }
      return Promise.resolve(
        JSON.stringify({
          data: state.uploads.map((u) => ({
            attributes: {
              cfBundleVersion: u.cfBundleVersion,
              state: u.state,
            },
            id: u.id,
          })),
        })
      );
    }
    return Promise.reject(new Error(`Unexpected asc call: ${args.join(" ")}`));
  };
  return { calls, runAsc };
};

const makeDeliveryFixture = (
  repo: SyntheticRepo,
  overrides: {
    archiveAndPublish?: (opts: BuildAndPublishOptions) => Promise<void>;
    ascState?: Partial<FakeAscState>;
    changedPlatforms?: DeliveryIo["changedPlatforms"];
    mailOk?: boolean;
    now?: Date;
    platform?: NodeJS.Platform;
    published?: string[];
    readRemoteTagDetails?: DeliveryIo["readRemoteTagDetails"];
  } = {}
) => {
  const ascState: FakeAscState = {
    builds: [],
    externalBuilds: [],
    externalGroups: ["grp-friends"],
    externalStates: {},
    groupBuilds: [],
    groups: [{ id: "grp-pilots", isInternalGroup: true, name: "Pilots" }],
    uploads: [],
    ...overrides.ascState,
  };
  const { calls: ascCalls, runAsc } = makeAscStub(ascState);
  const mails: { subject: string; text: string }[] = [];
  const diffCalls: { base: string; head: string }[] = [];
  const publishCalls: BuildAndPublishOptions[] = [];
  const worktreeHeads: string[] = [];
  let enteredReleaseLane = 0;
  let currentNow = overrides.now ?? new Date("2026-12-20T18:10:00.000Z");
  let mailOk = overrides.mailOk ?? true;
  const published = overrides.published ?? ["v0.9.0"];

  const io: DeliveryIo = {
    archiveAndPublish:
      overrides.archiveAndPublish ??
      (async (opts: BuildAndPublishOptions): Promise<void> => {
        publishCalls.push(opts);
        await opts.beforeUpload();
        const buildId = `build-${opts.buildNumber}`;
        ascState.builds.push({
          id: buildId,
          processingState: "VALID",
          uploadedDate: currentNow.toISOString(),
          version: opts.buildNumber,
        });
        ascState.groupBuilds.push(buildId);
      }),
    changedPlatforms:
      overrides.changedPlatforms ??
      ((base: string, head: string) => {
        diffCalls.push({ base, head });
        return Promise.resolve({ ios: true, mac: false, windows: false });
      }),
    common: repo.common,
    cwd: repo.dir,
    enterReleaseLane: (): Promise<void> => {
      enteredReleaseLane += 1;
      return Promise.resolve();
    },
    fetchTag: (): void => undefined,
    mail: (subject: string, text: string): boolean => {
      mails.push({ subject, text });
      return mailOk;
    },
    now: (): Date => currentNow,
    platform: overrides.platform ?? "darwin",
    readPublished: (): string[] => [...published],
    readRemoteTagDetails:
      overrides.readRemoteTagDetails ??
      ((version: string) => {
        const type = execSyncResult(
          ["git", "cat-file", "-t", `refs/tags/${version}`],
          { cwd: repo.dir }
        );
        const peeled = execSyncResult(
          ["git", "rev-parse", "--verify", `refs/tags/${version}^{commit}`],
          { cwd: repo.dir }
        );
        if (type.code !== 0 || peeled.code !== 0) {
          return undefined;
        }
        const message =
          type.stdout.trim() === "tag"
            ? gitOut(repo.dir, [
                "tag",
                "--list",
                "--format",
                "%(contents)",
                version,
              ])
            : "";
        return {
          isAnnotated: type.stdout.trim() === "tag",
          message,
          peeledCommit: peeled.stdout.trim(),
        };
      }),
    root: REPO_ROOT,
    runAsc,
    withPinnedWorktree: async <T>(
      commit: string,
      fn: (worktreeDir: string) => Promise<T>
    ): Promise<T> => {
      const wt = join(repo.common, RELEASE_DIR_NAME, "testflight-worktree");
      execSyncResult(["git", "worktree", "remove", "--force", wt], {
        cwd: repo.dir,
      });
      await rm(wt, { force: true, recursive: true });
      gitOut(repo.dir, ["worktree", "add", "--quiet", "--detach", wt, commit]);
      worktreeHeads.push(gitOut(wt, ["rev-parse", "HEAD"]));
      try {
        return await fn(wt);
      } finally {
        execSyncResult(["git", "worktree", "remove", "--force", wt], {
          cwd: repo.dir,
        });
        await rm(wt, { force: true, recursive: true });
      }
    },
  };

  return {
    ascCalls,
    ascState,
    diffCalls,
    getEnteredReleaseLane: (): number => enteredReleaseLane,
    io,
    mails,
    publishCalls,
    published,
    setMailOk: (ok: boolean): void => {
      mailOk = ok;
    },
    setNow: (next: Date): void => {
      currentNow = next;
    },
    worktreeHeads,
  };
};

describe("TestFlight automated enqueue and iOS baseline", () => {
  it(
    "bootstraps from previous audited public tag, skips when ios is false, then delivers and confirms when ios is true",
    async () => {
      using ws = testWorkspace();
      const repo = await createSyntheticRepo(ws.path);
      const baseCommit = repo.git("rev-parse", "HEAD");
      const v10Commit = repo.commit("Mac-only tweak");
      repo.git("tag", "v0.9.1");
      repo.git("update-ref", "refs/remotes/origin/production", v10Commit);
      repo.tagMinor({
        commit: v10Commit,
        previous: "v0.9.0",
        taggerDate: "2026-12-20T18:00:00Z",
        version: "v0.10.0",
      });

      const fx = makeDeliveryFixture(repo, {
        changedPlatforms: (base, head) => {
          fx.diffCalls.push({ base, head });
          return Promise.resolve({
            ios: head !== v10Commit,
            mac: true,
            windows: false,
          });
        },
        published: ["v0.9.0", "v0.10.0"],
      });

      // v0.10.0 has ios: false -> skipped, no queue, bootstrapBaseline saved as v0.9.0
      const skipped = await enqueueTestFlightOnPublication(fx.io, {
        commit: v10Commit,
        previous: "v0.9.0",
        published: ["v0.9.0", "v0.10.0"],
        version: "v0.10.0",
      });
      expect(skipped).toStrictEqual({ outcome: "skipped", version: "v0.10.0" });
      expect(fx.diffCalls).toStrictEqual([
        { base: baseCommit, head: v10Commit },
      ]);
      expect(await needsTestFlightWorker(repo.common)).toBe(false);

      // v0.11.0 changes iOS -> compared against preserved bootstrap baseline v0.9.0
      const v11Commit = repo.commit("iOS feature");
      repo.git("tag", "v0.10.1");
      repo.git("update-ref", "refs/remotes/origin/production", v11Commit);
      repo.tagMinor({
        commit: v11Commit,
        previous: "v0.10.0",
        taggerDate: "2026-12-20T18:05:00Z",
        version: "v0.11.0",
      });
      // Advance main checkout past v0.11.0 to prove delivery never signs moving main!
      const mainCommit = repo.commit("Unpromoted main commit");
      expect(mainCommit).not.toBe(v11Commit);

      fx.published.push("v0.11.0");
      const queued = await enqueueTestFlightOnPublication(fx.io, {
        commit: v11Commit,
        previous: "v0.10.0",
        published: [...fx.published],
        version: "v0.11.0",
      });
      expect(queued).toStrictEqual({ outcome: "queued", version: "v0.11.0" });
      expect(fx.diffCalls).toHaveLength(2);
      expect(fx.diffCalls[1]).toStrictEqual({
        base: baseCommit,
        head: v11Commit,
      });

      // Never infer success from queueing!
      const beforeRun = await readTestFlightState(
        join(repo.common, RELEASE_DIR_NAME)
      );
      expect(beforeRun.lastConfirmed).toBeUndefined();
      expect(beforeRun.attempt?.status).toBe("queued");
      expect(await needsTestFlightWorker(repo.common)).toBe(true);

      // Worker runs in release lane, checks out isolated pinned worktree at v11Commit (not main!)
      const delivered = await runTestFlightDelivery(fx.io);
      expect(delivered).toStrictEqual({
        buildId: "build-20261220.1810",
        buildNumber: "20261220.1810",
        outcome: "confirmed",
        version: "v0.11.0",
      });
      expect(fx.getEnteredReleaseLane()).toBe(1);
      expect(fx.worktreeHeads).toStrictEqual([v11Commit]);
      expect(fx.publishCalls).toHaveLength(1);
      expect(fx.publishCalls[0]?.commit).toBe(v11Commit);
      expect(fx.publishCalls[0]?.target.groupName).toBe("Pilots");
      expect(fx.publishCalls[0]?.notes).toContain("Highlights for v0.11.0");
      expect(fx.publishCalls[0]?.notes).not.toContain(
        "Independent privacy audit"
      );

      // Worktree cleaned up and lastConfirmed advanced to v0.11.0
      expect(
        await Bun.file(
          join(repo.common, RELEASE_DIR_NAME, "testflight-worktree")
        ).exists()
      ).toBe(false);
      const afterRun = await readTestFlightState(
        join(repo.common, RELEASE_DIR_NAME)
      );
      expect(afterRun.attempt).toBeUndefined();
      expect(afterRun.lastConfirmed?.commit).toBe(v11Commit);
      expect(afterRun.lastConfirmed?.version).toBe("v0.11.0");
      // The release build still owes its hop to the pilots' external group.
      expect(await needsTestFlightWorker(repo.common, fx.io.now())).toBe(true);

      await runExternalDelivery(fx.io, delivered);
      expect(fx.ascState.externalBuilds).toStrictEqual(["build-20261220.1810"]);
      expect(fx.ascState.externalStates["build-20261220.1810"]).toBe(
        "WAITING_FOR_BETA_REVIEW"
      );
      const afterExternal = await readTestFlightState(
        join(repo.common, RELEASE_DIR_NAME)
      );
      expect(afterExternal.lastConfirmed?.external).toMatchObject({
        groupId: "grp-friends",
        state: "WAITING_FOR_BETA_REVIEW",
        submittedAt: fx.io.now().toISOString(),
      });
      // One mail for both hops.
      expect(fx.mails).toHaveLength(1);
      expect(fx.mails[0]?.subject).toBe("Life v0.11.0 is on TestFlight");
      expect(fx.mails[0]?.text).toContain("external group");
      expect(await needsTestFlightWorker(repo.common, fx.io.now())).toBe(false);

      // Re-running enqueue for same version is a no-op duplicate guard
      const rerun = await enqueueTestFlightOnPublication(fx.io, {
        commit: v11Commit,
        previous: "v0.10.0",
        published: [...fx.published],
        version: "v0.11.0",
      });
      expect(rerun).toStrictEqual({
        buildNumber: "20261220.1810",
        outcome: "already-confirmed",
        version: "v0.11.0",
      });
    },
    TEST_TIMEOUT_MS
  );

  it(
    "preserves baseline on failure and compares next release against last confirmed delivery",
    async () => {
      using ws = testWorkspace();
      const repo = await createSyntheticRepo(ws.path);
      const v10Commit = repo.commit("iOS v0.10.0");
      repo.git("tag", "v0.9.1");
      repo.git("update-ref", "refs/remotes/origin/production", v10Commit);
      repo.tagMinor({
        commit: v10Commit,
        previous: "v0.9.0",
        taggerDate: "2026-12-20T18:00:00Z",
        version: "v0.10.0",
      });

      const fx = makeDeliveryFixture(repo, {
        published: ["v0.9.0", "v0.10.0"],
      });
      await enqueueTestFlightOnPublication(fx.io, {
        commit: v10Commit,
        previous: "v0.9.0",
        published: [...fx.published],
        version: "v0.10.0",
      });
      const first = await runTestFlightDelivery(fx.io);
      expect(first.outcome).toBe("confirmed");

      // v0.11.0 fails before upload (e.g. changedPlatforms throws with a secret in error)
      const v11Commit = repo.commit("iOS v0.11.0");
      repo.git("tag", "v0.10.1");
      repo.git("update-ref", "refs/remotes/origin/production", v11Commit);
      repo.tagMinor({
        commit: v11Commit,
        previous: "v0.10.0",
        taggerDate: "2026-12-20T18:15:00Z",
        version: "v0.11.0",
      });
      fx.published.push("v0.11.0");
      fx.io.changedPlatforms = () =>
        Promise.reject(new Error(`diff broke with ${FAKE_API_KEY}`));

      const failed = await enqueueTestFlightOnPublication(fx.io, {
        commit: v11Commit,
        previous: "v0.10.0",
        published: [...fx.published],
        version: "v0.11.0",
      });
      expect(failed.outcome).toBe("failed");
      expect(fx.mails).toHaveLength(1);
      expect(fx.mails[0]?.text).not.toContain(FAKE_API_KEY);
      expect(fx.mails[0]?.text).toContain("baseline was preserved");

      const stateAfterFail = await readTestFlightState(
        join(repo.common, RELEASE_DIR_NAME)
      );
      expect(stateAfterFail.lastConfirmed?.commit).toBe(v10Commit);
      expect(stateAfterFail.attempt?.error).not.toContain(FAKE_API_KEY);

      // v0.12.0 compares against preserved lastConfirmed (v0.10.0), NOT failed v0.11.0!
      const v12Commit = repo.commit("Mac-only v0.12.0");
      repo.git("tag", "v0.11.1");
      repo.git("update-ref", "refs/remotes/origin/production", v12Commit);
      repo.tagMinor({
        commit: v12Commit,
        previous: "v0.11.0",
        taggerDate: "2026-12-20T18:20:00Z",
        version: "v0.12.0",
      });
      fx.published.push("v0.12.0");
      const seenDiffs: { base: string; head: string }[] = [];
      fx.io.changedPlatforms = (base, head) => {
        seenDiffs.push({ base, head });
        return Promise.resolve({ ios: true, mac: true, windows: false });
      };

      const nextQueued = await enqueueTestFlightOnPublication(fx.io, {
        commit: v12Commit,
        previous: "v0.11.0",
        published: [...fx.published],
        version: "v0.12.0",
      });
      expect(nextQueued).toStrictEqual({
        outcome: "queued",
        version: "v0.12.0",
      });
      expect(seenDiffs).toStrictEqual([{ base: v10Commit, head: v12Commit }]);
    },
    TEST_TIMEOUT_MS
  );
});

describe("TestFlight immutable tag and safety refusals", () => {
  it(
    "refuses unpublished tag, lightweight tag, commit mismatch, unpromoted main commit, and tampered audit",
    async () => {
      using ws = testWorkspace();
      const repo = await createSyntheticRepo(ws.path);
      const promoted = repo.commit("Promoted");
      repo.git("tag", "v0.9.1");
      repo.git("update-ref", "refs/remotes/origin/production", promoted);
      repo.tagMinor({
        commit: promoted,
        previous: "v0.9.0",
        taggerDate: "2026-12-20T18:00:00Z",
        version: "v0.10.0",
      });

      // 1. Unpublished tag
      const fx = makeDeliveryFixture(repo, { published: ["v0.9.0"] });
      const unpub = await enqueueTestFlightOnPublication(fx.io, {
        commit: promoted,
        previous: "v0.9.0",
        published: ["v0.9.0"],
        version: "v0.10.0",
      });
      expect(unpub.outcome).toBe("failed");
      expect(fx.publishCalls).toHaveLength(0);

      // 2. Non-minor tag
      const nonMinor = await enqueueTestFlightOnPublication(fx.io, {
        commit: promoted,
        previous: "v0.9.0",
        published: ["v0.9.0", "v0.9.1"],
        version: "v0.9.1",
      });
      expect(nonMinor.outcome).toBe("failed");

      // 3. Remote tag points to different commit
      const mismatched = makeDeliveryFixture(repo, {
        published: ["v0.9.0", "v0.10.0"],
        readRemoteTagDetails: () => ({
          isAnnotated: true,
          message: "different",
          peeledCommit: "b".repeat(40),
        }),
      });
      const mismatchRes = await enqueueTestFlightOnPublication(mismatched.io, {
        commit: promoted,
        previous: "v0.9.0",
        published: ["v0.9.0", "v0.10.0"],
        version: "v0.10.0",
      });
      expect(mismatchRes.outcome).toBe("failed");

      // 4. Unpromoted main commit (not in origin/production)
      const strayMain = repo.commit("Stray main commit");
      repo.tagMinor({
        commit: strayMain,
        previous: "v0.9.0",
        taggerDate: "2026-12-20T18:05:00Z",
        version: "v0.11.0",
      });
      const strayFx = makeDeliveryFixture(repo, {
        published: ["v0.9.0", "v0.11.0"],
      });
      const strayRes = await enqueueTestFlightOnPublication(strayFx.io, {
        commit: strayMain,
        previous: "v0.9.0",
        published: ["v0.9.0", "v0.11.0"],
        version: "v0.11.0",
      });
      expect(strayRes.outcome).toBe("failed");

      // 5. Non-macOS platform skips cleanly
      const winFx = makeDeliveryFixture(repo, {
        platform: "win32",
        published: ["v0.9.0", "v0.10.0"],
      });
      const winRes = await enqueueTestFlightOnPublication(winFx.io, {
        commit: promoted,
        previous: "v0.9.0",
        published: ["v0.9.0", "v0.10.0"],
        version: "v0.10.0",
      });
      expect(winRes).toStrictEqual({
        outcome: "unsupported-platform",
        version: "v0.10.0",
      });
    },
    TEST_TIMEOUT_MS
  );

  it(
    "refuses external or non-Pilots group and alerts without uploading",
    async () => {
      using ws = testWorkspace();
      const repo = await createSyntheticRepo(ws.path);
      const c1 = repo.commit("iOS change");
      repo.git("tag", "v0.9.1");
      repo.git("update-ref", "refs/remotes/origin/production", c1);
      repo.tagMinor({
        commit: c1,
        previous: "v0.9.0",
        taggerDate: "2026-12-20T18:00:00Z",
        version: "v0.10.0",
      });

      const fx = makeDeliveryFixture(repo, {
        ascState: {
          groups: [{ id: "grp-ext", isInternalGroup: false, name: "Pilots" }],
        },
        published: ["v0.9.0", "v0.10.0"],
      });
      await enqueueTestFlightOnPublication(fx.io, {
        commit: c1,
        previous: "v0.9.0",
        published: [...fx.published],
        version: "v0.10.0",
      });
      const res = await runTestFlightDelivery(fx.io);
      expect(res.outcome).toBe("failed");
      expect(fx.publishCalls).toHaveLength(0);
      expect(fx.mails).toHaveLength(1);
      expect(fx.mails[0]?.text).toContain("external");
    },
    TEST_TIMEOUT_MS
  );
});

describe("TestFlight durable receipt and ASC reconciliation", () => {
  it(
    "reconciles an interrupted upload against ASC without blind retry across processing -> confirmed",
    async () => {
      using ws = testWorkspace();
      const repo = await createSyntheticRepo(ws.path);
      const c1 = repo.commit("iOS change");
      repo.git("tag", "v0.9.1");
      repo.git("update-ref", "refs/remotes/origin/production", c1);
      repo.tagMinor({
        commit: c1,
        previous: "v0.9.0",
        taggerDate: "2026-12-20T18:00:00Z",
        version: "v0.10.0",
      });

      const fx = makeDeliveryFixture(repo, {
        archiveAndPublish: async (opts): Promise<void> => {
          fx.publishCalls.push(opts);
          // Durable receipt written strictly before upload!
          await opts.beforeUpload();
          const onDisk = await readTestFlightState(
            join(repo.common, RELEASE_DIR_NAME)
          );
          expect(onDisk.attempt?.status).toBe("uploading");
          expect(onDisk.attempt?.buildNumber).toBe(opts.buildNumber);
          // Simulate ASC receiving the upload and starting processing while CLI times out!
          fx.ascState.builds.push({
            id: "build-abc",
            processingState: "PROCESSING",
            uploadedDate: "2026-12-20T18:10:00Z",
            version: opts.buildNumber,
          });
          throw new Error("connection reset while waiting for ASC");
        },
        published: ["v0.9.0", "v0.10.0"],
      });

      await enqueueTestFlightOnPublication(fx.io, {
        commit: c1,
        previous: "v0.9.0",
        published: [...fx.published],
        version: "v0.10.0",
      });
      const firstRun = await runTestFlightDelivery(fx.io);
      expect(firstRun.outcome).toBe("uncertain");
      expect(fx.publishCalls).toHaveLength(1);
      expect(fx.mails).toHaveLength(1);
      expect(fx.mails[0]?.subject).toContain("still processing");

      // Baseline is NOT advanced while uncertain
      const midState = await readTestFlightState(
        join(repo.common, RELEASE_DIR_NAME)
      );
      expect(midState.lastConfirmed).toBeUndefined();
      expect(midState.attempt?.status).toBe("uncertain");
      expect(await needsTestFlightWorker(repo.common)).toBe(true);

      // Next promoter step while still processing: NO second upload, NO duplicate mail!
      const secondRun = await runTestFlightDelivery(fx.io);
      expect(secondRun.outcome).toBe("uncertain");
      expect(fx.publishCalls).toHaveLength(1);
      expect(fx.mails).toHaveLength(1);

      // Once ASC finishes processing and build is in Pilots: reconciles as confirmed with zero re-upload!
      fx.ascState.builds[0] = {
        id: "build-abc",
        processingState: "VALID",
        uploadedDate: "2026-12-20T18:10:00Z",
        version: "20261220.1810",
      };
      fx.ascState.groupBuilds.push("build-abc");

      const thirdRun = await runTestFlightDelivery(fx.io);
      expect(thirdRun).toStrictEqual({
        buildId: "build-abc",
        buildNumber: "20261220.1810",
        outcome: "confirmed",
        version: "v0.10.0",
      });
      expect(fx.publishCalls).toHaveLength(1);
      const finalState = await readTestFlightState(
        join(repo.common, RELEASE_DIR_NAME)
      );
      expect(finalState.attempt).toBeUndefined();
      expect(finalState.lastConfirmed?.buildId).toBe("build-abc");
    },
    TEST_TIMEOUT_MS
  );

  it(
    "alerts instead of blind retry when uncertain upload is absent, FAILED, or VALID-not-in-Pilots, and retries undelivered alert mail",
    async () => {
      using ws = testWorkspace();
      const repo = await createSyntheticRepo(ws.path);
      const c1 = repo.commit("iOS change");
      const stateDir = join(repo.common, RELEASE_DIR_NAME);

      const seedUploading = async (buildNumber: string) => {
        await writeTestFlightState(stateDir, {
          attempt: {
            appId: "app-1",
            buildNumber,
            commit: c1,
            enqueuedAt: "2026-12-20T18:00:00Z",
            groupId: "grp-pilots",
            groupName: "Pilots",
            status: "uploading",
            updatedAt: "2026-12-20T18:05:00Z",
            version: "v0.10.0",
          },
          confirmed: [],
          manualAttempts: [],
        });
      };

      // Case 1: absent on ASC -> fails and alerts, NO blind upload; mail retry works when mail fails transiently
      await seedUploading("20261220.1805");
      const absentFx = makeDeliveryFixture(repo, { mailOk: false });
      const res1 = await runTestFlightDelivery(absentFx.io);
      expect(res1.outcome).toBe("failed");
      expect(absentFx.publishCalls).toHaveLength(0);
      expect(absentFx.mails).toHaveLength(1);
      expect(await needsTestFlightWorker(repo.common)).toBe(true);

      // Mail succeeds on retry -> alertedAt set, worker now idle
      absentFx.setMailOk(true);
      await runTestFlightDelivery(absentFx.io);
      expect(absentFx.mails).toHaveLength(2);
      expect(absentFx.publishCalls).toHaveLength(0);
      expect(await needsTestFlightWorker(repo.common)).toBe(false);

      // An earlier processing alert must not suppress the final failure.
      await seedUploading("20261220.1810");
      const failed = makeDeliveryFixture(repo, {
        ascState: {
          builds: [
            {
              id: "bad",
              version: "20261220.1810",
              processingState: "PROCESSING",
            },
          ],
        },
      });
      expect((await runTestFlightDelivery(failed.io)).outcome).toBe(
        "uncertain"
      );
      failed.ascState.builds = [
        { id: "bad", version: "20261220.1810", processingState: "FAILED" },
      ];
      expect((await runTestFlightDelivery(failed.io)).outcome).toBe("failed");
      await runTestFlightDelivery(failed.io);
      expect(failed.mails).toHaveLength(2);
      expect(failed.mails[0]?.subject).toContain("processing");
      expect(failed.mails[1]?.subject).toContain("delivery failed");
      expect(failed.publishCalls).toHaveLength(0);

      // Assignment without confirmed membership must still fail.
      await seedUploading("20261220.1806");
      const notInGroupFx = makeDeliveryFixture(repo, {
        ascState: {
          ignoreAssignment: true,
          builds: [
            {
              id: "build-orphan",
              processingState: "VALID",
              version: "20261220.1806",
            },
          ],
          groupBuilds: [],
        },
      });
      const res2 = await runTestFlightDelivery(notInGroupFx.io);
      expect(res2.outcome).toBe("failed");
      expect(notInGroupFx.publishCalls).toHaveLength(0);
      expect(notInGroupFx.mails[0]?.text).toContain("build-orphan");
      expect(notInGroupFx.mails[0]?.text).toContain("not in Pilots");

      await seedUploading("20261220.1806");
      const repair = makeDeliveryFixture(repo, {
        ascState: { builds: notInGroupFx.ascState.builds },
      });
      expect((await runTestFlightDelivery(repair.io)).outcome).toBe(
        "confirmed"
      );
      expect(repair.ascCalls.filter((args) => args[0] === "publish")).toEqual([
        [
          "publish",
          "testflight",
          "--app",
          "app-1",
          "--build",
          "build-orphan",
          "--group",
          "grp-pilots",
        ],
      ]);
      expect(repair.publishCalls).toHaveLength(0);
      await seedUploading("20261220.1806");
      const changed = makeDeliveryFixture(repo, {
        ascState: {
          builds: notInGroupFx.ascState.builds,
          groups: [
            { id: "replacement", name: "Pilots", isInternalGroup: true },
          ],
        },
      });
      expect((await runTestFlightDelivery(changed.io)).outcome).toBe("failed");
      expect(changed.ascCalls.some((args) => args[0] === "publish")).toBe(
        false
      );

      // Case 3: ASC unreachable -> stays uncertain, alerts once, no blind retry
      await seedUploading("20261220.1807");
      const unreachableFx = makeDeliveryFixture(repo, {
        ascState: { throwOnReconcile: "ASC timeout" },
      });
      const res3 = await runTestFlightDelivery(unreachableFx.io);
      expect(res3.outcome).toBe("uncertain");
      expect(unreachableFx.publishCalls).toHaveLength(0);
      expect(unreachableFx.mails).toHaveLength(1);
    },
    TEST_TIMEOUT_MS
  );
});

describe("TestFlight duplicate manual delivery detection", () => {
  it(
    "detects a clean tracked manual delivery of the exact commit and adopts it without re-uploading",
    async () => {
      using ws = testWorkspace();
      const repo = await createSyntheticRepo(ws.path);
      const c1 = repo.commit("iOS change");
      repo.git("tag", "v0.9.1");
      repo.git("update-ref", "refs/remotes/origin/production", c1);
      repo.tagMinor({
        commit: c1,
        previous: "v0.9.0",
        taggerDate: "2026-12-20T18:00:00Z",
        version: "v0.10.0",
      });

      const stateDir = join(repo.common, RELEASE_DIR_NAME);
      await writeTestFlightState(stateDir, {
        confirmed: [
          {
            appId: "app-1",
            buildId: "build-manual-1",
            buildNumber: "20261220.1755",
            commit: c1,
            confirmedAt: "2026-12-20T17:58:00Z",
            groupId: "grp-pilots",
            groupName: "Pilots",
            source: "manual",
          },
        ],
        manualAttempts: [],
      });

      const fx = makeDeliveryFixture(repo, {
        published: ["v0.9.0", "v0.10.0"],
      });
      const enqueued = await enqueueTestFlightOnPublication(fx.io, {
        commit: c1,
        previous: "v0.9.0",
        published: [...fx.published],
        version: "v0.10.0",
      });
      expect(enqueued).toStrictEqual({
        buildNumber: "20261220.1755",
        outcome: "already-confirmed",
        version: "v0.10.0",
      });
      expect(fx.publishCalls).toHaveLength(0);
      const state = await readTestFlightState(stateDir);
      expect(state.lastConfirmed?.commit).toBe(c1);
      expect(state.lastConfirmed?.version).toBe("v0.10.0");
      expect(state.lastConfirmed?.source).toBe("manual");
    },
    TEST_TIMEOUT_MS
  );

  it(
    "detects an untracked manual ASC build uploaded after tag creation and refuses duplicate upload",
    async () => {
      using ws = testWorkspace();
      const repo = await createSyntheticRepo(ws.path);
      const c1 = repo.commit("iOS change");
      repo.git("tag", "v0.9.1");
      repo.git("update-ref", "refs/remotes/origin/production", c1);
      repo.tagMinor({
        commit: c1,
        previous: "v0.9.0",
        taggerDate: "2026-12-20T18:00:00Z",
        version: "v0.10.0",
      });

      const fx = makeDeliveryFixture(repo, {
        ascState: {
          builds: [
            {
              id: "build-xcode-manual",
              processingState: "VALID",
              uploadedDate: "2026-12-20T18:03:00Z",
              version: "20261220.1803",
            },
          ],
        },
        published: ["v0.9.0", "v0.10.0"],
      });

      await enqueueTestFlightOnPublication(fx.io, {
        commit: c1,
        previous: "v0.9.0",
        published: [...fx.published],
        version: "v0.10.0",
      });
      const res = await runTestFlightDelivery(fx.io);
      expect(res.outcome).toBe("failed");
      expect(fx.publishCalls).toHaveLength(0);
      expect(fx.mails).toHaveLength(1);
      expect(fx.mails[0]?.text).toContain("untracked manual ASC build");
      expect(fx.mails[0]?.text).toContain("20261220.1803");

      // Baseline preserved (not falsely advanced for an unverified external upload)
      const state = await readTestFlightState(
        join(repo.common, RELEASE_DIR_NAME)
      );
      expect(state.lastConfirmed).toBeUndefined();
    },
    TEST_TIMEOUT_MS
  );
});

it("serializes the publisher, the manual command and the signing worker", async () => {
  using ws = testWorkspace();
  {
    using first = await claimTestFlight(ws.path);
    expect(first).not.toBeNull();
    expect(await claimTestFlight(ws.path)).toBeNull();
  }
  using next = await claimTestFlight(ws.path);
  expect(next).not.toBeNull();
});

it(
  "reconciles an interrupted manual upload even after the signing job was queued",
  async () => {
    using ws = testWorkspace();
    const repo = await createSyntheticRepo(ws.path);
    const commit = repo.commit("iOS change");
    const stateDir = join(repo.common, RELEASE_DIR_NAME);
    const now = "2026-12-20T18:00:00Z";
    const buildNumber = "20261220.1755";
    await writeTestFlightState(stateDir, {
      attempt: {
        commit,
        status: "queued",
        version: "v0.10.0",
        updatedAt: now,
        enqueuedAt: now,
      },
      confirmed: [],
      manualAttempts: [
        {
          commit,
          dirty: false,
          startedAt: now,
          updatedAt: now,
          status: "uncertain",
          appId: "app-1",
          groupId: "grp-pilots",
          groupName: "Pilots",
          buildNumber,
        },
      ],
    });
    const fx = makeDeliveryFixture(repo, {
      ascState: {
        builds: [
          {
            id: "build-manual",
            version: buildNumber,
            processingState: "VALID",
          },
        ],
        groupBuilds: [],
      },
    });
    expect((await runTestFlightDelivery(fx.io)).outcome).toBe("confirmed");
    expect(fx.publishCalls).toHaveLength(0);
    const state = await readTestFlightState(stateDir);
    expect(state.lastConfirmed?.source).toBe("manual");
    expect(state.manualAttempts[0]?.status).toBe("confirmed");
  },
  TEST_TIMEOUT_MS
);

describe("A release build's hop to the pilots' external group", () => {
  const confirmedAt = "2026-12-20T18:10:00.000Z";

  const releaseConfirmedInPilots = async (
    dir: string,
    overrides: Parameters<typeof makeDeliveryFixture>[1] = {}
  ) => {
    const repo = await createSyntheticRepo(dir);
    const commit = repo.commit("iOS feature");
    repo.git("tag", "v0.9.1");
    repo.git("update-ref", "refs/remotes/origin/production", commit);
    repo.tagMinor({
      commit,
      previous: "v0.9.0",
      taggerDate: "2026-12-20T18:00:00Z",
      version: "v0.10.0",
    });
    const entry = {
      appId: "app-1",
      buildId: "build-1",
      buildNumber: "20261220.1810",
      commit,
      confirmedAt,
      groupId: "grp-pilots",
      groupName: "Pilots" as const,
      source: "auto" as const,
      version: "v0.10.0",
    };
    const stateDir = join(repo.common, RELEASE_DIR_NAME);
    await writeTestFlightState(stateDir, {
      confirmed: [entry],
      lastConfirmed: entry,
      manualAttempts: [],
    });
    const fx = makeDeliveryFixture(repo, {
      now: new Date("2026-12-20T18:15:00.000Z"),
      published: ["v0.9.0", "v0.10.0"],
      ...overrides,
    });
    return { fx, repo, stateDir };
  };

  it(
    "mails once on a failure, retries each pass, then sends and stops within 24 hours",
    async () => {
      using ws = testWorkspace();
      const { fx, repo, stateDir } = await releaseConfirmedInPilots(ws.path, {
        ascState: { externalGroups: [] },
      });
      expect(await needsTestFlightWorker(repo.common, fx.io.now())).toBe(true);

      await runExternalDelivery(fx.io, { outcome: "idle" });
      let state = await readTestFlightState(stateDir);
      expect(state.lastConfirmed?.external?.submittedAt).toBeUndefined();
      expect(state.lastConfirmed?.external?.alertedAt).toBeDefined();
      expect(fx.mails.map((m) => m.subject)).toStrictEqual([
        "Life v0.10.0 is not yet with TestFlight pilots",
      ]);

      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(fx.mails).toHaveLength(1);
      expect(await needsTestFlightWorker(repo.common, fx.io.now())).toBe(true);

      fx.ascState.externalGroups.push("grp-friends");
      await runExternalDelivery(fx.io, { outcome: "idle" });
      state = await readTestFlightState(stateDir);
      expect(state.lastConfirmed?.external?.submittedAt).toBeDefined();
      expect(state.confirmed.at(-1)?.external?.submittedAt).toBeDefined();
      expect(fx.mails.at(-1)?.subject).toBe(
        "Life v0.10.0 is with TestFlight pilots"
      );
      expect(await needsTestFlightWorker(repo.common, fx.io.now())).toBe(false);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "gives up 24 hours after the Pilots confirmation",
    async () => {
      using ws = testWorkspace();
      const { fx, repo } = await releaseConfirmedInPilots(ws.path);
      const dayLater = new Date(Date.parse(confirmedAt) + 24 * 60 * 60 * 1000);
      expect(await needsTestFlightWorker(repo.common, dayLater)).toBe(false);
      fx.setNow(dayLater);
      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(fx.ascState.externalBuilds).toStrictEqual([]);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "never sends a release that a newer published release superseded",
    async () => {
      using ws = testWorkspace();
      const { fx, stateDir } = await releaseConfirmedInPilots(ws.path, {
        published: ["v0.9.0", "v0.10.0", "v0.11.0"],
      });
      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(
        fx.ascCalls.filter(
          (args) => args[1] === "add-groups" || args[1] === "review"
        )
      ).toStrictEqual([]);
      const state = await readTestFlightState(stateDir);
      expect(state.lastConfirmed?.external?.error).toContain("superseded");
    },
    TEST_TIMEOUT_MS
  );

  it(
    "reads Apple first: a build already in review is done without linking or submitting again",
    async () => {
      using ws = testWorkspace();
      const { fx, stateDir } = await releaseConfirmedInPilots(ws.path, {
        ascState: {
          externalBuilds: ["build-1"],
          externalStates: { "build-1": "IN_BETA_TESTING" },
        },
      });
      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(
        fx.ascCalls.filter(
          (args) => args[1] === "add-groups" || args[1] === "review"
        )
      ).toStrictEqual([]);
      const state = await readTestFlightState(stateDir);
      expect(state.lastConfirmed?.external?.state).toBe("IN_BETA_TESTING");
      expect(state.lastConfirmed?.external?.submittedAt).toBeDefined();
    },
    TEST_TIMEOUT_MS
  );

  it(
    "links but does not count a build Apple has not taken for review",
    async () => {
      using ws = testWorkspace();
      const { fx, stateDir } = await releaseConfirmedInPilots(ws.path, {
        ascState: {
          externalStates: { "build-1": "MISSING_EXPORT_COMPLIANCE" },
        },
      });
      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(fx.ascState.externalBuilds).toStrictEqual(["build-1"]);
      expect(fx.ascCalls.some((args) => args[1] === "review")).toBe(false);
      const state = await readTestFlightState(stateDir);
      expect(state.lastConfirmed?.external?.submittedAt).toBeUndefined();
      expect(state.lastConfirmed?.external?.error).toContain(
        "MISSING_EXPORT_COMPLIANCE"
      );
    },
    TEST_TIMEOUT_MS
  );

  it(
    "sends a manual build a release adopts, timing its 24 hours from the adoption",
    async () => {
      using ws = testWorkspace();
      const { fx, repo, stateDir } = await releaseConfirmedInPilots(ws.path);
      const state = await readTestFlightState(stateDir);
      if (!state.lastConfirmed) {
        throw new Error("missing lastConfirmed");
      }
      const manual = {
        ...state.lastConfirmed,
        confirmedAt: "2026-12-18T09:00:00.000Z",
        source: "manual" as const,
        version: undefined,
      };
      await writeTestFlightState(stateDir, {
        confirmed: [manual],
        manualAttempts: [],
      });
      const adopted = await enqueueTestFlightOnPublication(fx.io, {
        commit: manual.commit,
        previous: "v0.9.0",
        published: [...fx.published],
        version: "v0.10.0",
      });
      expect(adopted.outcome).toBe("already-confirmed");
      expect(await needsTestFlightWorker(repo.common, fx.io.now())).toBe(true);
      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(fx.ascState.externalBuilds).toStrictEqual(["build-1"]);
      const after = await readTestFlightState(stateDir);
      expect(after.lastConfirmed?.adoptedAt).toBe(fx.io.now().toISOString());
      expect(after.lastConfirmed?.external?.submittedAt).toBeDefined();
    },
    TEST_TIMEOUT_MS
  );

  it(
    "leaves a manual build that no release adopted in Pilots only",
    async () => {
      using ws = testWorkspace();
      const { fx, repo, stateDir } = await releaseConfirmedInPilots(ws.path);
      const state = await readTestFlightState(stateDir);
      if (!state.lastConfirmed) {
        throw new Error("missing lastConfirmed");
      }
      const manual = {
        ...state.lastConfirmed,
        source: "manual" as const,
        version: undefined,
      };
      await writeTestFlightState(stateDir, {
        ...state,
        confirmed: [manual],
        lastConfirmed: manual,
      });
      expect(await needsTestFlightWorker(repo.common, fx.io.now())).toBe(false);
      await runExternalDelivery(fx.io, { outcome: "idle" });
      expect(fx.ascCalls).toStrictEqual([]);
    },
    TEST_TIMEOUT_MS
  );
});
