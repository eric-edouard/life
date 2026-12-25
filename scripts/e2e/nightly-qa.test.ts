import { describe, expect, test as it } from "bun:test";
import { writeFileSync } from "node:fs";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";
import type { NightlyRecord } from "./nightly-qa";
import {
  checkInteractiveBusy,
  flakeRateOf,
  hasNightlyFailedAt,
  lastPassedDemoSha,
  maybeYieldIfBusy,
  nightlyArgs,
  perfBudgetWarningsOf,
  RELEASE_CHECK_SUITE_TIMEOUT_MS,
  RELEASE_CHECK_TEST,
  RELEASE_CHECK_TIMEOUT_MS,
  readNightlyLog,
  releaseCheckArgs,
  runCmd,
  runReleaseChecks,
  runStepWithRetry,
  shouldRunDemo,
} from "./nightly-qa";

describe("nightly-qa 1", () => {
  it("e2e:demo runs on first nightly or when phone, agent service, or host code changed since last green demo", () => {
    expect(shouldRunDemo(null, [])).toBe(true);
    expect(
      shouldRunDemo("abc123", [
        "apps/server/src/memory/lookups/words.ts",
        "docs/operations.md",
      ])
    ).toBe(false);
    expect(shouldRunDemo("abc123", ["apps/ios/Life/App.swift"])).toBe(true);
    expect(
      shouldRunDemo("abc123", ["apps/server/src/agent-service/life-entry.ts"])
    ).toBe(true);
    expect(
      shouldRunDemo("abc123", ["apps/server/src/host/http/server.ts"])
    ).toBe(true);
  });
});

describe("nightly-qa 2", () => {
  it("readNightlyLog and lastPassedDemoSha ignore malformed lines and find latest demo SHA", () => {
    using ws = testWorkspace();
    const file = join(ws.path, "nightly.jsonl");
    writeFileSync(
      file,
      [
        JSON.stringify({
          at: "2026-12-08T03:30:00Z",
          demoSha: "aaa111",
          ok: true,
          sha: "aaa111",
          steps: {},
        }),
        "not-json",
        JSON.stringify({
          at: "2026-12-09T03:30:00Z",
          ok: true,
          sha: "bbb222",
          steps: {},
        }),
      ].join("\n")
    );
    const records = readNightlyLog(file);
    expect(records).toHaveLength(2);
    expect(lastPassedDemoSha(records)).toBe("aaa111");
  });
});

describe("nightly-qa 3", () => {
  it("release-exact-sha-e2e-required: only the latest same-SHA nightly failure vetoes release", () => {
    const record = (sha: string, isOk: boolean) => ({
      sha,
      ok: isOk,
      at: "2030-01-01",
      steps: {},
    });
    expect(hasNightlyFailedAt([], "a")).toBe(false);
    expect(hasNightlyFailedAt([record("b", false)], "a")).toBe(false);
    expect(
      hasNightlyFailedAt([record("a", true), record("a", false)], "a")
    ).toBe(true);
    expect(
      hasNightlyFailedAt([record("a", false), record("a", true)], "a")
    ).toBe(false);
  });
});

const BASE_CHECK_SEC = 180;
const BASE_SUM_SEC = 560;
const SAMPLE_STEP_SEC = 5;
const SAMPLE_COUNT = 4;
const STEADY_CHECK_SEC = 200;
const STEADY_SUM_SEC = 590;
const OVER_CEILING_CHECK_SEC = 500;
const OVER_CEILING_SUM_SEC = 800;
const JUMP_CHECK_SEC = 270;
const JUMP_SUM_SEC = 700;
const EXPECTED_PAIR = 2;

