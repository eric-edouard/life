import { writeFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { gitOut } from "@life/server/src/core/git";

import { execSyncResult } from "../../shared/script-cli";
import type { BuildAndPublishOptions } from "../testflight";
import type { DeliveryIo } from "../testflight-delivery";
import type { AscRunner } from "../testflight-state";
import { RELEASE_DIR_NAME } from "../testflight-state";

export const TEST_TIMEOUT_MS = 30_000;
export const REPO_ROOT = join(import.meta.dir, "../../..");
const KEY_BODY_LEN = 24;
export const FAKE_API_KEY: string = [
  "sk",
  "ant",
  "a".repeat(KEY_BODY_LEN),
].join("-");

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

export interface FakeAscState {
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
  ignoreAssignment?: boolean;
  throwOnReconcile?: string;
  uploads: {
    cfBundleVersion?: string;
    id: string;
    state?: string | { state?: string };
  }[];
}

export interface SyntheticRepo {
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

export const createSyntheticRepo = async (
  dir: string
): Promise<SyntheticRepo> => {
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

const handleAscTestflightGroups = (
  state: FakeAscState,
  args: string[]
): Promise<string> => {
  if (args.includes("--external")) {
    return Promise.resolve(
      JSON.stringify({ data: state.externalGroups.map((id) => ({ id })) })
    );
  }
  if (args[2] === "links") {
    if (
      state.externalGroups.includes(args[args.indexOf("--group-id") + 1] ?? "")
    ) {
      return Promise.resolve(
        JSON.stringify({ data: state.externalBuilds.map((id) => ({ id })) })
      );
    }
    if (state.throwOnReconcile !== undefined) {
      return Promise.reject(new Error(state.throwOnReconcile));
    }
    return Promise.resolve(
      JSON.stringify({ data: state.groupBuilds.map((id) => ({ id })) })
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
};

const handleAscBuilds = (
  state: FakeAscState,
  key: string,
  args: string[]
): Promise<string> | undefined => {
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
          attributes: { cfBundleVersion: u.cfBundleVersion, state: u.state },
          id: u.id,
        })),
      })
    );
  }
  return undefined;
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
      ) {
        throw new Error("expected existing build");
      }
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
    if (key === "testflight groups") {
      return handleAscTestflightGroups(state, args);
    }
    const buildReply = handleAscBuilds(state, key, args);
    if (buildReply !== undefined) {
      return buildReply;
    }
    return Promise.reject(new Error(`Unexpected asc call: ${args.join(" ")}`));
  };
  return { calls, runAsc };
};

export const makeDeliveryFixture = (
  repo: SyntheticRepo,
  overrides: {
    archiveAndPublish?: (opts: BuildAndPublishOptions) => Promise<void>;
    ascState?: Partial<FakeAscState>;
    changedPlatforms?: DeliveryIo["changedPlatforms"];
    launcherOk?: () => boolean;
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
  const launches: { brief: string; title: string }[] = [];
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
    launchAgent: (brief: string, title: string): void => {
      launches.push({ brief, title });
      if (overrides.launcherOk?.() === false) {
        throw new Error("no launcher");
      }
    },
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
    launches,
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
