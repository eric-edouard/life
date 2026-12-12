import { describe, expect, it } from "bun:test";
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { untilAnswers } from "@life/server/src/core/proc";

const check = join(import.meta.dir, "check.ts");
const SHA1_LENGTH = 40;
const EXEC_MODE = 0o700;
const TIMEOUT_MS = 15_000;
const SIGTERM_TIMEOUT_MS = 20_000;
const POLL_LIMIT_MS = 10_000;
const POLL_EVERY_MS = 25;
const tree = "d".repeat(SHA1_LENGTH);

const fakeGit = `#!/bin/sh
case "$3" in
  merge-base|rev-parse) echo '${tree}' ;;
  status) ;;
  diff)
    case "$*" in
      *--diff-filter=*) ;;
      *) echo apps/server/src/fixture.ts ;;
    esac
    ;;
esac
exit 0
`;

const fakeBun = `#!/bin/sh
case "$MODE:$*" in
  sibling-fail:scripts/gates/baselines.ts) exit 6 ;;
  sibling-fail:scripts/gates/slow-tests.ts*)
    echo ran-slow-tests >> "$MARKER_DIR/slow-called"
    exit 0
    ;;
  sibling-fail:test*--reporter-outfile=*/test-*.xml*)
    for arg do
      case "$arg" in
        --reporter-outfile=*)
          printf '%s\\n' '<testsuites><testsuite name="apps/server/src/fixture.test.ts" file="apps/server/src/fixture.test.ts" tests="1" time="1.0" /></testsuites>' > "\${arg#*=}"
          ;;
      esac
    done
    exit 0
    ;;
  sigterm:scripts/gates/baselines.ts)
    echo $$ > "$MARKER_DIR/child.pid"
    echo "$TMPDIR" > "$MARKER_DIR/run.tmp"
    exec sleep 30
    ;;
  slow-sigterm:test*--reporter-outfile=*/test-*.xml*)
    for arg do
      case "$arg" in
        --reporter-outfile=*)
          printf '%s\\n' '<testsuites><testsuite name="apps/server/src/fixture.test.ts" file="apps/server/src/fixture.test.ts" tests="1" time="9.0" /></testsuites>' > "\${arg#*=}"
          ;;
      esac
    done
    exit 0
    ;;
  slow-sigterm:scripts/gates/slow-tests.ts*)
    echo $$ > "$MARKER_DIR/child.pid"
    echo "$TMPDIR" > "$MARKER_DIR/run.tmp"
    exec sleep 30
    ;;
esac
exit 0
`;

interface Fixture {
  bin: string;
  cwd: string;
  home: string;
  marker: string;
  root: string;
}

const hasPath = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

const setupFixture = async (): Promise<Fixture> => {
  const root = await mkdtemp(join(tmpdir(), "life-check-runner-"));
  const cwd = join(root, "repo");
  const bin = join(root, "bin");
  const home = join(root, "home");
  const marker = join(root, "marker");
  await Promise.all([
    mkdir(join(cwd, ".claude/skills"), { recursive: true }),
    mkdir(join(cwd, "apps/server/src"), { recursive: true }),
    mkdir(bin),
    mkdir(home),
    mkdir(marker),
  ]);
  await Promise.all([
    writeFile(join(cwd, "apps/server/src/fixture.ts"), ""),
    writeFile(join(bin, "bun"), fakeBun, { mode: EXEC_MODE }),
    writeFile(join(bin, "git"), fakeGit, { mode: EXEC_MODE }),
    writeFile(join(bin, "gh"), "#!/bin/sh\nexit 0\n", { mode: EXEC_MODE }),
  ]);
  return { bin, cwd, home, marker, root };
};