describe("nightly-qa speed budget", () => {
  const passRun = (
    checkFullSeconds: number,
    testSumSeconds: number
  ): NightlyRecord => ({
    at: "2030-01-01",
    ok: true,
    sha: "aaa",
    steps: { "check --full": { code: 0, seconds: checkFullSeconds } },
    testSumSeconds,
  });

  it("alerts on hard ceilings and rolling 7-run median jumps without false alarms on steady runs", () => {
    const steady = Array.from(
      { length: SAMPLE_COUNT },
      (_unused, index): NightlyRecord =>
        passRun(
          BASE_CHECK_SEC + index * SAMPLE_STEP_SEC,
          BASE_SUM_SEC + index * SAMPLE_STEP_SEC
        )
    );
    expect(
      perfBudgetWarningsOf(
        { checkFullSeconds: STEADY_CHECK_SEC, testSumSeconds: STEADY_SUM_SEC },
        steady
      )
    ).toStrictEqual([]);
    expect(
      perfBudgetWarningsOf(
        {
          checkFullSeconds: OVER_CEILING_CHECK_SEC,
          testSumSeconds: OVER_CEILING_SUM_SEC,
        },
        []
      )
    ).toHaveLength(EXPECTED_PAIR);
    const jumped = perfBudgetWarningsOf(
      { checkFullSeconds: JUMP_CHECK_SEC, testSumSeconds: JUMP_SUM_SEC },
      steady
    );
    expect(jumped).toHaveLength(EXPECTED_PAIR);
    expect(jumped[0]).toContain("7-run median");
    expect(jumped[1]).toContain("7-run median");
  });
});

describe("nightly-qa launch", () => {
  it("nightly-qa-no-shell-secrets: launch uses an explicit path and no shell initialization", () => {
    expect(nightlyArgs("/example/bin/bun")).toStrictEqual([
      "/usr/bin/env",
      "PATH=/example/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
      "/example/bin/bun",
      "scripts/e2e/nightly-qa.ts",
      "run",
    ]);
  });
  it("nightly-qa-no-child-secrets: the step subprocess does not inherit unrelated environment variables", async () => {
    using ws = testWorkspace();
    Bun.env.NIGHTLY_QA_FIXTURE = "synthetic";
    try {
      const result = await runCmd(
        [
          process.execPath,
          "-e",
          "console.log('NIGHTLY_QA_FIXTURE' in process.env)",
        ],
        ws.path
      );
      expect(result.code).toBe(0);
      expect(result.output.trim()).toBe("false");
    } finally {
      Reflect.deleteProperty(Bun.env, "NIGHTLY_QA_FIXTURE");
    }
  });
});

describe("nightly-qa release check", () => {
  it("release-check-runs-own-flows: runs only the checkout's own flows, never a linked checkout's copy", async () => {
    // regression case: release-check-runs-own-flows
    using ws = testWorkspace();
    const flows = (root: string, body: string): Promise<void> =>
      mkdir(join(ws.path, root, "scripts/e2e"), { recursive: true }).then(
        async (): Promise<void> => {
          await writeFile(
            join(ws.path, root, "scripts/e2e/e2e-key-flows.test.ts"),
            `import { test } from "bun:test"; test("flows", () => { ${body} });`
          );
        }
      );
    await flows(".", "");
    await flows("elsewhere", 'throw new Error("linked copy ran");');
    await symlink(join(ws.path, "elsewhere"), join(ws.path, "derived"));
    const run = async (path: string): Promise<number> =>
      await Bun.spawn([process.execPath, "test", path], {
        cwd: ws.path,
        stderr: "ignore",
        stdout: "ignore",
      }).exited;
    expect(await run(RELEASE_CHECK_TEST)).toBe(0);
    expect(await run(RELEASE_CHECK_TEST.slice(2))).not.toBe(0);
  });
  it("release-check-tolerates-load: the flows get far more than bun's 5 s default", () => {
    // regression case: release-check-tolerates-load (a healthy release failed at 5 s on a Mac at load 400+)
    const command = [
      "bun",
      "test",
      "--timeout",
      String(RELEASE_CHECK_TIMEOUT_MS),
    ];
    expect(releaseCheckArgs).toEqual([
      [...command, "./scripts/e2e/e2e-key-flows.test.ts"],
      [
        ...command,
        "./apps/server/src/agent-service/main-session/spoken-and-told-asks.test.ts",
      ],
      [...command, "./apps/server/src/host/watcher/watch.test.ts"],
    ]);
    expect(RELEASE_CHECK_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000);
  });
  it("release-check-suite-outlives-a-minute: a whole suite is never ended at exec's one-minute default", async () => {
    // regression case: release-check-suite-outlives-a-minute (a passing suite was killed partway at load 400+)
    const timeouts: (number | undefined)[] = [];
    await runReleaseChecks("/repo", (_cmd, o) => {
      timeouts.push(o?.timeout);
      return Promise.resolve("");
    });
    expect(timeouts).toEqual(
      releaseCheckArgs.map(() => RELEASE_CHECK_SUITE_TIMEOUT_MS)
    );
    expect(RELEASE_CHECK_SUITE_TIMEOUT_MS).toBeGreaterThanOrEqual(5 * 60_000);
  });
});

