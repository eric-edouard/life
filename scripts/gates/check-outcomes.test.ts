import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const check = join(import.meta.dir, "check.ts");
const fakeBun = `#!/bin/sh
case "$MODE:$*" in
  fast-fail:scripts/gates/scrub-check.ts*) echo fixture-output >&2; exit 7 ;;
  preflight:run" "check:biome*) exit 5 ;;
  cancel:scripts/gates/baselines.ts) exit 6 ;;
  cancel:run" "check:fallow) exec sleep 30 ;;
  slow:scripts/gates/slow-tests.ts*) exit 8 ;;
  multiword:test*what-leaves.test.ts*) exit 10 ;;
esac
case "$MODE:$*" in
  slow:test*--reporter-outfile=*/test-*.xml*|flake:test*--reporter-outfile=*/test-*.xml*)
    for arg do
      case "$arg" in
        --reporter-outfile=*)
          printf '%s\\n' '<testsuites><testcase file="apps/server/src/fixture.test.ts" name="fixture"><failure message="fixture-output"/></testcase></testsuites>' > "\${arg#*=}"
          ;;
      esac
    done
    if [ "$MODE" = flake ]; then
      echo ' 1 fail'
      exit 9
    fi
    ;;
esac
`;

type Logger = "fixture" | "missing" | "broken";

interface Scenario {
  logger?: Logger;
  mode: string;
}

interface CheckResult {
  calls: string;
  exit: number;
  stderr: string;
  timings: string;
}

const SHA1_LENGTH = 40;
const tree = "c".repeat(SHA1_LENGTH);
const fakeGit = `#!/bin/sh
case "$3" in
  merge-base|rev-parse) echo '${tree}' ;;
  status) [ "$MODE" = fast-fail ] && echo ' M docs/fixture.md' ;;
  diff)
    case "$*" in
      *--diff-filter=*) ;;
      *)
        case "$MODE" in
          fast-fail|multiword|pass) echo docs/fixture.md ;;
          *) echo apps/server/src/fixture.ts ;;
        esac
        ;;
    esac
    ;;
esac
exit 0
`;

const initFixture = async (cwd: string): Promise<void> => {
  await Promise.all([
    mkdir(join(cwd, ".claude/skills"), { recursive: true }),
    mkdir(join(cwd, "apps/server/src"), { recursive: true }),
    mkdir(join(cwd, "docs"), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(join(cwd, ".env"), "PRIVATE_FIXTURE=dotenv-value\n"),
    writeFile(join(cwd, "apps/server/src/fixture.ts"), ""),
    writeFile(join(cwd, "docs/fixture.md"), ""),
  ]);
};

const installFixtureTools = async (
  root: string,
  logger: Logger
): Promise<void> => {
  const bin = join(root, "bin");
  const skill = join(root, "home/.agents/skills/negative-technical-debt");
  await Promise.all([mkdir(bin), mkdir(skill, { recursive: true })]);
  await Promise.all([
    writeFile(join(bin, "bun"), fakeBun, { mode: 0o700 }),
    writeFile(join(bin, "git"), fakeGit, { mode: 0o700 }),
    // Confirming a flake normally comments on GitHub. This fixture stays offline.
    writeFile(join(bin, "gh"), "#!/bin/sh\nexit 0\n", { mode: 0o700 }),
  ]);
  if (logger === "missing") {
    return;
  }
  await writeFile(
    join(skill, "log.ts"),
    logger === "broken"
      ? 'console.error("logger-output"); process.exit(11);'
      : `import { appendFileSync } from "node:fs";
         const { HOME, PRIVATE_FIXTURE, T3CODE_THREAD_ID } = process.env;
         const args = process.argv.slice(2);
         appendFileSync(HOME + "/calls.jsonl", JSON.stringify({
           args, privateFixture: PRIVATE_FIXTURE, appMarker: T3CODE_THREAD_ID
         }) + "\\n");`
  );
};

const readOptional = async (path: string): Promise<string> =>
  readFile(path, "utf8").catch((): string => "");

const runCheck = async (scenario: Scenario): Promise<CheckResult> => {
  const root = await mkdtemp(join(tmpdir(), "life-check-outcomes-"));
  const cwd = join(root, "repo");
  const home = join(root, "home");
  try {
    await Promise.all([
      initFixture(cwd),
      installFixtureTools(root, scenario.logger ?? "fixture"),
    ]);
    const proc = Bun.spawn([process.execPath, "--no-env-file", check], {
      cwd,
      env: Object.fromEntries([
        ["HEAVY_HELD", "1"],
        ["HOME", home],
        ["MODE", scenario.mode],
        ["PATH", `${root}/bin:/usr/bin:/bin`],
        ["PRIVATE_FIXTURE", "parent-value"],
        ["T3CODE_THREAD_ID", "fixture-thread-id"],
      ]),
      stderr: "pipe",
      stdout: "ignore",
      timeout: 10_000,
    });
    const [exit, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stderr).text(),
    ]);
    return {
      calls: await readOptional(join(home, "calls.jsonl")),
      exit,
      stderr,
      timings: await readFile(join(cwd, "derived/check/timings.jsonl"), "utf8"),
    };
  } finally {
    await rm(root, { force: true, recursive: true });
  }
};

