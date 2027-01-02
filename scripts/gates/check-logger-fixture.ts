import { describe, expect, it } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exec } from "@life/server/src/core/proc";
import { z } from "zod";

const check = join(import.meta.dir, "check.ts");
const fakeBun = `#!/bin/sh
case "$MODE:$*" in
  fast-fail:scripts/gates/scrub-check.ts*) echo fixture-output >&2; exit 7 ;;
  preflight:run" "check:lint*) exit 5 ;;
  exit-code:run" "check:lint*) exit 143 ;;
  interrupted*:run" "check:lint*)
    echo '$ bun scripts/gates/ts-static.ts lint' >&2
    echo 'error: script "check:lint" was terminated by signal SIGTERM (Polite quit request)' >&2
    [ "$MODE" = interrupted-finding ] && echo "fixture finding"
    kill -TERM $$ ;;
  interrupted-mixed:check" "--no-script*) echo "type error"; exit 1 ;;
  multiword:test*what-leaves.test.ts*) exit 10 ;;
esac
`;

type Logger = "fixture" | "missing" | "broken";

interface Scenario {
  isPromotion?: boolean;
  /** Hosted groups the promoter verified, as it passes them. */
  promotedGroups?: string;
  logger?: Logger;
  mode: string;
  v2Logger?: Logger;
}

interface CheckResult {
  calls: string;
  exit: number;
  stderr: string;
  timings: string;
  v2Calls: string;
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
          multiword) printf '%s\\0' SECURITY.md ;;
          fast-fail|pass) printf '%s\\0' docs/fixture.md ;;
          *) printf '%s\\0' apps/server/src/fixture.ts ;;
        esac
        ;;
    esac
    ;;
