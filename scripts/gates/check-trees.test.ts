import { afterAll, describe, expect, it, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { gitOut } from "@life/server/src/core/git";

import { formatStepDuration } from "./check-runner";
import { readChangedPaths } from "./check-scope";
import { swiftTargetsOf } from "./check-swift-targets";
import {
  checkLaneOf,
  hasPassed,
  hasPublicationProof,
  macPushTargetsOf,
  proofMissReasonOf,
  readCheckChanges,
  readCleanTree,
  recordPassed,
  reusablePreflightOf,
  swiftSkipReason,
} from "./check-trees";

const parent = mkdtempSync(join(tmpdir(), "check-trees-"));
afterAll((): void => rmSync(parent, { force: true, recursive: true }));

describe("check scope", () => {
  test("hosted and local selectors see both sides of a fixture rename with a newline", async (): Promise<void> => {
    const repo = join(parent, "rename");
    gitOut(parent, ["init", "-q", repo]);
    gitOut(repo, ["config", "user.email", "test@example.test"]);
    gitOut(repo, ["config", "user.name", "Test"]);
    await mkdir(join(repo, "fixtures"));
    const old = "fixtures/example.json";
    const renamed = "renamed\nexample.txt";
    await writeFile(join(repo, old), "{}");
    gitOut(repo, ["add", "."]);
    gitOut(repo, ["commit", "-qm", "base"]);
    gitOut(repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    gitOut(repo, ["mv", old, renamed]);
    gitOut(repo, ["commit", "-qm", "rename"]);
    const hosted = readChangedPaths(repo, "origin/main...HEAD");
    expect(hosted).toStrictEqual([old, renamed]);
    expect(readCheckChanges(repo).changed).toStrictEqual(hosted);
  });
});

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
  // An affected pass cannot satisfy a request for exhaustive coverage.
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

  expect(
    hasPublicationProof(repo, tree, gitOut(repo, ["rev-parse", "HEAD"]), [
      "apps/ios/a.swift",
    ])
  ).toBe(false);
});

test("has-passed-whole-needs-swift: macOS --full runs Swift unconditionally, and non-macOS / swift-skipped / malformed records cannot satisfy a macOS full check", (): void => {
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

  // macOS full pass WITH Swift proves the same coverage. Explicit --full still executes.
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
  recordPassed(repo, tree, {
    full: false,
    base: gitOut(repo, ["rev-parse", "HEAD"]),
    platform: "darwin",
    swift: false,
  });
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
    expect(reusablePreflightOf("tree-a", "tree-a", "lint,types")).toStrictEqual(
      ["lint", "types"]
    );
    expect(reusablePreflightOf(null, "tree-a", "lint")).toStrictEqual([]);
    expect(reusablePreflightOf("tree-b", "tree-a", "lint")).toStrictEqual([]);
    expect(reusablePreflightOf("tree-a", undefined, "lint")).toStrictEqual([]);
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

describe("check duration and proof miss formatting", () => {
  it("formats step durations from step start and shows wave offset only for deferred steps", () => {
    const waveStart = 10_000;
    const slightOffset = 10_500;
    const earlyEnd = 14_200;
    const deferredStart = 200_000;
    const deferredEnd = 266_200;
    expect(formatStepDuration(waveStart, waveStart, earlyEnd)).toBe("4.2 s");
    expect(formatStepDuration(slightOffset, waveStart, earlyEnd)).toBe("3.7 s");
    expect(formatStepDuration(deferredStart, waveStart, deferredEnd)).toBe(
      "66.2 s, wave +256.2 s"
    );
  });

  it("explains proof cache misses for dirty trees and unmatched clean trees", () => {
    const baseRef = "aaaa1111bbbb";
    const cleanTree = "cccc2222dddd";
    expect(
      proofMissReasonOf({
        baseRef,
        full: false,
        hasProof: false,
        scope: "affected",
        swift: false,
        tree: undefined,
        unlessPassed: true,
      })
    ).toContain("dirty working tree");
    expect(
      proofMissReasonOf({
        baseRef,
        full: false,
        hasProof: false,
        scope: "affected",
        swift: true,
        tree: cleanTree,
        unlessPassed: true,
      })
    ).toBe("no matching pass for cccc2222 (base aaaa1111, affected, swift)");
    expect(
      proofMissReasonOf({
        baseRef,
        full: false,
        hasProof: true,
        scope: "affected",
        swift: false,
        tree: cleanTree,
        unlessPassed: true,
      })
    ).toBe("");
  });
});
