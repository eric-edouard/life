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
  merge-base) echo '${tree}' ;;
  rev-parse)
    case "$*" in
      *--git-common-dir*) echo "\${GIT_COMMON_DIR:-${tree}}" ;;
      *) echo '${tree}' ;;
    esac
    ;;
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
if [ "$MODE" = portable-pass ]; then
  printf '%s\\t%s\\t%s\\n' "$*" "$TMPDIR" "\${HEAVY_HELD:-}" >> "$MARKER_DIR/steps.log"
  exit 0
fi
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
  gitCommon: string;
  home: string;
  marker: string;
  root: string;
  state: string;
  tmp: string;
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
  const f: Fixture = {
    bin: join(root, "bin"),
    cwd: join(root, "repo"),
    gitCommon: join(root, "git-common"),
    home: join(root, "home"),
    marker: join(root, "marker"),
    root,
    state: join(root, "tools-state"),
    tmp: join(root, "tmp"),
  };
  await Promise.all([
    mkdir(join(f.cwd, ".claude/skills"), { recursive: true }),
    mkdir(join(f.cwd, "apps/server/src"), { recursive: true }),
    mkdir(f.bin),
    mkdir(f.gitCommon),
    mkdir(f.home),
    mkdir(f.marker),
    mkdir(f.state),
    mkdir(f.tmp),
  ]);
  await Promise.all([
    writeFile(join(f.cwd, "apps/server/src/fixture.ts"), ""),
    writeFile(join(f.bin, "bun"), fakeBun, { mode: EXEC_MODE }),
    writeFile(join(f.bin, "git"), fakeGit, { mode: EXEC_MODE }),
    writeFile(join(f.bin, "gh"), "#!/bin/sh\nexit 0\n", { mode: EXEC_MODE }),
    writeFile(
      join(f.bin, "memory_pressure"),
      "#!/bin/sh\necho 'System-wide memory free percentage: 80%'\n",
      { mode: EXEC_MODE }
    ),
    writeFile(
      join(f.bin, "sysctl"),
      "#!/bin/sh\necho 'total = 2048.00M  used = 0.00M  free = 2048.00M'\n",
      { mode: EXEC_MODE }
    ),
  ]);
  return f;
};

const fixtureEnv = (
  f: Fixture,
  mode: string,
  extra: [string, string][] = []
): Record<string, string> =>
  Object.fromEntries([
    ["GIT_COMMON_DIR", f.gitCommon],
    ["HEAVY_HELD", "1"],
    ["HOME", f.home],
    ["LIFE_TOOLS_STATE", f.state],
    ["MARKER_DIR", f.marker],
    ["MODE", mode],
    ["PATH", `${f.bin}:/usr/bin:/bin`],
    ["TMPDIR", f.tmp],
    ...extra,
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
  runTmp: string;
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
    runTmp,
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
        expect({
          hasTmpAfter: result.hasTmpAfter,
          hasTmpBefore: result.hasTmpBefore,
          isAliveBefore: result.isAliveBefore,
          isKilledAfter: result.isKilledAfter,
          usesOsTmp: result.runTmp.startsWith(join(f.tmp, "life-check-")),
        }).toStrictEqual({
          hasTmpAfter: false,
          hasTmpBefore: true,
          isAliveBefore: true,
          isKilledAfter: true,
          usesOsTmp: true,
        });
        expect(result.code).not.toBe(0);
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
        expect(result.runTmp.startsWith(join(f.tmp, "life-check-"))).toBe(true);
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

const LIVE_STEP_MARKERS = [
  "scripts/gates/baselines.ts",
  "scripts/gates/cases-check.ts",
  "scripts/gates/scrub-check.ts",
  "apps/voice-server/scripts/eval-voices.ts",
] as const;

const readRecordedSteps = async (marker: string): Promise<string[][]> =>
  (await readFile(join(marker, "steps.log"), "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\t"));

const runPortableCheck = async (
  f: Fixture,
  preload?: string
): Promise<{ code: number; stderr: string; stepLines: string[][] }> => {
  const args =
    preload === undefined
      ? [process.execPath, "--no-env-file", check]
      : [process.execPath, "--no-env-file", "--preload", preload, check];
  const proc = Bun.spawn(args, {
    cwd: f.cwd,
    env: fixtureEnv(f, "portable-pass", [["HEAVY_HELD", ""]]),
    stderr: "pipe",
    stdout: "ignore",
    timeout: TIMEOUT_MS,
  });
  const [code, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stderr).text(),
  ]);
  return { code, stderr, stepLines: await readRecordedSteps(f.marker) };
};

