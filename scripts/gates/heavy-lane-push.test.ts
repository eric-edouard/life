import { describe, expect, it } from "bun:test";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";
import {
  finishJob,
  laneEnv,
  memoryShims,
  queuedJob,
  readUntil,
} from "./heavy-job-fixture";

const EXEC_MODE = 0o755;
const SPAWN_TIMEOUT_MS = 15_000;
const PUSH_TIMEOUT_MS = 20_000;
const ROUTING_TEST_TIMEOUT_MS = 30_000;
const HEAVY_SCRIPT_PATH = join(import.meta.dir, "../../tools/heavy.sh");
const MEMORY_GUARD_PATH = join(import.meta.dir, "../../tools/memory-guard.sh");

const envWith = (
  base: NodeJS.ProcessEnv,
  entries: [string, string][]
): NodeJS.ProcessEnv => ({
  ...base,
  ...Object.fromEntries(entries),
});

const runAsync = async (
  cmd: string[],
  opts: { cwd?: string; env: NodeJS.ProcessEnv; timeout?: number }
): Promise<{ code: number; stderr: string; stdout: string }> => {
  const proc = Bun.spawn(cmd, {
    ...opts,
    stderr: "pipe",
    stdout: "pipe",
    timeout: opts.timeout ?? SPAWN_TIMEOUT_MS,
  });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code, stderr, stdout };
};

const runGitOk = async (cwd: string, args: string[]): Promise<void> => {
  const res = await runAsync(["git", ...args], {
    cwd,
    env: envWith(Bun.env, [
      ["GIT_AUTHOR_EMAIL", "test@example.com"],
      ["GIT_AUTHOR_NAME", "Test"],
      ["GIT_COMMITTER_EMAIL", "test@example.com"],
      ["GIT_COMMITTER_NAME", "Test"],
    ]),
  });
  if (res.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  }
};

const setupDelegationFixture = async (
  rootPath: string
): Promise<{ mainRepo: string; wtRepo: string }> => {
  const mainRepo = join(rootPath, "main");
  const wtRepo = join(rootPath, "wt");
  await mkdir(join(mainRepo, "tools"), { recursive: true });
  await runGitOk(mainRepo, ["init", "-b", "main"]);
  await writeFile(
    join(mainRepo, "tools/heavy.sh"),
    '#!/bin/sh\necho "MAIN_HEAVY delegated=$HEAVY_DELEGATED args=$*"\n',
    { mode: EXEC_MODE }
  );
  await runGitOk(mainRepo, ["add", "tools/heavy.sh"]);
  await runGitOk(mainRepo, ["commit", "-m", "init"]);
  await runGitOk(mainRepo, ["worktree", "add", "-b", "wt", wtRepo]);
  await Promise.all([
    copyFile(HEAVY_SCRIPT_PATH, join(wtRepo, "tools/heavy.sh")),
    copyFile(MEMORY_GUARD_PATH, join(wtRepo, "tools/memory-guard.sh")),
  ]);
  return { mainRepo, wtRepo };
};

const writePushGitShim = async (statePath: string): Promise<void> => {
  await writeFile(
    join(statePath, "bin/git"),
    `#!/bin/sh
echo "PUSH_START held=$HEAVY_HELD lane=$HEAVY_LANE delegated=$HEAVY_DELEGATED"
exec bash ${JSON.stringify(HEAVY_SCRIPT_PATH)} sh -c 'echo "INNER_READY held=$HEAVY_HELD"'
`,
    { mode: EXEC_MODE }
  );
};

const pushCommand: string[] = [
  "bash",
  HEAVY_SCRIPT_PATH,
  "git",
  "push",
  "origin",
  "HEAD",
];
const pushEnv = (statePath: string, lane: string): NodeJS.ProcessEnv =>
  envWith(laneEnv(statePath, lane), [
    ["HEAVY_DELEGATED", "1"],
    ["LIFE_HEAVY_POLL", "0.1"],
    ["PATH", `${statePath}/bin:${Bun.env.PATH ?? ""}`],
  ]);

