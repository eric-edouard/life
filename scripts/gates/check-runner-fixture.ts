import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
      *) printf '%s\\0' apps/server/src/fixture.ts ;;
    esac
    ;;
esac
exit 0
`;

const fakeBun = `#!/bin/sh
if [ "$MODE" = portable-pass ]; then
  printf '%s\\t%s\\t%s' "$*" "$TMPDIR" "\${HEAVY_HELD:-}" > "$MARKER_DIR/step-$$"
  exit $?
fi
case "$MODE:$*" in
  interrupted*:scripts/gates/baselines.ts) kill -TERM $$ ;;
  interrupted-mixed:test*) echo "test finding"; exit 1 ;;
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
    echo "$TMPDIR" > "$MARKER_DIR/run.tmp"
    echo $$ > "$MARKER_DIR/staging"
    mv "$MARKER_DIR/staging" "$MARKER_DIR/child.pid"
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
    echo "$TMPDIR" > "$MARKER_DIR/run.tmp"
    echo $$ > "$MARKER_DIR/staging"
    mv "$MARKER_DIR/staging" "$MARKER_DIR/child.pid"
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
  runner: string[];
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

const setupFixture = async (runner: string[]): Promise<Fixture> => {
  const root = await mkdtemp(join(tmpdir(), "life-check-runner-"));
  const f: Fixture = {
    runner,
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

// Concurrent children publish separate records. A trailing tab means no heavy lane.
const STEP_FIELDS = 3;
const readRecordedSteps = async (marker: string): Promise<string[][]> => {
  const files = (await readdir(marker)).filter((name) =>
    name.startsWith("step-")
  );
  return await Promise.all(
    files.map(async (name): Promise<string[]> => {
      const fields = (await readFile(join(marker, name), "utf8")).split("\t");
      if (fields.length !== STEP_FIELDS) {
        throw new Error("Malformed check step");
      }
      return fields;
    })
  );
};

const runPortableCheck = async (
  f: Fixture,
  preload?: string
): Promise<{ code: number; stderr: string; stepLines: string[][] }> => {
  const args =
    preload === undefined
      ? [...f.runner, check]
      : [...f.runner, "--preload", preload, check];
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

export {
  check,
  type Fixture,
  fixtureEnv,
  hasPath,
  POLL_EVERY_MS,
  POLL_LIMIT_MS,
  runPortableCheck,
  SIGTERM_TIMEOUT_MS,
  setupFixture,
  TIMEOUT_MS,
  tree,
};
