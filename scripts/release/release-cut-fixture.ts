import { join } from "node:path";

import { gitOut } from "@life/server/src/core/git";

import { execSyncResult } from "../shared/script-cli";
import type { ReleaseIo } from "./release-cut";

export const REPO_ROOT = join(import.meta.dir, "../..");
export const OWNER_EXECUTABLE = 0o700;
export const TEST_TIMEOUT_MS = 30_000;
const TOKEN_FLAG = /--token (?<token>[0-9a-f-]{36})/u;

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

export const initReleaseRepo = (
  cwd: string
): ((...args: string[]) => string) => {
  const run = (...args: string[]): string =>
    gitOut(cwd, [...TEST_GIT, ...args]);
  run("init", "-b", "main");
  run("commit", "--allow-empty", "-m", "Start");
  run("commit", "--allow-empty", "-m", "Second");
  run("update-ref", "refs/remotes/origin/production", "HEAD");
  return run;
};

export const fakeReleaseIo = (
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

export const tokenFrom = (brief: string | undefined): string =>
  TOKEN_FLAG.exec(brief ?? "")?.groups?.token ?? "";