const fixtureEnv = (f: Fixture, mode: string): Record<string, string> =>
  Object.fromEntries([
    ["HEAVY_HELD", "1"],
    ["HOME", f.home],
    ["MARKER_DIR", f.marker],
    ["MODE", mode],
    ["PATH", `${f.bin}:/usr/bin:/bin`],
  ]);

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitForPid = (marker: string): Promise<number> =>
  untilAnswers(
    async (): Promise<number | undefined> => {
      const text = await readFile(join(marker, "child.pid"), "utf8").catch(
        (): string => ""
      );
      const pid = Number(text.trim());
      return pid > 0 ? pid : undefined;
    },
    "child pid",
    POLL_LIMIT_MS,
    POLL_EVERY_MS
  );

const runSigtermCleanup = async (
  f: Fixture,
  mode = "sigterm"
): Promise<{
  code: number;
  hasTmpAfter: boolean;
  hasTmpBefore: boolean;
  isAliveBefore: boolean;
  isKilledAfter: boolean;
  runningEntries: number;
}> => {
  const proc = Bun.spawn([process.execPath, "--no-env-file", check], {
    cwd: f.cwd,
    env: fixtureEnv(f, mode),
    stderr: "pipe",
    stdout: "ignore",
  });
  const childPid = await waitForPid(f.marker);
  const runTmp = (await readFile(join(f.marker, "run.tmp"), "utf8")).trim();
  const isAliveBefore = isAlive(childPid);
  const hasTmpBefore = await hasPath(runTmp);
  proc.kill("SIGTERM");
  const code = await proc.exited;
  const isKilledAfter = await untilAnswers(
    async (): Promise<true | undefined> =>
      isAlive(childPid) ? undefined : true,
    "child killed on sigterm",
    POLL_LIMIT_MS,
    POLL_EVERY_MS
  );
  return {
    code,
    hasTmpAfter: await hasPath(runTmp),
    hasTmpBefore,
    isAliveBefore,
    isKilledAfter,
    runningEntries: (await readdir(join(f.cwd, "derived/check/running")))
      .length,
  };
};

describe("check runner failure visibility and cleanup", () => {
  it(
    "skips slow-tests when a sibling step already failed and still fails the check",
    async () => {
      const f = await setupFixture();
      try {
        const proc = Bun.spawn([process.execPath, "--no-env-file", check], {
          cwd: f.cwd,
          env: fixtureEnv(f, "sibling-fail"),
          stderr: "pipe",
          stdout: "ignore",
          timeout: TIMEOUT_MS,
        });
        const [code, stderr] = await Promise.all([
          proc.exited,
          new Response(proc.stderr).text(),
        ]);
        expect(code).toBe(1);
        expect(stderr).toContain("baselines");
        expect(await hasPath(join(f.marker, "slow-called"))).toBe(false);
      } finally {
        await rm(f.root, { force: true, recursive: true });
      }
    },
    TIMEOUT_MS
  );

  it(
    "terminates detached child steps and removes the per-run temp dir on sigterm",
    async () => {
      const f = await setupFixture();
      try {
        const result = await runSigtermCleanup(f);
        expect(result.isAliveBefore).toBe(true);
        expect(result.hasTmpBefore).toBe(true);
        expect(result.code).not.toBe(0);
        expect(result.isKilledAfter).toBe(true);
        expect(result.hasTmpAfter).toBe(false);
        expect(result.runningEntries).toBeGreaterThan(0);
      } finally {
        await rm(f.root, { force: true, recursive: true });
      }
    },
    SIGTERM_TIMEOUT_MS
  );
});

describe("check runner slow-tests abort cleanup", () => {
  it(
    "terminates slow-tests subprocesses and removes run temp dir on sigterm",
    async () => {
      const f = await setupFixture();
      try {
        const result = await runSigtermCleanup(f, "slow-sigterm");
        expect(result.isAliveBefore).toBe(true);
        expect(result.hasTmpBefore).toBe(true);
        expect(result.code).not.toBe(0);
        expect(result.isKilledAfter).toBe(true);
        expect(result.hasTmpAfter).toBe(false);
      } finally {
        await rm(f.root, { force: true, recursive: true });
      }
    },
    SIGTERM_TIMEOUT_MS
  );
});
