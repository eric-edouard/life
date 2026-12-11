import { describe, expect, test as it } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { testWorkspace } from "../shared/test-workspace";

const REPO = join(import.meta.dir, "../..");

function stub(binDir: string, name: string, body: string) {
  const path = join(binDir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

async function runBuildAndSwap(
  swapScript: string,
  { bunStub = "exit 0" }: { bunStub?: string } = {}
): Promise<{
  exitCode: number;
  sleeps: string[];
  stderr: string;
  stdout: string;
}> {
  using ws = testWorkspace();
  const home = join(ws.path, "home");
  const state = join(ws.path, "tools-state");
  const tools = join(ws.path, "tools");
  const bin = join(ws.path, "bin");
  const sleeps = join(ws.path, "sleeps.log");
  mkdirSync(join(home, "Work", "life"), { recursive: true });
  mkdirSync(tools, { recursive: true });
  mkdirSync(bin, { recursive: true });
  copyFileSync(
    join(REPO, "tools", "build-and-swap.sh"),
    join(tools, "build-and-swap.sh")
  );
  copyFileSync(
    join(REPO, "tools", "swap-wait.sql"),
    join(tools, "swap-wait.sql")
  );
  writeFileSync(join(tools, "swap-life.sh"), swapScript);
  chmodSync(join(tools, "swap-life.sh"), 0o755);

  stub(
    bin,
    "git",
    'if [ "$1" = "log" ]; then echo "abc1234 stub commit"; fi; exit 0'
  );
  stub(bin, "bun", `case "$*" in *--mask*) cat ;; *) ${bunStub} ;; esac`);
  stub(bin, "codesign", "exit 0");
  stub(bin, "sqlite3", "echo 0");
  stub(bin, "sleep", `echo "$*" >> '${sleeps}'; exit 0`);
  stub(bin, "pgrep", "exit 1");

  const proc = Bun.spawnSync(["/bin/zsh", join(tools, "build-and-swap.sh")], {
    env: {
      HOME: home,
      LIFE_SIGN_IDENTITY: "STUB",
      LIFE_TOOLS_STATE: state,
      PATH: `${bin}:/usr/bin:/bin`,
    },
    stderr: "pipe",
    stdout: "pipe",
  });
  const sleepText = (await Bun.file(sleeps).exists())
    ? await readFile(sleeps, "utf8")
    : "";
  return {
    exitCode: proc.exitCode,
    sleeps: sleepText.trim().split("\n").filter(Boolean),
    stderr: proc.stderr.toString(),
    stdout: proc.stdout.toString(),
  };
}

describe("build-and-swap", () => {
  it("exits non-zero when swap-life.sh rolls back even if git log succeeds", async () => {
    const result = await runBuildAndSwap(
      '#!/bin/zsh\necho "HELPERS DID NOT START: rolling back"\nexit 1\n'
    );
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("rolling back");
    expect(result.stdout).toContain("abc1234 stub commit");
    expect(result.sleeps).toContain("20");
  });

  it("exits zero when swap-life.sh succeeds with SWAP_OK and skips the post-swap sleep", async () => {
    const result = await runBuildAndSwap(
      '#!/bin/zsh\necho "SWAP_OK after 5s, no crash loop in 90 s"\nexit 0\n'
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("SWAP_OK");
    expect(result.stdout).toContain("abc1234 stub commit");
    expect(result.sleeps).not.toContain("20");
  });

  it("exits non-zero with BUILD_BAD when app.ts fails", async () => {
    const result = await runBuildAndSwap(
      '#!/bin/zsh\necho "SWAP_OK"\nexit 0\n',
      {
        bunStub:
          'if [ "$1" = "scripts/packaging/app.ts" ]; then exit 1; fi; exit 0',
      }
    );
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("BUILD_BAD");
  });
});
