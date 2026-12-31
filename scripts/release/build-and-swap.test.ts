import { describe, expect, test as it } from "bun:test";
import { chmodSync, copyFileSync, existsSync, writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";

const REPO = join(import.meta.dir, "../..");

function stub(binDir: string, name: string, body: string) {
  const path = join(binDir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

interface NightPart {
  attempts: number;
  date: string;
  status: "failed" | "ok";
}

async function runBuildAndSwap(
  swapScript: string,
  {
    // regression case: mac-update-from-its-menu (without the job's path, the app hides Check for Updates…)
    bunStub = 'case "$1:$LIFE_MAIN_UPDATER" in scripts/packaging/app.ts:*/tools/release-main.sh) ;; scripts/packaging/app.ts:*) exit 1 ;; esac; exit 0',
    drain = "echo 0",
    extraEnv,
    held,
    isServiceRunning = true,
    night,
    nightUp = "01:10:00",
    parked = false,
  }: {
    bunStub?: string;
    drain?: string;
    extraEnv?: Record<string, string>;
    /** The release state file holding the Mac: the owner's kill switch or the Mac's own hold. */
    held?: "hold" | "mac.hold";
    isServiceRunning?: boolean;
    /** What Life recorded of the night's two parts. */
    night?: Record<"backup" | "nightly", NightPart>;
    /** How long the night's process has run, as `ps` prints it. */
    nightUp?: string;
    /** Whether this Mac is parked for migration (`move-parked.json`). */
    parked?: boolean;
  } = {}
): Promise<{
  buildLog: string;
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
  await prepare(home, tools, bin, swapScript);
  stub(
    bin,
    "git",
    'if [ "$1" = "worktree" ] && [ "$2" = "add" ]; then mkdir -p "$5/.git"; fi; if [ "$1" = "log" ]; then echo "abc1234 stub commit"; fi; exit 0'
  );
  stub(bin, "bun", `case "$*" in *--mask*) cat ;; *) ${bunStub} ;; esac`);
  stub(bin, "codesign", "exit 0");
  const releaseState = join(home, ".local/state/life-release");
  await mkdir(releaseState, { recursive: true });
  if (held !== undefined) {
    await writeFile(join(releaseState, held), "a made-up pause\n");
  }
  if (parked) {
    const machineDir = join(home, "Library/Application Support/Life");
    await mkdir(machineDir, { recursive: true });
    await writeFile(
      join(machineDir, "move-parked.json"),
      JSON.stringify({ version: 1 })
    );
  }
  const store = join(
    home,
    "Library/Application Support/Life/state/agent-service"
  );
  await mkdir(store, { recursive: true });
  await writeFile(join(store, "agent-service.sqlite"), "fixture");
  const memory = join(store, "../memory");
  await mkdir(memory, { recursive: true });
  for (const [part, state] of Object.entries(night ?? {})) {
    await writeFile(join(memory, `${part}.json`), JSON.stringify(state));
  }
  stub(
    bin,
    "sqlite3",
    `[ "$1" = -readonly ] && [ "$2" = '${store}/agent-service.sqlite' ] || exit 2; ${drain}`
  );
  stub(bin, "sleep", `echo "$*" >> '${sleeps}'; exit 0`);
  stub(bin, "pgrep", isServiceRunning ? "echo 4242" : "exit 1");
  stub(bin, "ps", `echo ' ${nightUp}'`);

  const proc = Bun.spawnSync(
    [
      "/bin/zsh",
      "-c",
      `sleep(){ echo "$*" >> '${sleeps}'; }; script=$1; shift; source "$script"`,
      "build-swap-test",
      join(tools, "build-and-swap.sh"),
    ],
    {
      env: {
        HOME: home,
        LIFE_SIGN_IDENTITY: "STUB",
        LIFE_TOOLS_STATE: state,
        PATH: `${bin}:/usr/bin:/bin`,
        TZ: "UTC",
        ...extraEnv,
      },
      stderr: "pipe",
      stdout: "pipe",
    }
  );
  const sleepText = (await Bun.file(sleeps).exists())
    ? await readFile(sleeps, "utf-8")
    : "";
  const buildLogFile = join(state, "build.log");
  const buildLog = (await Bun.file(buildLogFile).exists())
    ? await readFile(buildLogFile, "utf-8")
    : "";
  return {
    buildLog,
    exitCode: proc.exitCode ?? 1,
    sleeps: sleepText.trim().split("\n").filter(Boolean),
    stderr: proc.stderr.toString(),
    stdout: proc.stdout.toString(),
  };
}

describe("build-and-swap", () => {
  it("refuses unreadable and busy prior stores before swap", async (): Promise<void> => {
    const run = (drain: string): ReturnType<typeof runBuildAndSwap> =>
      runBuildAndSwap("#!/bin/zsh\necho SWAP_OK\nexit 0\n", { drain });
    const busy = await run("echo 1");
    expect(busy.stdout).toContain("DRAIN_BUSY");
    expect(busy.exitCode).toBe(1);
    expect((await run("exit 2")).stdout).toContain("DRAIN_UNREADABLE");
  });
  // Regression case: release-hold-stops-a-build (22 Dec 2026): a hold placed during a build was read only before it, so
  // the swap still replaced the app.
  it("release-hold-stops-a-build: a hold placed during the build stops it at the swap", async () => {
    for (const held of ["hold", "mac.hold"] as const) {
      const result = await runBuildAndSwap(
        "#!/bin/zsh\necho SWAP_OK\nexit 0\n",
        { held }
      );
      expect(result.stdout).toContain("SWAP_HELD");
      expect(result.stdout).not.toContain("SWAP_OK");
      expect(result.exitCode).toBe(1);
    }
  });
  // Regression case: release-mac-parked (26 Dec 2026): a parked Mac leaves helpers stopped, so swapping failed health
  // and rollback recovery and held the computer lane.
  it("release-mac-parked: a Mac parked for migration stops before building or swapping", async () => {
    const beforeBuild = await runBuildAndSwap(
      "#!/bin/zsh\necho SWAP_OK\nexit 0\n",
      { parked: true }
    );
    expect(beforeBuild.stdout.trim()).toBe("SWAP_PARKED");
    expect(beforeBuild.exitCode).toBe(1);

    const duringBuild = await runBuildAndSwap(
      "#!/bin/zsh\necho SWAP_OK\nexit 0\n",
      {
        bunStub:
          'if [ "$1" = "scripts/packaging/app.ts" ]; then mkdir -p "$HOME/Library/Application Support/Life"; echo \'{"version":1}\' > "$HOME/Library/Application Support/Life/move-parked.json"; fi; exit 0',
      }
    );
    expect(duringBuild.stdout).toContain("SWAP_PARKED");
    expect(duringBuild.stdout).not.toContain("SWAP_OK");
    expect(duringBuild.exitCode).toBe(1);
  });
  // Regression case: swap-cuts-the-night (24 Dec 2026): each swap began the night again, so two days had no night and no
  // backup.
  it("swap-cuts-the-night: a running night holds the swap until its backup is made", async () => {
    const swap = "#!/bin/zsh\necho SWAP_OK\nexit 0\n";
    const ok = {
      attempts: 0,
      date: new Date().toISOString().slice(0, 10),
      status: "ok",
    } as const;
    const due = { ...ok, date: "2026-01-01" };
    const failed = { ...ok, attempts: 1, status: "failed" } as const;
    const swapsOver = async (
      night: Record<"backup" | "nightly", NightPart>,
      nightUp?: string
    ) => (await runBuildAndSwap(swap, { night, nightUp })).stdout.trim();
    const [night, backup, retry, done, outOfTries, hung, hungForDays] =
      await Promise.all([
        swapsOver({ backup: due, nightly: due }),
        swapsOver({ backup: due, nightly: ok }),
        swapsOver({ backup: failed, nightly: ok }),
        swapsOver({ backup: ok, nightly: ok }),
        swapsOver({ backup: { ...failed, attempts: 3 }, nightly: ok }),
        swapsOver({ backup: due, nightly: due }, "08:00:01"),
        swapsOver({ backup: due, nightly: due }, "1-00:00:00"),
      ]);
    expect([night, backup, retry]).toEqual([
      "NIGHT_BUSY",
      "NIGHT_BUSY",
      "NIGHT_BUSY",
    ]);
    for (const swapped of [done, outOfTries, hung, hungForDays]) {
      expect(swapped).toContain("SWAP_OK");
    }
  });
  it("never waits on a leftover open turn when no agent service runs", async () => {
    const result = await runBuildAndSwap("#!/bin/zsh\necho SWAP_OK\nexit 0\n", {
      drain: "echo 1",
      isServiceRunning: false,
    });
    expect(result.stdout).toContain("SWAP_OK");
    expect(result.exitCode).toBe(0);
  });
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

  // Regression case (#4727): builds in a standing worktree pinned to the requested commit even when the shared checkout
  // moves to a newer commit.
  it("builds from its own standing worktree at the exact commit even when the shared checkout moved", async () => {
    using ws = testWorkspace();
    const home = join(ws.path, "home");
    const repo = join(home, "Work", "life");
    const state = join(ws.path, "tools-state");
    const tools = join(ws.path, "tools");
    const bin = join(ws.path, "bin");
    const builtAt = join(ws.path, "built-at.txt");
    await prepare(home, tools, bin, "#!/bin/zsh\necho SWAP_OK\nexit 0\n");
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(["git", ...args], {
        cwd: repo,
        env: {
          ...process.env,
          GIT_AUTHOR_EMAIL: "t@example.invalid",
          GIT_AUTHOR_NAME: "T",
          GIT_COMMITTER_EMAIL: "t@example.invalid",
          GIT_COMMITTER_NAME: "T",
        },
        stderr: "pipe",
        stdout: "pipe",
      });
      expect(r.exitCode).toBe(0);
      return r.stdout.toString().trim();
    };
    git("init", "-q");
    await writeFile(join(repo, "f.txt"), "v1\n");
    git("add", "f.txt");
    git("commit", "-qm", "first");
    const first = git("rev-parse", "HEAD");
    await writeFile(join(repo, "f.txt"), "v2\n");
    git("add", "f.txt");
    git("commit", "-qm", "second");
    const second = git("rev-parse", "HEAD");
    expect(second).not.toBe(first);

    stub(
      bin,
      "bun",
      `case "$*" in *--mask*) cat ;; scripts/packaging/app.ts*) printf '%s\\n%s\\n' "$PWD" "$(git rev-parse HEAD)" > '${builtAt}'; exit 0 ;; *) exit 0 ;; esac`
    );
    stub(bin, "codesign", "exit 0");
    stub(bin, "pgrep", "exit 1");

    const proc = Bun.spawnSync(
      ["/bin/zsh", join(tools, "build-and-swap.sh"), first],
      {
        env: {
          HOME: home,
          LIFE_RELEASE_REPO: repo,
          LIFE_SIGN_IDENTITY: "STUB",
          LIFE_TOOLS_STATE: state,
          PATH: `${bin}:/usr/bin:/bin`,
          TZ: "UTC",
        },
        stderr: "pipe",
        stdout: "pipe",
      }
    );
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString()).toContain("SWAP_OK");
    const [cwd, sha] = (await readFile(builtAt, "utf-8")).trim().split("\n");
    expect(cwd).toEndWith("/Library/Caches/life-build/mac-build");
    expect(sha).toBe(first);
    expect(git("rev-parse", "HEAD")).toBe(second);
  });

  it("removes a registered legacy derived/mac-build worktree after creating the new one", async () => {
    using ws = testWorkspace();
    const home = join(ws.path, "home");
    const repo = join(home, "Work", "life");
    const state = join(ws.path, "tools-state");
    const tools = join(ws.path, "tools");
    const bin = join(ws.path, "bin");
    const builtAt = join(ws.path, "built-at.txt");
    await prepare(home, tools, bin, "#!/bin/zsh\necho SWAP_OK\nexit 0\n");
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(["git", ...args], {
        cwd: repo,
        env: {
          ...process.env,
          GIT_AUTHOR_EMAIL: "t@example.invalid",
          GIT_AUTHOR_NAME: "T",
          GIT_COMMITTER_EMAIL: "t@example.invalid",
          GIT_COMMITTER_NAME: "T",
        },
        stderr: "pipe",
        stdout: "pipe",
      });
      expect(r.exitCode).toBe(0);
      return r.stdout.toString().trim();
    };
    git("init", "-q");
    await writeFile(join(repo, "f.txt"), "v1\n");
    git("add", "f.txt");
    git("commit", "-qm", "first");
    const first = git("rev-parse", "HEAD");
    const legacyTree = join(repo, "derived/mac-build");
    await mkdir(join(repo, "derived"), { recursive: true });
    git("worktree", "add", "--detach", "--quiet", legacyTree, first);

    stub(
      bin,
      "bun",
      `case "$*" in *--mask*) cat ;; scripts/packaging/app.ts*) printf '%s\\n%s\\n' "$PWD" "$(git rev-parse HEAD)" > '${builtAt}'; exit 0 ;; *) exit 0 ;; esac`
    );
    stub(bin, "codesign", "exit 0");
    stub(bin, "pgrep", "exit 1");

    const proc = Bun.spawnSync(
      ["/bin/zsh", join(tools, "build-and-swap.sh"), first],
      {
        env: {
          HOME: home,
          LIFE_RELEASE_REPO: repo,
          LIFE_SIGN_IDENTITY: "STUB",
          LIFE_TOOLS_STATE: state,
          PATH: `${bin}:/usr/bin:/bin`,
          TZ: "UTC",
        },
        stderr: "pipe",
        stdout: "pipe",
      }
    );
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString()).toContain("SWAP_OK");
    expect(existsSync(legacyTree)).toBe(false);
    const [cwd, sha] = (await readFile(builtAt, "utf-8")).trim().split("\n");
    expect(cwd).toEndWith("/Library/Caches/life-build/mac-build");
    expect(sha).toBe(first);
  });

  it("leaves an unregistered folder at derived/mac-build alone", async () => {
    using ws = testWorkspace();
    const home = join(ws.path, "home");
    const repo = join(home, "Work", "life");
    const state = join(ws.path, "tools-state");
    const tools = join(ws.path, "tools");
    const bin = join(ws.path, "bin");
    await prepare(home, tools, bin, "#!/bin/zsh\necho SWAP_OK\nexit 0\n");
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(["git", ...args], {
        cwd: repo,
        env: {
          ...process.env,
          GIT_AUTHOR_EMAIL: "t@example.invalid",
          GIT_AUTHOR_NAME: "T",
          GIT_COMMITTER_EMAIL: "t@example.invalid",
          GIT_COMMITTER_NAME: "T",
        },
        stderr: "pipe",
        stdout: "pipe",
      });
      expect(r.exitCode).toBe(0);
      return r.stdout.toString().trim();
    };
    git("init", "-q");
    await writeFile(join(repo, "f.txt"), "v1\n");
    git("add", "f.txt");
    git("commit", "-qm", "first");
    const first = git("rev-parse", "HEAD");
    const unregistered = join(repo, "derived/mac-build");
    await mkdir(unregistered, { recursive: true });
    await writeFile(join(unregistered, "keep.txt"), "stay\n");

    stub(bin, "bun", 'case "$*" in *--mask*) cat ;; *) exit 0 ;; esac');
    stub(bin, "codesign", "exit 0");
    stub(bin, "pgrep", "exit 1");

    const proc = Bun.spawnSync(
      ["/bin/zsh", join(tools, "build-and-swap.sh"), first],
      {
        env: {
          HOME: home,
          LIFE_RELEASE_REPO: repo,
          LIFE_SIGN_IDENTITY: "STUB",
          LIFE_TOOLS_STATE: state,
          PATH: `${bin}:/usr/bin:/bin`,
          TZ: "UTC",
        },
        stderr: "pipe",
        stdout: "pipe",
      }
    );
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString()).toContain("SWAP_OK");
    expect(await readFile(join(unregistered, "keep.txt"), "utf-8")).toBe(
      "stay\n"
    );
  });

  it("logs and continues when removing the legacy derived/mac-build worktree fails", async () => {
    using ws = testWorkspace();
    const home = join(ws.path, "home");
    const repo = join(home, "Work", "life");
    const state = join(ws.path, "tools-state");
    const tools = join(ws.path, "tools");
    const bin = join(ws.path, "bin");
    await prepare(home, tools, bin, "#!/bin/zsh\necho SWAP_OK\nexit 0\n");
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(["git", ...args], {
        cwd: repo,
        env: {
          ...process.env,
          GIT_AUTHOR_EMAIL: "t@example.invalid",
          GIT_AUTHOR_NAME: "T",
          GIT_COMMITTER_EMAIL: "t@example.invalid",
          GIT_COMMITTER_NAME: "T",
        },
        stderr: "pipe",
        stdout: "pipe",
      });
      expect(r.exitCode).toBe(0);
      return r.stdout.toString().trim();
    };
    git("init", "-q");
    await writeFile(join(repo, "f.txt"), "v1\n");
    git("add", "f.txt");
    git("commit", "-qm", "first");
    const first = git("rev-parse", "HEAD");
    const legacyTree = join(repo, "derived/mac-build");
    await mkdir(join(repo, "derived"), { recursive: true });
    git("worktree", "add", "--detach", "--quiet", legacyTree, first);

    stub(
      bin,
      "git",
      'if [ "$1" = "worktree" ] && [ "$2" = "remove" ]; then exit 1; fi; exec /usr/bin/git "$@"'
    );
    stub(bin, "bun", 'case "$*" in *--mask*) cat ;; *) exit 0 ;; esac');
    stub(bin, "codesign", "exit 0");
    stub(bin, "pgrep", "exit 1");

    const proc = Bun.spawnSync(
      ["/bin/zsh", join(tools, "build-and-swap.sh"), first],
      {
        env: {
          HOME: home,
          LIFE_RELEASE_REPO: repo,
          LIFE_SIGN_IDENTITY: "STUB",
          LIFE_TOOLS_STATE: state,
          PATH: `${bin}:/usr/bin:/bin`,
          TZ: "UTC",
        },
        stderr: "pipe",
        stdout: "pipe",
      }
    );
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString()).toContain("SWAP_OK");
    expect(proc.stderr.toString()).toContain(
      "build-and-swap: could not remove old worktree"
    );
    expect(existsSync(legacyTree)).toBe(true);
  });

  it("handles both unprovisioned and provisioned Catalyst runs locally", async () => {
    const swap = "#!/bin/zsh\necho SWAP_OK\nexit 0\n";
    // Without LIFE_CATALYST_PROVISIONING_PROFILE, passes --allow-unprovisioned-catalyst and logs clearly.
    const unprovisioned = await runBuildAndSwap(swap, {
      bunStub:
        'if [ "$1" = "scripts/packaging/app.ts" ]; then case " $* " in *" --allow-unprovisioned-catalyst "*) ;; *) exit 1 ;; esac; [ -z "$LIFE_CATALYST_PROVISIONING_PROFILE" ] || exit 1; fi; exit 0',
    });
    expect(unprovisioned.exitCode).toBe(0);
    expect(unprovisioned.stdout).toContain("CATALYST_UNPROVISIONED:");
    expect(unprovisioned.stdout).toContain("--allow-unprovisioned-catalyst");
    expect(unprovisioned.buildLog).toContain("CATALYST_UNPROVISIONED:");

    // release-main.sh preserves CATALYST_UNPROVISIONED in its release log on SWAP_OK.
    const releaseMain = await readFile(
      join(REPO, "tools", "release-main.sh"),
      "utf-8"
    );
    expect(releaseMain).toContain("CATALYST_UNPROVISIONED");
    const parentLog = Bun.spawnSync(
      [
        "/bin/zsh",
        "-c",
        `say() { print -r -- "$*"; }; HEAD=abcdef123456; out=$'CATALYST_UNPROVISIONED: test warning\\nSWAP_OK'; [[ $out == *CATALYST_UNPROVISIONED* ]] && say "mac warning \${HEAD:0:9}: $(print -r -- $out | grep -m1 CATALYST_UNPROVISIONED)"; say "mac released \${HEAD:0:9}: $(print -r -- $out | grep SWAP_OK)"`,
      ],
      { stdout: "pipe" }
    );
    expect(parentLog.exitCode).toBe(0);
    expect(parentLog.stdout.toString()).toContain(
      "mac warning abcdef123: CATALYST_UNPROVISIONED: test warning"
    );
    expect(parentLog.stdout.toString()).toContain(
      "mac released abcdef123: SWAP_OK"
    );

    // With LIFE_CATALYST_PROVISIONING_PROFILE set, forwards it without --allow-unprovisioned-catalyst.
    const provisioned = await runBuildAndSwap(swap, {
      bunStub:
        'if [ "$1" = "scripts/packaging/app.ts" ]; then case " $* " in *" --allow-unprovisioned-catalyst "*) exit 1 ;; esac; [ "$LIFE_CATALYST_PROVISIONING_PROFILE" = "/tmp/test.provisionprofile" ] || exit 1; fi; exit 0',
      extraEnv: {
        LIFE_CATALYST_PROVISIONING_PROFILE: "/tmp/test.provisionprofile",
      },
    });
    expect(provisioned.exitCode).toBe(0);
    expect(provisioned.stdout).not.toContain("--allow-unprovisioned-catalyst");
  });
});

const prepare = async (
  home: string,
  tools: string,
  bin: string,
  swapScript: string
): Promise<void> => {
  await mkdir(join(home, "Work", "life"), { recursive: true });
  await mkdir(tools, { recursive: true });
  await mkdir(bin, { recursive: true });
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
};
