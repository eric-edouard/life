import { afterAll, describe, expect, it, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitOut } from "@life/server/src/core/git";
import { swiftTargetsOf } from "./check-swift-targets";
import {
  checkLaneOf,
  hasPassed,
  hasPassedWhole,
  macPushTargetsOf,
  readCheckChanges,
  readCleanTree,
  recordPassed,
  reusablePreflightOf,
  swiftSkipReason,
} from "./check-trees";

const parent = mkdtempSync(join(tmpdir(), "check-trees-"));
afterAll((): void => rmSync(parent, { force: true, recursive: true }));

const RECORDED_TREE_COUNT = 60;

test("a clean tree that passed is known to every worktree; a dirty one never is", (): void => {
  const repo = join(parent, "repo");
  gitOut(parent, ["init", "-q", repo]);
  gitOut(repo, ["config", "user.email", "test@example.test"]);
  gitOut(repo, ["config", "user.name", "Test"]);
  // Untracked files count even when status would hide them.
  gitOut(repo, ["config", "status.showUntrackedFiles", "no"]);
  writeFileSync(join(repo, "a.txt"), "a");
  gitOut(repo, ["add", "."]);
  gitOut(repo, ["commit", "-qm", "a"]);

  const tree = readCleanTree(repo) as string;
  expect(tree).toBe(gitOut(repo, ["rev-parse", "HEAD^{tree}"]));
  expect(hasPassed(repo, tree, false)).toBe(false);
  recordPassed(repo, tree, false);
  expect(hasPassed(repo, tree, false)).toBe(true);
  // A scoped pass does not cover a landing, which needs the whole check; a whole one covers both.
  expect(hasPassed(repo, tree, true)).toBe(false);
  recordPassed(repo, tree, true);
  expect(hasPassed(repo, tree, true)).toBe(true);
  recordPassed(repo, tree, false);
  expect(hasPassed(repo, tree, true)).toBe(true);

  const other = join(parent, "other");
  gitOut(repo, ["worktree", "add", "-q", other]);
  expect(readCleanTree(other)).toBe(tree);
  expect(hasPassed(other, tree, true)).toBe(true);

  writeFileSync(join(repo, "b.txt"), "b");
  expect(readCleanTree(repo)).toBeNull();

  // Nothing rolls out: the merge door reads a head's whole pass however many trees passed since.
  for (let i = 0; i < RECORDED_TREE_COUNT; i += 1) {
    recordPassed(repo, `t${i}`, false);
  }
  expect(hasPassed(repo, tree, true)).toBe(true);
  expect(hasPassedWhole(repo, tree)).toBe(true);
  // A scoped pass is no merge evidence.
  expect(hasPassedWhole(repo, "t59")).toBe(false);
  expect(hasPassedWhole(repo, "never-passed")).toBe(false);
  // regression case: has-passed-whole-needs-swift
  recordPassed(repo, "no-swift", {
    full: true,
    platform: "darwin",
    swift: false,
  });
  expect(hasPassedWhole(repo, "no-swift")).toBe(true);
  expect(hasPassedWhole(repo, "no-swift", { swift: true })).toBe(false);
  recordPassed(repo, "linux", { full: true, platform: "linux", swift: true });
  expect(hasPassedWhole(repo, "linux", { swift: true })).toBe(false);
  recordPassed(repo, "mac", { full: true, platform: "darwin", swift: true });
  expect(hasPassedWhole(repo, "mac", { swift: true })).toBe(true);
});