const TEST_TIMEOUT_MS = 15_000;
const failures = [
  {
    code: 7,
    mode: "fast-fail",
    name: "scrub",
    stderr: "fixture-output",
  },
  {
    code: 5,
    mode: "preflight",
    name: "biome",
    stderr: "preflight biome failed",
  },
  { code: 8, mode: "slow", name: "test", stderr: "slow test files" },
  { code: 9, mode: "flake", name: "test", stderr: "its failures are flaky" },
  {
    code: 6,
    mode: "cancel",
    name: "baselines",
    stderr: "baselines (full log",
  },
  {
    code: 10,
    gate: "what-leaves",
    mode: "multiword",
    name: "what leaves",
    stderr: "what leaves failed",
  },
];

const expectedCall = ({
  code,
  gate,
  name,
  mode,
}: (typeof failures)[number]): string =>
  JSON.stringify({
    args: [
      "--event",
      "gate",
      "--repo",
      "eric-edouard/life",
      "--gate",
      gate ?? name,
      "--code",
      String(code),
      "--tree",
      mode === "fast-fail" ? "dirty" : tree,
    ],
    appMarker: "1",
  });

describe("gate failure events", () => {
  it.concurrent.each(failures)(
    "records only the decisive $mode failure",
    async (scenario): Promise<void> => {
      const { code, mode, name, stderr } = scenario;
      const run = await runCheck(scenario);
      expect(run.exit).toBe(1);
      expect(run.stderr).toContain(stderr);
      expect(run.calls.trimEnd()).toBe(expectedCall(scenario));
      expect(
        run.timings
          .split("\n")
          .filter((line): boolean => line.includes(`"name":"${name}"`))
      ).toStrictEqual([
        expect.stringContaining(`"code":${code},"name":"${name}"`),
      ]);
      const hasInterruptedSiblingTiming =
        mode === "cancel" && run.timings.includes('"name":"fallow"');
      expect(hasInterruptedSiblingTiming).toBe(false);
    },
    TEST_TIMEOUT_MS
  );
});

describe("gate logger availability", () => {
  it.concurrent.each(["missing", "broken"] as const)(
    "keeps exit 1 with a %s logger",
    async (logger): Promise<void> => {
      const run = await runCheck({ mode: "fast-fail", logger });
      expect(run.exit).toBe(1);
      expect(run.stderr).not.toContain("logger-output");
      expect(run.calls).toBe("");
      expect(run.timings).toContain('"code":7,"name":"scrub"');
    },
    TEST_TIMEOUT_MS
  );

  it.concurrent(
    "a successful non-production check keeps exit 0 and sends no event",
    async (): Promise<void> => {
      const run = await runCheck({ mode: "pass" });
      expect(run.exit).toBe(0);
      expect(run.calls).toBe("");
      expect(run.timings).toContain('"code":0,"name":"scrub"');
    },
    TEST_TIMEOUT_MS
  );
});
