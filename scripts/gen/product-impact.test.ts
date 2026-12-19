import { describe, expect, test as it } from "bun:test";
import { join } from "node:path";

import { gitOut } from "@life/server/src/core/git";

import { withScratchDir } from "../shared/script-cli";
import { productImpact } from "./product-impact";

const revert = async (root: string, commit: () => string): Promise<string> => {
  await put(root, "apps/new", "two");
  commit();
  await put(root, "apps/new", "one");
  return commit();
};
const save = (root: string): string => {
  const git = (...args: string[]): string => gitOut(root, args);

  git("add", "-A");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=/dev/null",
    "commit",
    "-qm",
    "fixture"
  );
  return git("rev-parse", "HEAD");
};
const fixture = async (
  root: string
): Promise<{ base: string; middle: string; head: string }> => {
  const commit = (): string => save(root);
  const base = await initial(root, commit);
  gitOut(root, ["mv", "old file", "moved"]);
  await put(root, "apps/new", "one");
  await put(root, side, "## LIFE-J001\nEvidence: [new](../../../moved)");
  const middle = commit();
  const head = await revert(root, commit);

  return { base, middle, head };
};
const put = (root: string, file: string, text: string): Promise<number> =>
  Bun.write(join(root, file), text);
const side = "openspec/specs/demo/evidence.md";
const initial = async (root: string, commit: () => string): Promise<string> => {
  gitOut(root, ["init", "-q"]);
  await put(
    root,
    side,
    "## LIFE-J001\nEvidence: [old](../../../old file)\n## LIFE-J002\nRelated tests: [old](../../../old file)\nHistorical run: [proof](../../../apps/new)"
  );
  await put(root, "old file", "same");
  return commit();
};
describe("product impact", () => {
  it("skips an unrelated plan but keeps a new unlinked prompt", async () => {
    await withScratchDir("product-impact-", async (root) => {
      const { head } = await fixture(root);
      await put(root, "plan/notes.md", "draft");
      save(root);
      await put(root, "prompts/new.md", "new");
      save(root);
      expect(
        productImpact(root, head, "HEAD").changes.map((c) => c.review)
      ).toStrictEqual([false, true]);
    });
  });
  it("keeps both sides of moves, shared paths, unlinked changes and reverts", async () => {
    await withScratchDir("product-impact-", async (root) => {
      const { base, middle, head } = await fixture(root);
      await put(root, side, "dirty");
      const { changes } = productImpact(root, base, head);
      expect(changes.map((c) => [c.review, c.catalogEdited])).toStrictEqual([
        [true, true],
        [true, false],
        [true, false],
      ]);
      expect(changes[0]?.files).toContainEqual({
        path: "old file",
        candidates: ["LIFE-J001", "LIFE-J002"],
      });
      expect(changes[0]?.files).toContainEqual({
        path: "moved",
        candidates: ["LIFE-J001"],
      });
      expect(
        changes.map(
          (item) =>
            item.files.find((file) => file.path === "apps/new")?.candidates
        )
      ).toStrictEqual([[], [], []]);
      expect(productImpact(root, head, head).changes).toStrictEqual([]);
      expect(() => productImpact(root, head, middle)).toThrow("first-parent");
      expect(() => productImpact(root, "--all", head)).toThrow();
    });
  });
});
