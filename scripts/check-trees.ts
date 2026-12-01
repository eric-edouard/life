// The trees `bun run check` passed on, kept under the git common dir so every worktree shares them: a push whose clean
// tree already passed runs only the steps that read data outside the tree (the pre-push hook).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitOut } from "@life/server/src/core/proc";

const KEPT = 50;

/** HEAD's tree when the working tree is clean (untracked files count as changes); null otherwise. */
export const readCleanTree = (cwd: string) =>
  gitOut(cwd, ["status", "--porcelain", "--untracked-files=normal"]) === ""
    ? gitOut(cwd, ["rev-parse", "HEAD^{tree}"])
    : null;

// One git call per checkout, not per read (a loaded Mac made each one slow).
const files = new Map<string, string>();
const passedFile = (cwd: string) => {
  const file =
    files.get(cwd) ??
    join(
      gitOut(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
      "life-check-passed"
    );
  files.set(cwd, file);
  return file;
};

function readPassed(cwd: string) {
  try {
    return readFileSync(passedFile(cwd), "utf8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

// An entry is a tree, with " full" when the whole check (a landing's, Swift builds included) passed on it, not one scoped
// to a branch's diff.
const entryOf = (tree: string, full: boolean) => (full ? `${tree} full` : tree);

/** Whether `tree` passed, the whole check when `full` says it is due now. */
export function hasPassed(cwd: string, tree: string, full: boolean) {
  const kept = readPassed(cwd);
  return (
    kept.includes(entryOf(tree, true)) ||
    (!full && kept.includes(entryOf(tree, false)))
  );
}

/** Records a passed tree, keeping the last `KEPT`. The caller serializes writers with the machine-wide check lock. */
export function recordPassed(cwd: string, tree: string, full: boolean) {
  const before = readPassed(cwd);
  // One entry per tree, the stronger kept.
  const entry = entryOf(tree, full || before.includes(entryOf(tree, true)));
  const kept = [...before.filter((e) => e.split(" ")[0] !== tree), entry];
  writeFileSync(passedFile(cwd), `${kept.slice(-KEPT).join("\n")}\n`);
}
