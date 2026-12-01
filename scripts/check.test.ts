import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitOut } from "@life/server/src/core/proc";
import { hasPassed, readCleanTree } from "./check-trees";
import { GATE_SKIPPED } from "./e2e-dirs";
import { testWorkspace } from "./test-workspace";

function gateFixture(root: string) {
  const bin = join(root, "bin");
  const machine = join(root, "machine");
  mkdirSync(bin);
  const stub = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub(
    "bun",
    `[ "$(sed -n '2p' "$LIFE_MACHINE_DIR/check.lock")" = "$PWD" ] || exit 7
if [ "$1" = "scripts/parity.ts" ]; then
  [ "$2" = "--gate" ] && [ -f .build/xcode-ran ] || exit 8
  exit "$PARITY_EXIT"
fi`
  );
  for (const name of ["swift", "python3", "xcodegen", "awk"]) {
    stub(name, "exit 0");
  }
  stub("lockf", 'shift 2; exec "$@"');
  stub("xcodebuild", 'touch ../../../../.build/xcode-ran; exit "$XCODE_EXIT"');

  const run = (cwd: string, full: boolean, parity = 0, xcode = 0) =>
    Bun.spawnSync(
      [
        process.execPath,
        join(import.meta.dir, "check.ts"),
        ...(full ? ["--full"] : []),
      ],
      {
        cwd,
        env: {
          ...process.env,
          HEAVY_HELD: "1",
          HEAVY_LANE: "",
          LIFE_MACHINE_DIR: machine,
          LIFE_OWNER_DATA_DIR: join(root, "data"),
          NODE_ENV: "development",
          PARITY_EXIT: String(parity),
          PATH: `${bin}:${process.env.PATH}`,
          XCODE_EXIT: String(xcode),
        },
        timeout: 10_000,
      }
    );

  const repo = join(root, "repo");
  gitOut(root, ["init", "-q", repo]);
  const git = (...args: string[]) =>
    gitOut(repo, [
      "-c",
      "user.name=Tester",
      "-c",
      "user.email=test@example.invalid",
      ...args,
    ]);
  writeFileSync(join(repo, ".gitignore"), ".build/\nderived/\n");
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  mkdirSync(join(repo, "apps/lifelog/apps/ios"), { recursive: true });
  writeFileSync(join(repo, "apps/lifelog/apps/ios/view.swift"), "");
  git("add", ".");
  git("commit", "-qm", "phone");
  return { git, repo, run };
}

test("scoped checkouts hold the same machine lock", () => {
  using tmp = testWorkspace();
  const { repo, git, run } = gateFixture(tmp.path);
  const other = join(tmp.path, "other");
  git("worktree", "add", "-q", other);
  for (const cwd of [repo, other]) {
    const result = run(cwd, false);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
  }
});

test.skipIf(process.platform !== "darwin").each([
  [1, 0, 1, false, false],
  [0, GATE_SKIPPED, 1, false, false],
  [GATE_SKIPPED, 0, 0, true, false],
  [0, 0, 0, true, true],
] as const)(
  "parity %i and Xcode %i determine gate exit and recorded strength",
  (parity, xcode, exit, scoped, full) => {
    using tmp = testWorkspace();
    const { repo, run } = gateFixture(tmp.path);
    const tree = readCleanTree(repo) as string;
    const result = run(repo, true, parity, xcode);
    expect(result.exitCode, result.stderr.toString()).toBe(exit);
    expect(hasPassed(repo, tree, false)).toBe(scoped);
    expect(hasPassed(repo, tree, true)).toBe(full);
  }
);
