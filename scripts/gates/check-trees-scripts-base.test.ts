import { describe, expect, it } from "bun:test";
import { join } from "node:path";

import { gitOut } from "@life/server/src/core/git";

import { testWorkspace } from "../shared/test-workspace";
import { mapPool } from "../shared/worker-pool";
import {
  affectedRun,
  checkLaneOf,
  hasPassed,
  hasPublicationProof,
  readCleanTree,
  recordPassed,
} from "./check-trees";

const commitFile = async (
  repo: string,
  relPath: string,
  content: string,
  message: string
): Promise<string> => {
  await Bun.write(join(repo, relPath), content);
  gitOut(repo, ["add", "."]);
  gitOut(repo, ["commit", "-qm", message]);
  return gitOut(repo, ["rev-parse", "HEAD"]);
};

const setupOtaRepo = async (
  repo: string
): Promise<{ base1: string; cacheFile: string; tree: string }> => {
  gitOut(repo, ["init", "-q"]);
  gitOut(repo, ["config", "user.email", "test@example.test"]);
  gitOut(repo, ["config", "user.name", "Test"]);
  const base1 = await commitFile(repo, "README.md", "base", "base");
  gitOut(repo, ["update-ref", "refs/remotes/origin/main", base1]);
  gitOut(repo, ["checkout", "-qb", "ota-fix"]);
  await commitFile(
    repo,
    "scripts/release/ota-server.ts",
    "export const x = 1;\n",
    "ota"
  );
  const tree = readCleanTree(repo) ?? "";
  const cacheFile = join(
    gitOut(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    "life-check-passed"
  );
  return { base1, cacheFile, tree };
};

describe("publication evidence", () => {
  it("ignores legacy records, binds scope, base and environment, and never skips explicit full", async () => {
    using dir = testWorkspace();
    const { base1, tree, cacheFile } = await setupOtaRepo(dir.path);
    const files = ["scripts/release/ota-server.ts"];
    const run = affectedRun(base1, files);
    await Bun.write(cacheFile, `${tree} full=1 platform=darwin swift=1\n`);
    expect(hasPublicationProof(dir.path, tree, base1, files)).toBe(false);
    recordPassed(dir.path, tree, run);
    expect(hasPublicationProof(dir.path, tree, base1, files)).toBe(true);
    expect(hasPublicationProof(dir.path, tree, tree, files)).toBe(false);
    expect(
      hasPublicationProof(dir.path, tree, base1, [
        ...files,
        "scripts/gates/check.ts",
      ])
    ).toBe(false);
    expect(hasPassed(dir.path, tree, { ...run, platform: "aix" })).toBe(false);
    expect(
      checkLaneOf(dir.path, { full: false, landing: true, unlessPassed: true })
    ).toBe("light");
    expect(
      checkLaneOf(dir.path, { full: true, landing: true, unlessPassed: true })
    ).toBe("land");
    expect(hasPassed(dir.path, tree, { ...run, full: true })).toBe(false);
  });
});
describe("plan rebase", () => {
  it("3186: only plain plan prose can move on both sides of a checked change", async () => {
    using dir = testWorkspace();
    const { base1, tree, cacheFile } = await setupOtaRepo(dir.path);
    const files = ["scripts/release/ota-server.ts"];
    recordPassed(dir.path, tree, affectedRun(base1, files));
    const original = await Bun.file(cacheFile).text();
    gitOut(dir.path, ["checkout", "-q", "--detach", base1]);
    const base2 = await commitFile(dir.path, "plan/notes.md", "new", "plan");
    gitOut(dir.path, ["cherry-pick", "ota-fix"]);
    const head = readCleanTree(dir.path) ?? "";
    expect(head).not.toBe(tree);
    expect(hasPublicationProof(dir.path, head, base2, files)).toBe(true);
    expect(await Bun.file(cacheFile).text()).toBe(original);
    expect(hasPublicationProof(dir.path, head, head, files)).toBe(false);
    await mapPool(
      [
        "plan/nested/notes.md",
        "fixtures/wire/x.json",
        "bun.lock",
        "scripts/gates/check.ts",
        "apps/a.test.ts",
      ],
      1,
      async (file): Promise<void> => {
        gitOut(dir.path, [
          "restore",
          `--source=${head}`,
          "--staged",
          "--worktree",
          ".",
        ]);
        const changed = await commitFile(dir.path, file, "changed", file);
        expect(hasPublicationProof(dir.path, changed, base2, files)).toBe(
          false
        );
      }
    );
  });
});