test("macOS --full runs Swift unconditionally, and non-macOS / swift-skipped / malformed records cannot satisfy a macOS full check", (): void => {
  const repo = join(parent, "repo-meta");
  gitOut(parent, ["init", "-q", repo]);
  gitOut(repo, ["config", "user.email", "test@example.test"]);
  gitOut(repo, ["config", "user.name", "Test"]);
  writeFileSync(join(repo, "a.txt"), "a");
  gitOut(repo, ["add", "."]);
  gitOut(repo, ["commit", "-qm", "a"]);

  const tree = readCleanTree(repo) as string;
  const isSwift = (f: string): boolean => f.startsWith("apps/mac/");

  // On macOS, --full runs Swift even when no Swift files changed.
  expect(
    swiftSkipReason({
      changed: ["apps/server/src/core/lock.ts"],
      full: true,
      isSwiftRead: isSwift,
      platform: "darwin",
    })
  ).toBeNull();
  // On non-macOS, Swift is skipped even with --full.
  expect(
    swiftSkipReason({
      changed: ["apps/mac/Sources/App.swift"],
      full: true,
      isSwiftRead: isSwift,
      platform: "linux",
    })
  ).toBe("needs macOS");
  // Scoped macOS run still skips Swift.
  expect(
    swiftSkipReason({
      changed: ["apps/server/src/core/lock.ts"],
      full: false,
      isSwiftRead: isSwift,
      platform: "darwin",
    })
  ).toBe("no change to the phone, the helper or what they read");
  // Landing macOS run skips Swift when nothing Swift reads changed, and runs Swift when it did.
  expect(
    swiftSkipReason({
      changed: ["apps/server/src/core/lock.ts"],
      full: false,
      isSwiftRead: isSwift,
      landing: true,
      platform: "darwin",
    })
  ).toBe("no change to the phone, the helper or what they read");
  expect(
    swiftSkipReason({
      changed: ["apps/mac/Sources/App.swift"],
      full: false,
      isSwiftRead: isSwift,
      landing: true,
      platform: "darwin",
    })
  ).toBeNull();

  const macFull = { full: true, platform: "darwin" as const, swift: true };

  const cacheFile = join(
    gitOut(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    "life-check-passed"
  );
  // Malformed lines (bare trees, tokens without '=', unknown keys, invalid booleans, missing fields) are rejected.
  for (const corrupt of [
    tree,
    `${tree} full`,
    `${tree} garbage`,
    `${tree} full=1 platform=darwin swift=1 extra=1`,
    `${tree} full=yes platform=darwin swift=1`,
    `${tree} full=1 swift=1`,
  ]) {
    writeFileSync(cacheFile, `${corrupt}\n`);
    expect(hasPassed(repo, tree, false)).toBe(false);
    expect(hasPassed(repo, tree, macFull)).toBe(false);
  }

  // Non-macOS full pass (no Swift) cannot satisfy a macOS --full check.
  recordPassed(repo, tree, { full: true, platform: "win32", swift: false });
  expect(hasPassed(repo, tree, macFull)).toBe(false);

  // macOS full pass with Swift skipped cannot satisfy a macOS --full check requiring Swift.
  recordPassed(repo, tree, { full: true, platform: "darwin", swift: false });
  expect(hasPassed(repo, tree, macFull)).toBe(false);

  // macOS full pass WITH Swift satisfies subsequent --unless-passed --full (and scoped runs) on macOS.
  recordPassed(repo, tree, macFull);
  expect(hasPassed(repo, tree, macFull)).toBe(true);
  expect(
    hasPassed(repo, tree, { full: false, platform: "darwin", swift: false })
  ).toBe(true);
});

test("check-setup-only-inside-heavy-lane: landing pass without a Swift diff picks light with swift=0", (): void => {
  const repo = join(parent, "lane");
  gitOut(parent, ["init", "-q", repo]);
  gitOut(repo, ["config", "user.email", "test@example.test"]);
  gitOut(repo, ["config", "user.name", "Test"]);
  writeFileSync(join(repo, "a.txt"), "a");
  gitOut(repo, ["add", "."]);
  gitOut(repo, ["commit", "-qm", "a"]);
  gitOut(repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  const tree = readCleanTree(repo) as string;
  recordPassed(repo, tree, { full: true, platform: "darwin", swift: false });
  expect(
    checkLaneOf(repo, {
      full: false,
      landing: true,
      platform: "darwin",
      unlessPassed: true,
    })
  ).toBe("light");
  expect(
    checkLaneOf(repo, {
      full: true,
      landing: true,
      platform: "darwin",
      unlessPassed: true,
    })
  ).toBe("land");
  expect(
    checkLaneOf(repo, { full: false, landing: true, unlessPassed: false })
  ).toBe("land");
});

test("the check and lane share changed files, including untracked files and a missing base", (): void => {
  const repo = join(parent, "changes");
  gitOut(parent, ["init", "-q", repo]);
  gitOut(repo, ["config", "user.email", "test@example.test"]);
  gitOut(repo, ["config", "user.name", "Test"]);
  writeFileSync(join(repo, "tracked.txt"), "before");
  gitOut(repo, ["add", "."]);
  gitOut(repo, ["commit", "-qm", "base"]);
  expect(readCheckChanges(repo)).toStrictEqual({ baseRef: "", changed: null });
  gitOut(repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  writeFileSync(join(repo, "tracked.txt"), "after");
  writeFileSync(join(repo, "untracked.txt"), "new");
  const { baseRef, changed } = readCheckChanges(repo);
  expect(baseRef).toBe(gitOut(repo, ["rev-parse", "HEAD"]));
  expect(changed).toStrictEqual(["tracked.txt", "untracked.txt"]);
});

test("check-mac-swift-on-push: a push runs the Mac Swift targets its diff touches, and none off macOS", (): void => {
  const { targets } = swiftTargetsOf();
  expect(
    macPushTargetsOf(
      ["apps/mac/Sources/LifeApp/SetupWindow.swift"],
      targets,
      "darwin"
    )
  ).toStrictEqual(["swift test life"]);
  expect(
    macPushTargetsOf(
      ["apps/voice-quiet/Sources/voice-quiet/main.swift"],
      targets,
      "darwin"
    )
  ).toStrictEqual(["swift test mac"]);
  expect(
    macPushTargetsOf(["apps/ios/Life/App.swift"], targets, "darwin")
  ).toStrictEqual([]);
  expect(
    macPushTargetsOf(["apps/mac/Package.swift"], targets, "linux")
  ).toStrictEqual([]);
});

describe("preflight-reuse-needs-identical-clean-tree: dirty and changed trees rerun", (): void => {
  it("preflight-reuse-needs-identical-clean-tree: dirty and changed trees rerun", (): void => {
    expect(
      reusablePreflightOf("tree-a", "tree-a", "biome,types")
    ).toStrictEqual(["biome", "types"]);
    expect(reusablePreflightOf(null, "tree-a", "biome")).toStrictEqual([]);
    expect(reusablePreflightOf("tree-b", "tree-a", "biome")).toStrictEqual([]);
    expect(reusablePreflightOf("tree-a", undefined, "biome")).toStrictEqual([]);
    expect(reusablePreflightOf("tree-a", "tree-a", undefined)).toStrictEqual(
      []
    );
  });
});

describe("check artifact retention", () => {
  it("check-retains-step-timings: check cleanup preserves its timing history", async () => {
    const check = await Bun.file("scripts/gates/check.ts").text();
    const cleanup = check.slice(
      check.indexOf("Only the current failures stay"),
      check.indexOf("Wall-clock limits")
    );
    expect(cleanup).toContain('"timings.jsonl"');
    expect(cleanup).toContain(".includes(entry)");
  });
});
