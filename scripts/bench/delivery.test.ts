import { describe, expect, it } from "bun:test";

import { gitOut } from "@life/server/src/core/git";

import { testWorkspace } from "../shared/test-workspace";
import { hasMatchingInputs } from "./delivery";

const INPUTS = [
  "fixtures/data.json",
  "generated.ts",
  "bun.lock",
  "oxlint.config.ts",
];
const changedTreesOf = (
  git: (...args: string[]) => string,
  files: string[],
  original: string
): string[] => {
  const trees: string[] = [];
  const blob = git("hash-object", "-w", "empty");
  for (const file of files) {
    git("update-index", "--cacheinfo", `100644,${blob},${file}`);
    trees.push(git("write-tree"));
    git("read-tree", original);
  }
  git("mv", "generated.ts", "moved.ts");
  trees.push(git("write-tree"));
  git("rm", "--cached", "moved.ts");
  return [...trees, git("write-tree")];
};
describe("baseline shadow replay", () => {
  it("requires a successful sample with identical base, environment and tree", () => {
    const sample = { base: "a", tree: "b", platform: "mac", toolchain: "bun" };
    expect(hasMatchingInputs(undefined, sample)).toBe(false);
    expect(hasMatchingInputs(sample, { ...sample })).toBe(true);
    for (const key of Object.keys(sample)) {
      expect(hasMatchingInputs(sample, { ...sample, [key]: "changed" })).toBe(
        false
      );
    }
  });

  it("invalidates on fixtures, generated inputs, lock, config, moves and deletions", async () => {
    using dir = testWorkspace();
    const git = (...args: string[]): string => gitOut(dir.path, args);
    git("init", "-q");
    await Promise.all([
      ...INPUTS.map((file) => Bun.write(`${dir.path}/${file}`, "test")),
      Bun.write(`${dir.path}/empty`, ""),
    ]);
    git("add", ".");
    const original = git("write-tree");

    const sample = {
      base: "a",
      tree: original,
      platform: "mac",
      toolchain: "bun",
    };
    const changed = changedTreesOf(git, INPUTS, original);
    expect(
      changed.some((tree) => hasMatchingInputs(sample, { ...sample, tree }))
    ).toBe(false);
  });
});
