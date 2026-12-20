import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { LIFE_CODE_DIR } from "../../apps/server/src/core/paths";
import { createCleanEnv, installMarkerShim, readMarkerLog } from "./clean-env";
import { runPackagedOnboarding } from "./packaged-onboarding";
import { parseLsofUdpAddresses } from "./pair-fixture";

test("clean-env hostile git config breaks raw git commit while keeping user home isolated", () => {
  const clean = createCleanEnv({ hostileGit: true });
  try {
    const repo = join(clean.root, "raw-repo");
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "note.txt"), "hello\n");

    // Strip GIT_DIR so git targets `repo`, while still inheriting hostile ~/.gitconfig (mandatory SSH signing + failing hook).
    const {
      GIT_DIR: _d,
      GIT_INDEX_FILE: _i,
      GIT_WORK_TREE: _w,
      ...envWithHostileHome
    } = clean.env;

    const init = Bun.spawnSync(["git", "-C", repo, "init"], {
      env: envWithHostileHome,
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(init.exitCode).toBe(0);
    Bun.spawnSync(["git", "-C", repo, "add", "note.txt"], {
      env: envWithHostileHome,
      stderr: "pipe",
      stdout: "pipe",
    });
    const rawCommit = Bun.spawnSync(
      [
        "git",
        "-C",
        repo,
        "commit",
        "-m",
        "should fail under hostile gitconfig",
      ],
      {
        env: envWithHostileHome,
        stderr: "pipe",
        stdout: "pipe",
      }
    );
    expect(rawCommit.exitCode).not.toBe(0);
    expect(clean.env.HOME).toBe(clean.homeDir);
    expect(clean.env.LIFE_OWNER_DATA_DIR).toBe(clean.dataDir);
    expect(clean.env.LIFE_STATE_DIR).toBe(clean.stateDir);
    expect(clean.env.LIFE_DISABLE_REPORTING).toBe("1");
  } finally {
    clean.cleanup();
  }
});

test("installMarkerShim proves synthetic executable selection and exposes shadowing when PATH order is wrong", () => {
  const clean = createCleanEnv();
  try {
    const shimDir = join(clean.root, "shims");
    const shadowDir = join(clean.root, "bundled-shadow");
    const markerFile = join(clean.root, "markers.jsonl");
    const shadowMarkerFile = join(clean.root, "shadow-markers.jsonl");

    installMarkerShim(shimDir, "gog", markerFile, {
      exitCode: 0,
      stdout: "fake-gog\n",
    });
    installMarkerShim(shadowDir, "gog", shadowMarkerFile, {
      exitCode: 0,
      stdout: "bundled-gog\n",
    });

    // When shimDir leads PATH, the synthetic shim marker is recorded.
    const direct = Bun.spawnSync(["gog", "auth", "status"], {
      env: { ...clean.env, PATH: `${shimDir}:${clean.env.PATH}` },
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(direct.exitCode).toBe(0);
    expect(readMarkerLog(markerFile)).toMatchObject([
      { argv: ["auth", "status"], bin: "gog" },
    ]);

    // When a bundled tool precedes shimDir on PATH, marker assertion detects that shimDir was NOT invoked.
    const shadowed = Bun.spawnSync(["gog", "auth", "status"], {
      env: { ...clean.env, PATH: `${shadowDir}:${shimDir}:${clean.env.PATH}` },
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(shadowed.exitCode).toBe(0);
    expect(readMarkerLog(markerFile)).toHaveLength(1);
    expect(readMarkerLog(shadowMarkerFile)).toHaveLength(1);
  } finally {
    clean.cleanup();
  }
});

test("parseLsofUdpAddresses extracts direct loopback IPv4 and IPv6 addresses on macOS", () => {
  const sample = [
    "COMMAND   PID USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME",
    "life    12345 demo   18u  IPv4 0x1234567890abcdef      0t0  UDP *:54321",
    "life    12345 demo   19u  IPv6 0x1234567890abcde0      0t0  UDP [::]:54322",
    "life    12345 demo   20u  IPv4 0x1234567890abcde1      0t0  UDP 127.0.0.1:54323",
    "life    12345 demo   21u  IPv4 0x1234567890abcde2      0t0  UDP 10.0.0.5:9999",
  ].join("\n");
  expect(parseLsofUdpAddresses(sample)).toStrictEqual([
    "127.0.0.1:54321",
    "[::1]:54322",
    "127.0.0.1:54323",
  ]);
});

test("packaged-onboarding runs full genuine init + clean restart + pair --link + marker shims under hostile clean-env", async () => {
  const bunBinDir = dirname(process.execPath);
  // Add bun's own bin dir only because we invoke the TypeScript CLI via `process.execPath`;
  // compiled packaged binaries run with zero extra PATH.
  const cli = join(
    LIFE_CODE_DIR,
    "apps/server/src/agent-service/life-entry.ts"
  );
  const report = await runPackagedOnboarding({
    cmd: [process.execPath, cli],
    lifeCodeDir: LIFE_CODE_DIR,
    syntheticProviders: true,
  });
  expect(bunBinDir.length).toBeGreaterThan(0);
  expect(report).toStrictEqual({
    dataRepoHasZeroRemotes: true,
    genuinePassed: true,
    pairLinkValid: true,
    restartedCleanly: true,
    syntheticMarkersHit: 2,
  });
}, 60_000);
