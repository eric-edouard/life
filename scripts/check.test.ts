import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitOut } from "@life/server/src/core/proc";
import { hasPassed, readCleanTree } from "./check-trees";
import { GATE_SKIPPED } from "./e2e-dirs";
import { testWorkspace } from "./test-workspace";

function gateFixture(root: string) {
  const bin = join(root, "bin");
  const home = join(root, "home");
  mkdirSync(bin);
  const stub = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub(
    "bun",
    `if [ "$1" = "scripts/parity.ts" ]; then
  [ "$2" = "--gate" ] && [ -f .build/xcode-ran ] || exit 8
  exit "$PARITY_EXIT"
fi`
  );
  for (const name of ["swift", "python3", "xcodegen", "awk"]) {
    stub(name, "exit 0");
  }
  stub("xcodebuild", 'touch ../../../../.build/xcode-ran; exit "$XCODE_EXIT"');

  const run = async (parity: number, xcode: number) => {
    const child = Bun.spawn(
      [process.execPath, join(import.meta.dir, "check.ts"), "--full"],
      {
        cwd: repo,
        env: {
          ...process.env,
          HEAVY_HELD: "1",
          HEAVY_LANE: "",
          HOME: home,
          LIFE_MACHINE_DIR: join(root, "machine"),
          LIFE_OWNER_DATA_DIR: join(root, "data"),
          LOCALAPPDATA: join(home, "AppData", "Local"),
          NODE_ENV: "development",
          PARITY_EXIT: String(parity),
          PATH: `${bin}:${process.env.PATH}`,
          XCODE_EXIT: String(xcode),
        },
        stderr: "pipe",
        stdout: "ignore",
        timeout: 10_000,
      }
    );
    const [exitCode, stderr] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
    ]);
    return { exitCode, stderr };
  };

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
  return { repo, run };
}

test.skipIf(process.platform !== "darwin").each([
  [1, 0, 1, false, false],
  [0, GATE_SKIPPED, 1, false, false],
  [GATE_SKIPPED, 0, 0, true, false],
  [0, 0, 0, true, true],
] as const)(
  "parity %i and Xcode %i determine gate exit and recorded strength",
  async (parity, xcode, exit, scoped, full) => {
    using tmp = testWorkspace();
    const { repo, run } = gateFixture(tmp.path);
    const tree = readCleanTree(repo) as string;
    const result = await run(parity, xcode);
    expect(result.exitCode, result.stderr).toBe(exit);
    expect(hasPassed(repo, tree, false)).toBe(scoped);
    expect(hasPassed(repo, tree, true)).toBe(full);
  }
);