describe("nightly-qa retries, flake rate, and idle yield", () => {
  it("marks a step flaky only when it fails once and passes on retry", async () => {
    let calls = 0;
    const flakyRunner = () => {
      calls += 1;
      return Promise.resolve({
        code: calls === 1 ? 1 : 0,
        output: calls === 1 ? "transient" : "ok",
        seconds: 1.2,
      });
    };
    const flaky = await runStepWithRetry(["cmd"], "/repo", 1, flakyRunner);
    expect(flaky).toStrictEqual({
      code: 0,
      flaky: true,
      output: "ok",
      retries: 1,
      seconds: 2.4,
    });

    const hardFail = await runStepWithRetry(["cmd"], "/repo", 1, () =>
      Promise.resolve({ code: 1, output: "broken", seconds: 0.5 })
    );
    expect(hardFail).toStrictEqual({
      code: 1,
      flaky: false,
      output: "broken",
      retries: 1,
      seconds: 1,
    });

    const clean = await runStepWithRetry(["cmd"], "/repo", 1, () =>
      Promise.resolve({ code: 0, output: "ok", seconds: 0.5 })
    );
    expect(clean).toStrictEqual({
      code: 0,
      flaky: false,
      output: "ok",
      retries: 0,
      seconds: 0.5,
    });
  });

  it("computes flake rate over recent non-yielded runs", () => {
    const records: NightlyRecord[] = [
      { at: "2030-01-01", ok: true, sha: "a", steps: {} },
      {
        at: "2030-01-02",
        flaky: true,
        ok: true,
        sha: "b",
        steps: {
          "e2e:phone": { code: 0, flaky: true, retries: 1, seconds: 5 },
        },
      },
      {
        at: "2030-01-03",
        ok: true,
        sha: "yielded",
        steps: {},
        yielded: true,
        yieldReason: "active heavy lane: sim",
      },
      { at: "2030-01-04", ok: false, sha: "c", steps: {} },
    ];
    expect(flakeRateOf(records)).toStrictEqual({
      flakyRuns: 1,
      rate: 0.333,
      totalRuns: 3,
    });
    expect(flakeRateOf([])).toStrictEqual({
      flakyRuns: 0,
      rate: 0,
      totalRuns: 0,
    });
  });

  it("yields cleanly with a structured record when interactive work is active", async () => {
    using ws = testWorkspace();
    expect(await maybeYieldIfBusy(ws.path, () => Promise.resolve(null))).toBe(
      null
    );
    const yielded = await maybeYieldIfBusy(ws.path, () =>
      Promise.resolve("active heavy lane: sim")
    );
    expect(yielded?.ok).toBe(true);
    expect(yielded?.yielded).toBe(true);
    expect(yielded?.yieldReason).toBe("active heavy lane: sim");
    const logged = readNightlyLog(
      join(ws.path, "derived/check/nightly-qa.jsonl")
    );
    expect(logged).toHaveLength(1);
    expect(logged[0]?.yielded).toBe(true);
  });

  it("detects live heavy-lane lock PIDs and ignores dead ones", async () => {
    using ws = testWorkspace();
    const stateDir = join(ws.path, "tools-state");
    await mkdir(join(stateDir, "sim"), { recursive: true });
    await writeFile(join(stateDir, "sim/pid"), String(process.pid));
    expect(await checkInteractiveBusy(stateDir, "")).toBe(
      "active heavy lane: sim"
    );

    await writeFile(join(stateDir, "sim/pid"), "99999999");
    expect(await checkInteractiveBusy(stateDir, "")).toBe(null);
  });
});
