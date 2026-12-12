import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Each Life work ask's last PR adds its id; only a revert takes one out (#2546): an id lost by a PR replacing the
// previous one instead of adding leaves an earlier ask's "tell me when it's live" unanswered.
const FILE = "apps/server/src/agent-service/t3/life-work-shipped.json";
const git = (...args: string[]) => {
  const r = Bun.spawnSync(["git", ...args], { cwd: import.meta.dir });
  return r.success ? r.stdout.toString().trim() : null;
};

test("the shipped Life work ids only grow, but by a revert", () => {
  // From where this branch left the default branch, so ids it added since never count as lost here.
  const base = git("merge-base", "origin/main", "HEAD");
  const before = base && git("show", `${base}:${FILE}`);
  // Read as a file: nothing outside the agent service imports it.
  const shipped = JSON.parse(
    readFileSync(join(import.meta.dir, "../..", FILE), "utf8")
  ) as Record<string, string[]>;
  const isRevert = (git("log", "--format=%s", `${base}..HEAD`) ?? "")
    .split("\n")
    .some((s) => s.startsWith("Revert "));
  const lost = before
    ? Object.keys(JSON.parse(before)).filter((id) => !(id in shipped))
    : [];
  expect(isRevert ? [] : lost).toEqual([]);
});
