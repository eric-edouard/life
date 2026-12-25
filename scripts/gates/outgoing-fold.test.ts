// The pre-push hook's fold admission: Git's own merge, or main's tree as is when production holds only verified picks.
import { describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { execSyncResult } from "../shared/script-cli";
import { assertProductionFold } from "./outgoing";

const SHA_LENGTH = 40;
const FOLD_REFUSED = "A fold must merge production into main unchanged";
const ENV: Record<string, string | undefined> = {
  ...Bun.env,
  ...Object.fromEntries([
    ["GIT_AUTHOR_EMAIL", "test@example.test"],
    ["GIT_AUTHOR_NAME", "Test"],
    ["GIT_COMMITTER_EMAIL", "test@example.test"],
    ["GIT_COMMITTER_NAME", "Test"],
    ["GIT_CONFIG_GLOBAL", "/dev/null"],
    ["GIT_CONFIG_NOSYSTEM", "1"],
  ]),
};

interface FoldRepo extends AsyncDisposable {
  admits: (production: string, fold: string) => void;
  commitOf: (
    parent: string,
    file: string,
    text: string,
    message: string
  ) => string;
  fix: string;
  foldOf: (production: string, tree: string) => string;
  mainTree: string;
  mergedTreeOf: (production: string) => string;
  oneParentFold: string;
  pick: string;
  pickOf: (source: string) => string;
  pin: string;
}

/** A repo whose main fixed the batch's file after broken work, then changed it again; `pick` is that fix on the pin. */
const repoOf = async (): Promise<FoldRepo> => {
  const dir = await mkdtemp(join(tmpdir(), "life-fold-"));
  const git = (...args: string[]): string => {
    const res = execSyncResult(["git", ...args], { cwd: dir, env: ENV });
    if (res.code !== 0) {
      throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
    }
    return res.stdout.trim();
  };
  const commitOf = (
    parent: string,
    file: string,
    text: string,
    message: string
  ): string => {
    git("read-tree", parent);
    const blob = execSyncResult(["git", "hash-object", "-w", "--stdin"], {
      cwd: dir,
      env: ENV,
      stdin: text,
    }).stdout.trim();
    git("update-index", "--add", "--cacheinfo", `100644,${blob},${file}`);
    return git("commit-tree", git("write-tree"), "-p", parent, "-m", message);
  };
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "seed");
  const pin = commitOf(git("rev-parse", "HEAD"), "bad.md", "bad", "Batch");
  const broken = commitOf(pin, "broken.md", "broken", "Broken");
  const fix = commitOf(broken, "bad.md", "fixed", "Fix");
  const main = commitOf(fix, "bad.md", "fixed again", "Later");
  const pickOf = (source: string): string =>
    commitOf(pin, "bad.md", "fixed", `Fix\n\nPicked-from-main: ${source}`);
  return {
    admits: (production: string, fold: string): void =>
      assertProductionFold({ production }, main, fold, dir),
    commitOf,
    fix,
    foldOf: (production: string, tree: string): string =>
      git("commit-tree", tree, "-p", main, "-p", production, "-m", "Fold"),
    mainTree: git("rev-parse", `${main}^{tree}`),
    mergedTreeOf: (production: string): string =>
      git("merge-tree", "--write-tree", main, production).split("\n")[0] ?? "",
    oneParentFold: git(
      "commit-tree",
      git("rev-parse", `${main}^{tree}`),
      "-p",
      main,
      "-m",
      "Fold"
    ),
    pick: pickOf(fix),
    pickOf,
    pin,
    [Symbol.asyncDispose]: (): Promise<void> =>
      rm(dir, { force: true, recursive: true }),
  };
};

describe("outgoing fold admission: picks", () => {
  it("admits a pick-only production folded with main's tree, where Git's merge would conflict", async () => {
    await using repo = await repoOf();
    expect(() => repo.mergedTreeOf(repo.pick)).toThrow();
    expect(() =>
      repo.admits(repo.pick, repo.foldOf(repo.pick, repo.mainTree))
    ).not.toThrow();
  });

  it("refuses main's tree when one production commit is not a verified pick", async () => {
    await using repo = await repoOf();
    const emergency = repo.commitOf(repo.pick, "hotfix.md", "hotfix", "Hotfix");
    expect(() =>
      repo.admits(emergency, repo.foldOf(emergency, repo.mainTree))
    ).toThrow();
    const offMain = repo.pickOf("e".repeat(SHA_LENGTH));
    expect(() =>
      repo.admits(offMain, repo.foldOf(offMain, repo.mainTree))
    ).toThrow();
  });

  it("refuses main's tree when a commit carries the trailer but its content was edited", async () => {
    await using repo = await repoOf();
    const edited = repo.commitOf(
      repo.pin,
      "bad.md",
      "fixed, plus an emergency edit",
      `Fix\n\nPicked-from-main: ${repo.fix}`
    );
    expect(() =>
      repo.admits(edited, repo.foldOf(edited, repo.mainTree))
    ).toThrow();
  });

  it("admits a verified path-scoped pick and refuses a tampered one", async () => {
    await using repo = await repoOf();
    const scoped = repo.commitOf(
      repo.pin,
      "bad.md",
      "fixed",
      `Fix\n\nPicked-from-main: ${repo.fix}\nPicked-paths: bad.md`
    );
    expect(() =>
      repo.admits(scoped, repo.foldOf(scoped, repo.mainTree))
    ).not.toThrow();
    const tampered = repo.commitOf(
      repo.pin,
      "bad.md",
      "tampered",
      `Fix\n\nPicked-from-main: ${repo.fix}\nPicked-paths: bad.md`
    );
    expect(() =>
      repo.admits(tampered, repo.foldOf(tampered, repo.mainTree))
    ).toThrow();
    const magic = repo.commitOf(
      repo.pin,
      ":/bad.md",
      "fixed",
      `Fix\n\nPicked-from-main: ${repo.fix}\nPicked-paths: :/bad.md`
    );
    expect(() =>
      repo.admits(magic, repo.foldOf(magic, repo.mainTree))
    ).toThrow();
    const dupTrailer = repo.commitOf(
      repo.pin,
      "bad.md",
      "fixed",
      `Fix\n\nPicked-from-main: ${repo.fix}\nPicked-paths: bad.md,\nPicked-paths: other.md`
    );
    expect(() =>
      repo.admits(dupTrailer, repo.foldOf(dupTrailer, repo.mainTree))
    ).toThrow();
    const emptyTrailer = repo.commitOf(
      repo.pin,
      "bad.md",
      "fixed",
      `Fix\n\nPicked-from-main: ${repo.fix}\nPicked-paths:`
    );
    expect(() =>
      repo.admits(emptyTrailer, repo.foldOf(emptyTrailer, repo.mainTree))
    ).toThrow();
  });
});

describe("outgoing fold admission: merges", () => {
  it("still admits Git's own merge of an emergency fix, and only with both parents", async () => {
    await using repo = await repoOf();
    const side = repo.commitOf(repo.pin, "hotfix.md", "hotfix", "Hotfix");
    expect(() =>
      repo.admits(side, repo.foldOf(side, repo.mergedTreeOf(side)))
    ).not.toThrow();
    expect(() => repo.admits(repo.pick, repo.oneParentFold)).toThrow(
      FOLD_REFUSED
    );
  });
});