const hasAllLiveSteps = (stepLines: string[][]): boolean => {
  const commands = stepLines.map(([cmd]) => cmd ?? "");
  return LIVE_STEP_MARKERS.every((marker) =>
    commands.some((cmd) => cmd.includes(marker))
  );
};

const runLinuxPortableScenario = async (
  f: Fixture
): Promise<{
  code: number;
  passed: string;
  stateEntries: string[];
  stderr: string;
  stepLines: string[][];
  tmpEntries: string[];
}> => {
  const preload = join(f.root, "linux-platform.ts");
  await writeFile(
    preload,
    'Object.defineProperty(process, "platform", { value: "linux" });\n'
  );
  const { code, stderr, stepLines } = await runPortableCheck(f, preload);
  const [stateEntries, tmpEntries, passed] = await Promise.all([
    readdir(f.state),
    readdir(f.tmp),
    readFile(join(f.gitCommon, "life-check-passed"), "utf8"),
  ]);
  return {
    code,
    passed: passed.trim(),
    stateEntries,
    stderr,
    stepLines,
    tmpEntries,
  };
};

describe("check runner portability off Darwin", () => {
  it(
    "skips Mac heavy scheduler off Darwin, uses OS TMPDIR, keeps live steps intact, and records platform=linux",
    async () => {
      const f = await setupFixture();
      try {
        const res = await runLinuxPortableScenario(f);
        expect(res.code, res.stderr).toBe(0);
        expect({
          hasLiveSteps: hasAllLiveSteps(res.stepLines),
          passed: res.passed,
          stateEntries: res.stateEntries,
          tmpEntries: res.tmpEntries,
          usesOsTmpWithoutHeavy:
            res.stepLines.length > 0 &&
            res.stepLines.every(
              ([, stepTmp, heavyHeld]) =>
                stepTmp?.startsWith(join(f.tmp, "life-check-")) &&
                heavyHeld === ""
            ),
        }).toStrictEqual({
          hasLiveSteps: true,
          passed: `${tree} full=0 platform=linux swift=0`,
          stateEntries: [],
          tmpEntries: [],
          usesOsTmpWithoutHeavy: true,
        });
      } finally {
        await rm(f.root, { force: true, recursive: true });
      }
    },
    TIMEOUT_MS
  );
});

describe("check runner Mac heavy scheduler policy", () => {
  it(
    "preserves Mac heavy scheduler queueing on Darwin when HEAVY_HELD is unset",
    async () => {
      const f = await setupFixture();
      try {
        const { code, stderr, stepLines } = await runPortableCheck(f);
        const isDarwin = process.platform === "darwin";
        expect(code, stderr).toBe(0);
        expect(await hasPath(join(f.state, "queue"))).toBe(isDarwin);
        expect(await readdir(f.tmp)).toStrictEqual([]);
        const liveStep = stepLines.find(([cmd]) =>
          (cmd ?? "").includes("scripts/gates/baselines.ts")
        );
        expect(liveStep?.[2]).toBe(isDarwin ? "1" : "");
      } finally {
        await rm(f.root, { force: true, recursive: true });
      }
    },
    TIMEOUT_MS
  );
});