const preparePush = async (statePath: string): Promise<void> => {
  memoryShims(statePath);
  await writePushGitShim(statePath);
  await mkdir(join(statePath, "check.lock.push"));
  await writeFile(join(statePath, "check.lock.push/pid"), `${process.pid}\n`);
};

const pushAndRelease = async (
  statePath: string,
  holder: ReturnType<typeof queuedJob>
): Promise<string> => {
  const proc = Bun.spawn(pushCommand, {
    env: pushEnv(statePath, ""),
    stderr: "pipe",
    stdout: "pipe",
    timeout: PUSH_TIMEOUT_MS,
  });
  try {
    await readUntil(proc.stderr, "slots=1, slot=check.lock, holder=");
    await finishJob(holder);
    const out = await new Response(proc.stdout).text();
    if ((await proc.exited) !== 0) {
      throw new Error(out);
    }
    return out;
  } finally {
    proc.kill();
    await proc.exited;
  }
};

const pushWhileHeld = async (statePath: string): Promise<string> => {
  const holder = queuedJob(statePath);
  try {
    await readUntil(holder.stdout, "READY");
    return await pushAndRelease(statePath, holder);
  } finally {
    holder.kill();
    await holder.exited;
  }
};

const runDelegationChecks = async (
  wtRepo: string,
  isolatedState: string
): Promise<{
  delegated: { code: number; stderr: string; stdout: string };
  local: { code: number; stderr: string; stdout: string };
}> => {
  memoryShims(isolatedState);
  const [delegated, local] = await Promise.all([
    runAsync(["bash", join(wtRepo, "tools/heavy.sh"), "echo", "ok"], {
      cwd: wtRepo,
      env: envWith(Bun.env, [
        ["HEAVY_DELEGATED", ""],
        ["HEAVY_HELD", ""],
        ["HEAVY_LANE", ""],
        ["LIFE_TOOLS_STATE", ""],
      ]),
    }),
    runAsync(["bash", join(wtRepo, "tools/heavy.sh"), "echo", "LOCAL_OK"], {
      cwd: wtRepo,
      env: envWith(laneEnv(isolatedState, "light"), [
        ["HEAVY_DELEGATED", ""],
        ["PATH", `${isolatedState}/bin:${Bun.env.PATH ?? ""}`],
      ]),
    }),
  ]);
  return { delegated, local };
};

describe("wrapped push and main-checkout delegation", (): void => {
  it(
    "queues wrapped git push pre-push checks in default",
    async (): Promise<void> => {
      using state = testWorkspace();
      memoryShims(state.path);
      await writePushGitShim(state.path);
      const out = await pushWhileHeld(state.path);
      expect(out).toContain("PUSH_START held= lane= delegated=");
      expect(out).toContain("INNER_READY held=1");
    },
    ROUTING_TEST_TIMEOUT_MS
  );

  it(
    "landing and already held pushes never queue again",
    async (): Promise<void> => {
      using state = testWorkspace();
      await preparePush(state.path);
      const land = await runAsync(pushCommand, {
        env: pushEnv(state.path, "land"),
      });
      expect(land.code, land.stderr).toBe(0);
      expect(land.stdout).toContain("PUSH_START held=1 lane=land");
      const nested = await runAsync(pushCommand, {
        env: envWith(pushEnv(state.path, ""), [["HEAVY_HELD", "1"]]),
      });
      expect(nested.code, nested.stderr).toBe(0);
      expect(nested.stdout).toContain("PUSH_START held=1");
    },
    ROUTING_TEST_TIMEOUT_MS
  );

  it("delegates worktree heavy.sh to main checkout when LIFE_TOOLS_STATE is unset and stays local when isolated", async (): Promise<void> => {
    using root = testWorkspace();
    const { wtRepo } = await setupDelegationFixture(root.path);
    const { delegated, local } = await runDelegationChecks(
      wtRepo,
      join(root.path, "state")
    );
    expect(delegated.code, delegated.stderr).toBe(0);
    expect(delegated.stdout.trim()).toBe("MAIN_HEAVY delegated=1 args=echo ok");
    expect(local.code, local.stderr).toBe(0);
    expect(local.stdout.trim()).toBe("LOCAL_OK");
  });
});