esac
exit 0
`;

const initFixture = async (cwd: string): Promise<void> => {
  await Promise.all(
    [".claude/skills", "apps/server/src", "docs"].map(
      (dir): Promise<string | undefined> =>
        mkdir(join(cwd, dir), { recursive: true })
    )
  );
  await Promise.all([
    writeFile(join(cwd, ".env"), "PRIVATE_FIXTURE=dotenv-value\n"),
    writeFile(join(cwd, "apps/server/src/fixture.ts"), ""),
    writeFile(join(cwd, "docs/fixture.md"), ""),
  ]);
};

const setupOutbox = async (path: string, mode: Logger): Promise<void> => {
  if (mode === "fixture") {
    await mkdir(path, { mode: 0o700 });
  } else if (mode === "broken") {
    await writeFile(path, "unavailable");
  }
};

const installFixtureTools = async (
  root: string,
  logger: Logger,
  v2Logger: Logger = "missing"
): Promise<void> => {
  const bin = join(root, "bin");
  const telemetry = join(
    root,
    "home/.local/share/agent-config/tracking/outbox/life"
  );
  const telemetryV2 = join(
    root,
    "home/.local/share/agent-config/tracking/outbox-v2/life"
  );
  await Promise.all([
    mkdir(bin),
    ...[telemetry, telemetryV2].map((dir) =>
      mkdir(join(dir, ".."), { recursive: true })
    ),
  ]);
  await Promise.all([
    writeFile(join(bin, "bun"), fakeBun, { mode: 0o700 }),
    writeFile(
      join(bin, "python3"),
      '#!/bin/sh\ncase "$MODE" in interrupted*) kill -TERM $$ ;; esac\nexit 0\n',
      { mode: 0o700 }
    ),
    writeFile(join(bin, "git"), fakeGit, { mode: 0o700 }),
    // Confirming a flake normally comments on GitHub. This fixture stays offline.
    writeFile(join(bin, "gh"), "#!/bin/sh\nexit 0\n", { mode: 0o700 }),
  ]);
  await Promise.all([
    setupOutbox(telemetry, logger),
    setupOutbox(telemetryV2, v2Logger),
  ]);
};

const readOutbox = async (dir: string): Promise<string> => {
  const names = (await readdir(dir).catch((): string[] => []))
    .filter((name) => name.endsWith(".json"))
    .sort();
  return (
    await Promise.all(names.map((name) => readFile(join(dir, name), "utf8")))
  ).join("\n");
};

const calls = async (home: string): Promise<string> =>
  await readOutbox(
    join(home, ".local/share/agent-config/tracking/outbox/life")
  );

const v2Calls = async (home: string): Promise<string> =>
  await readOutbox(
    join(home, ".local/share/agent-config/tracking/outbox-v2/life")
  );

const runCheck = async (scenario: Scenario): Promise<CheckResult> => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "life-check-outcomes-"))
  );
  const cwd = join(root, "repo");
  const home = join(root, "home");
  try {
    await Promise.all([
      initFixture(cwd),
      installFixtureTools(
        root,
        scenario.logger ?? "fixture",
        scenario.v2Logger ?? "missing"
      ),
    ]);
    const program = process.execPath;
    const { code: exit, stderr } = await exec(
      [
        program,
        "--no-env-file",
        check,
        ...(scenario.isPromotion === true ? ["--promotion"] : []),
      ],
      {
        cwd,
        env: Object.fromEntries([
          ["HEAVY_HELD", "1"],
          ["HOME", home],
          ["LIFE_PROMOTION_GROUPS", scenario.promotedGroups],
          ["MODE", scenario.mode],
          ["PATH", `${root}/bin:/usr/bin:/bin`],
          ["PRIVATE_FIXTURE", "parent-value"],
          ["T3CODE_THREAD_ID", "fixture-thread-id"],
        ]),
        timeout: 10_000,
      }
    );
    return {
      calls: await calls(home),
      exit,
      stderr,
      timings: await readFile(join(cwd, "derived/check/timings.jsonl"), "utf8"),
      v2Calls: await v2Calls(home),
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
    name: "lint",
    stderr: "preflight lint failed",
  },
  {
    code: 10,
    gate: "what-leaves",
    mode: "multiword",
    name: "what leaves",
    stderr: "what leaves failed",
  },
];

export const testFailures = (
  selected: "fast-fail" | "preflight" | "multiword"
): void => {
  describe("gate failure events", (): void => {
    it.each(failures.filter(({ mode }): boolean => mode === selected))(
      "records only the decisive $mode failure",
      async (scenario): Promise<void> => {
        const { code, name, stderr } = scenario;
        const run = await runCheck(scenario);
        expect(run.exit).toBe(1);
        expect(run.stderr).toContain(stderr);
        const EventSchema = z.object({
          at: z.string(),
          code: z.number(),
          id: z.string(),
          phases: z.record(z.string(), z.number()),
          repo: z.string(),
          revision: z.string(),
          source: z.string(),
        });
        const events = run.calls
          .trimEnd()
          .split("\n")
          .map((line) => EventSchema.parse(JSON.parse(line)));
        const failedEvents = events.filter((event) => event.code !== 0);
        expect(failedEvents).toHaveLength(1);
        const [failed] = failedEvents;
        expect(failed).toMatchObject({
          code,
          repo: "eric-edouard/life",
          revision: selected === "fast-fail" ? "dirty" : tree,
          source: "gate",
        });
        expect(Object.keys(failed?.phases ?? {})).toStrictEqual([
          name.replaceAll(" ", "-"),
        ]);
        expect(run.calls).not.toContain("fixture-thread-id");
        expect(run.calls).not.toContain("parent-value");
        expect(run.calls).not.toContain("dotenv-value");
        const timingLines = run.timings
          .split("\n")
          .filter((line): boolean => line.includes(`"name":"${name}"`));
        expect(timingLines).toHaveLength(1);
        expect(timingLines[0]).toContain(`"code":${code},"name":"${name}"`);
      },
      TEST_TIMEOUT_MS
    );
  });
};
export { runCheck, TEST_TIMEOUT_MS };
