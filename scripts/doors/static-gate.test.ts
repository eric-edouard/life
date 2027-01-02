import { describe, expect, test } from "bun:test";

import type {
  EnsureStaticCheckInput,
  StaticGateJob,
  StaticGateRun,
} from "./static-gate";
import {
  checkStaticCheckForMerge,
  classifyStaticRun,
  ensureStaticCheckForMerge,
  isShaStaticRedOf,
  needsStaticGate,
  staticRunVerdictOf,
} from "./static-gate";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const OLD_BASE = "c".repeat(40);

const run = (overrides: Partial<StaticGateRun> = {}): StaticGateRun => ({
  display_title: "Life CI [scoped-branch]",
  event: "workflow_dispatch",
  head_sha: HEAD,
  id: 101,
  path: ".github/workflows/portable.yml",
  status: "completed",
  ...overrides,
});

const job = (
  name: string,
  conclusion: string | null = "success",
  steps?: StaticGateJob["steps"]
): StaticGateJob => ({
  conclusion,
  name,
  status: "completed",
  steps,
});

describe("needsStaticGate", () => {
  test("exempts direct-only docs/markdown while gating strict/release/code and empty file lists", () => {
    expect(needsStaticGate(["docs/workflow.md", "README.md"])).toBe(false);
    expect(needsStaticGate([])).toBe(true);
    expect(needsStaticGate(["prompts/main-session.md"])).toBe(true);
    expect(needsStaticGate(["scripts/doors/static-gate.ts"])).toBe(true);
    expect(needsStaticGate(["docs/workflow.md", "apps/server/src/x.ts"])).toBe(
      true
    );
  });
});

describe("staticRunVerdictOf", () => {
  test("accepts green Static checks (Linux) on Life CI [scoped-branch] and rejects filtered runs", () => {
    expect(
      staticRunVerdictOf(
        [run()],
        () => [job("Static checks (Linux)", "success")],
        HEAD
      )
    ).toEqual({ isBaseRed: false, isGreen: true });

    expect(
      staticRunVerdictOf(
        [run({ display_title: "Life CI [filtered: foo.test.ts]" })],
        () => [job("Static checks (Linux)", "success")],
        HEAD
      )
    ).toEqual({ isBaseRed: false, isGreen: false });
  });

  test("detects Base / Static checks (Linux) failure via job conclusion or continue-on-error step failure", () => {
    expect(
      staticRunVerdictOf(
        [run()],
        () => [
          job("Static checks (Linux)", "failure"),
          job("Base / Static checks (Linux)", "failure"),
        ],
        HEAD
      )
    ).toEqual({ isBaseRed: true, isGreen: false });

    expect(
      staticRunVerdictOf(
        [run()],
        () => [
          job("Static checks (Linux)", "failure"),
          job("Base / Static checks (Linux)", "success", [
            { conclusion: "failure", name: "Run synthetic checks" },
          ]),
        ],
        HEAD
      )
    ).toEqual({ isBaseRed: true, isGreen: false });
  });
});

describe("isShaStaticRedOf", () => {
  test("detects failed Static checks (Linux) on baseOid", () => {
    expect(
      isShaStaticRedOf(
        [
          run({
            display_title: "Promote v0.21.4 · 12 changes",
            head_sha: BASE,
          }),
        ],
        () => [job("Static checks (Linux)", "failure")],
        BASE
      )
    ).toBe(true);
    expect(
      isShaStaticRedOf(
        [run({ head_sha: BASE })],
        () => [job("Static checks (Linux)", "success")],
        BASE
      )
    ).toBe(false);
    // A later green run on the same baseOid clears an earlier transient failure.
    expect(
      isShaStaticRedOf(
        [run({ head_sha: BASE, id: 101 }), run({ head_sha: BASE, id: 102 })],
        (id) => [
          job("Static checks (Linux)", id === 101 ? "failure" : "success"),
        ],
        BASE
      )
    ).toBe(false);
    // Partial API failure alongside a failed run returns undefined (unreadable run could be green).
    expect(
      isShaStaticRedOf(
        [run({ head_sha: BASE, id: 201 }), run({ head_sha: BASE, id: 202 })],
        (id) =>
          id === 201 ? undefined : [job("Static checks (Linux)", "failure")],
        BASE
      )
    ).toBeUndefined();
    // If an earlier or later run proved green, an unreadable sibling does not make it unknown.
    expect(
      isShaStaticRedOf(
        [run({ head_sha: BASE, id: 203 }), run({ head_sha: BASE, id: 204 })],
        (id) =>
          id === 203 ? undefined : [job("Static checks (Linux)", "success")],
        BASE
      )
    ).toBe(false);
  });
});

describe("checkStaticCheckForMerge", () => {
  test("passes direct-only PRs without querying GitHub", () => {
    let called = false;
    expect(
      checkStaticCheckForMerge({
        baseOid: BASE,
        body: "",
        files: ["docs/workflow.md"],
        headRefOid: HEAD,
        isBaseShaStaticRed: () => {
          called = true;
          return false;
        },
        mergeBaseOid: BASE,
        readVerdictForHead: () => {
          called = true;
          return undefined;
        },
      })
    ).toEqual([]);
    expect(called).toBe(false);
  });

  test("blocks missing/failing static checks and fail-closes when GitHub is unreadable", () => {
    expect(
      checkStaticCheckForMerge({
        baseOid: BASE,
        body: "",
        files: ["apps/server/src/x.ts"],
        headRefOid: HEAD,
        isBaseShaStaticRed: () => false,
        mergeBaseOid: BASE,
        readVerdictForHead: () => ({ isBaseRed: false, isGreen: false }),
      })[0]
    ).toContain('Main requires passing "Static checks (Linux)"');

    expect(
      checkStaticCheckForMerge({
        baseOid: BASE,
        body: "",
        files: ["apps/server/src/x.ts"],
        headRefOid: HEAD,
        isBaseShaStaticRed: () => false,
        mergeBaseOid: BASE,
        readVerdictForHead: () => undefined,
      })[0]
    ).toContain("Could not verify");
  });

  test("allows Static-check-inherited only when current baseOid is proven red and ignores stale or fenced bypasses", () => {
    expect(
      checkStaticCheckForMerge({
        baseOid: BASE,
        body: "Static-check-inherited: fixing 1 of 2 inherited main lint errors",
        files: ["apps/server/src/x.ts"],
        headRefOid: HEAD,
        isBaseShaStaticRed: () => false,
        mergeBaseOid: BASE,
        readVerdictForHead: () => ({ isBaseRed: true, isGreen: false }),
      })
    ).toEqual([]);

    // Stale Base / Static checks failure from OLD_BASE must NOT bypass a green current BASE.
    expect(
      checkStaticCheckForMerge({
        baseOid: BASE,
        body: "Static-check-inherited: main was red when I branched",
        files: ["apps/server/src/x.ts"],
        headRefOid: HEAD,
        isBaseShaStaticRed: () => false,
        mergeBaseOid: OLD_BASE,
        readVerdictForHead: () => ({ isBaseRed: true, isGreen: false }),
      })[0]
    ).toContain("Static-check-inherited refused");

    expect(
      checkStaticCheckForMerge({
        baseOid: BASE,
        body: "Static-check-inherited: fixing inherited main error",
        files: ["apps/server/src/x.ts"],
        headRefOid: HEAD,
        isBaseShaStaticRed: () => true,
        mergeBaseOid: OLD_BASE,
        readVerdictForHead: () => ({ isBaseRed: false, isGreen: false }),
      })
    ).toEqual([]);

    expect(
      checkStaticCheckForMerge({
        baseOid: BASE,
        body: "Static-check-inherited: trying to bypass green main",
        files: ["apps/server/src/x.ts"],
        headRefOid: HEAD,
        isBaseShaStaticRed: () => false,
        mergeBaseOid: BASE,
        readVerdictForHead: () => ({ isBaseRed: false, isGreen: false }),
      })[0]
    ).toContain("Static-check-inherited refused");

    expect(
      checkStaticCheckForMerge({
        baseOid: BASE,
        body: "Static-check-inherited: partial API outage on base",
        files: ["apps/server/src/x.ts"],
        headRefOid: HEAD,
        isBaseShaStaticRed: () => undefined,
        mergeBaseOid: OLD_BASE,
        readVerdictForHead: () => ({ isBaseRed: false, isGreen: false }),
      })[0]
    ).toContain("Static-check-inherited refused: could not verify");

    expect(
      checkStaticCheckForMerge({
        baseOid: BASE,
        body: "```\nStatic-check-inherited: fenced example\n```",
        files: ["apps/server/src/x.ts"],
        headRefOid: HEAD,
        isBaseShaStaticRed: () => true,
        mergeBaseOid: BASE,
        readVerdictForHead: () => ({ isBaseRed: true, isGreen: false }),
      })[0]
    ).toContain('Main requires passing "Static checks (Linux)"');
  });
});

const makeClock = () => {
  let time = 0;
  const sleeps: number[] = [];
  return {
    now: () => time,
    sleep: (ms: number) => {
      sleeps.push(ms);
      time += ms;
    },
    sleeps,
  };
};

const baseEnsure = (
  overrides: Partial<EnsureStaticCheckInput> = {}
): EnsureStaticCheckInput => ({
  baseOid: BASE,
  body: "",
  dispatchStaticWorkflow: () => ({ ok: true }),
  files: ["apps/server/src/x.ts"],
  headRefName: "feat/test",
  headRefOid: HEAD,
  headRepositoryNameWithOwner: "owner/life",
  isBaseShaStaticRed: () => false,
  isCrossRepository: false,
  isReadOnly: false,
  jobsAppearTimeoutMs: 20,
  log: () => undefined,
  mergeBaseOid: BASE,
  pollIntervalMs: 10,
  readJobs: () => [],
  readRuns: () => [],
  repository: "owner/life",
  waitTimeoutMs: 100,
  ...overrides,
});

describe("classifyStaticRun", () => {
  test("distinguishes green, active, retryable infra/cancel, real check failure, and non-static runs", () => {
    expect(
      classifyStaticRun(run(), [job("Static checks (Linux)", "success")])
    ).toBe("green");
    expect(
      classifyStaticRun(run({ status: "in_progress" }), [
        { conclusion: null, name: "Static checks (Linux)", status: "queued" },
      ])
    ).toBe("active");
    expect(
      classifyStaticRun(run(), [job("Static checks (Linux)", "cancelled")])
    ).toBe("retryable");
    // Hung actions/checkout timeout before any later workflow step (teardown Complete job allowed) -> retryable.
    expect(
      classifyStaticRun(run(), [
        job("Static checks (Linux)", "failure", [
          { conclusion: "success", name: "Set up job" },
          { conclusion: "failure", name: "Run actions/checkout@v7" },
          { conclusion: "skipped", name: "Run synthetic checks" },
          { conclusion: "success", name: "Complete job" },
        ]),
      ])
    ).toBe("retryable");
    // Failed bun install --frozen-lockfile is NOT retryable infra.
    expect(
      classifyStaticRun(run(), [
        job("Static checks (Linux)", "failure", [
          { conclusion: "success", name: "Set up job" },
          {
            conclusion: "success",
            name: "Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
          },
          {
            conclusion: "failure",
            name: "Run bun install --frozen-lockfile --ignore-scripts",
          },
          { conclusion: "skipped", name: "Run synthetic checks" },
        ]),
      ])
    ).toBe("failed");
    // Checkout failure followed by a later workflow step that actually ran -> failed (never retried).
    expect(
      classifyStaticRun(run(), [
        job("Static checks (Linux)", "failure", [
          { conclusion: "failure", name: "Run actions/checkout@v7" },
          { conclusion: "failure", name: "Run synthetic checks" },
        ]),
      ])
    ).toBe("failed");
    // Post checkout failure after real steps -> failed.
    expect(
      classifyStaticRun(run(), [
        job("Static checks (Linux)", "failure", [
          { conclusion: "success", name: "Run actions/checkout@v7" },
          { conclusion: "success", name: "Run synthetic checks" },
          { conclusion: "failure", name: "Post Run actions/checkout@v7" },
        ]),
      ])
    ).toBe("failed");
    // Actual synthetic check failure -> failed (never retried).
    expect(
      classifyStaticRun(run(), [
        job("Static checks (Linux)", "failure", [
          { conclusion: "success", name: "Run actions/checkout@v7" },
          { conclusion: "failure", name: "Run synthetic checks" },
        ]),
      ])
    ).toBe("failed");
    // Missing steps on failure -> fail closed.
    expect(
      classifyStaticRun(run(), [job("Static checks (Linux)", "failure")])
    ).toBe("failed");
    // Apple-only or Voice-only runs -> not-static.
    expect(
      classifyStaticRun(run({ status: "in_progress" }), [
        job("Plan checks", "success"),
        {
          conclusion: null,
          name: "Apple checks (macOS)",
          status: "in_progress",
        },
      ])
    ).toBe("not-static");
    expect(
      classifyStaticRun(run({ status: "in_progress" }), [
        job("Static checks (Linux)", "skipped"),
        {
          conclusion: null,
          name: "Voice checks (Linux)",
          status: "in_progress",
        },
      ])
    ).toBe("not-static");
  });
});

describe("ensureStaticCheckForMerge", () => {
  test("--check-only (isReadOnly) never dispatches or sleeps", () => {
    const clock = makeClock();
    let dispatched = 0;
    const outcome = ensureStaticCheckForMerge(
      baseEnsure({
        dispatchStaticWorkflow: () => {
          dispatched += 1;
          return { ok: true };
        },
        isReadOnly: true,
        now: clock.now,
        sleep: clock.sleep,
      })
    );
    expect(outcome.waited).toBe(false);
    expect(outcome.errors[0]).toContain(
      'Main requires passing "Static checks (Linux)"'
    );
    expect(dispatched).toBe(0);
    expect(clock.sleeps).toEqual([]);
  });

  test("refuses auto-dispatch for cross-repo/fork PRs but admits already-green fork PRs", () => {
    let dispatched = 0;
    const refused = ensureStaticCheckForMerge(
      baseEnsure({
        dispatchStaticWorkflow: () => {
          dispatched += 1;
          return { ok: true };
        },
        headRepositoryNameWithOwner: "contributor/life",
        isCrossRepository: true,
      })
    );
    expect(dispatched).toBe(0);
    expect(refused.waited).toBe(false);
    expect(refused.errors[0]).toContain("cross-repo/fork PR");

    const alreadyGreen = ensureStaticCheckForMerge(
      baseEnsure({
        headRepositoryNameWithOwner: "contributor/life",
        isCrossRepository: true,
        readJobs: () => [job("Static checks (Linux)", "success")],
        readRuns: () => [run()],
      })
    );
    expect(alreadyGreen).toEqual({ errors: [], waited: false });
  });

  test("ignores active Apple-only/Voice-only runs and dispatches group=static", () => {
    const clock = makeClock();
    const dispatches: string[] = [];
    let poll = 0;
    const outcome = ensureStaticCheckForMerge(
      baseEnsure({
        dispatchStaticWorkflow: (ref) => {
          dispatches.push(ref);
          return { ok: true };
        },
        now: clock.now,
        readJobs: (runId) => {
          if (runId === 101) {
            return [
              job("Plan checks", "success"),
              {
                conclusion: null,
                name: "Apple checks (macOS)",
                status: "in_progress",
              },
            ];
          }
          return poll < 2
            ? [
                {
                  conclusion: null,
                  name: "Static checks (Linux)",
                  status: "in_progress",
                },
              ]
            : [job("Static checks (Linux)", "success")];
        },
        readRuns: () => {
          poll += 1;
          return dispatches.length === 0
            ? [run({ id: 101, status: "in_progress" })]
            : [
                run({ id: 101, status: "in_progress" }),
                run({
                  id: 202,
                  status: poll < 2 ? "in_progress" : "completed",
                }),
              ];
        },
        sleep: clock.sleep,
      })
    );
    expect(outcome).toEqual({ errors: [], waited: true });
    expect(dispatches).toEqual(["feat/test"]);
  });

  test("waits briefly for a freshly active run's jobs and adopts it once Static checks (Linux) appears", () => {
    const clock = makeClock();
    let dispatched = 0;
    let poll = 0;
    const outcome = ensureStaticCheckForMerge(
      baseEnsure({
        dispatchStaticWorkflow: () => {
          dispatched += 1;
          return { ok: true };
        },
        now: clock.now,
        readJobs: () => {
          if (poll === 1) {
            return [
              { conclusion: null, name: "Plan checks", status: "in_progress" },
            ];
          }
          if (poll === 2) {
            return [
              job("Plan checks", "success"),
              {
                conclusion: null,
                name: "Static checks (Linux)",
                status: "queued",
              },
            ];
          }
          return [
            job("Plan checks", "success"),
            job("Static checks (Linux)", "success"),
          ];
        },
        readRuns: () => {
          poll += 1;
          return [
            run({ id: 301, status: poll < 3 ? "in_progress" : "completed" }),
          ];
        },
        sleep: clock.sleep,
      })
    );
    expect(outcome).toEqual({ errors: [], waited: true });
    expect(dispatched).toBe(0);
  });

  test("auto-retries dispatch ONCE on cancelled or pre-check checkout timeout, and refuses after 2nd failure with run URL", () => {
    const clock = makeClock();
    const dispatches: string[] = [];
    const okAfterRetry = ensureStaticCheckForMerge(
      baseEnsure({
        dispatchStaticWorkflow: (ref) => {
          dispatches.push(ref);
          return { ok: true };
        },
        now: clock.now,
        readJobs: (runId) =>
          runId === 401
            ? [
                job("Static checks (Linux)", "failure", [
                  { conclusion: "failure", name: "Run actions/checkout@v7" },
                  { conclusion: "skipped", name: "Run synthetic checks" },
                ]),
              ]
            : [job("Static checks (Linux)", "success")],
        readRuns: () => {
          if (dispatches.length === 0) {
            return [];
          }
          if (dispatches.length === 1) {
            return [
              run({
                html_url: "https://github.com/owner/life/actions/runs/401",
                id: 401,
                status: "completed",
              }),
            ];
          }
          return [
            run({
              html_url: "https://github.com/owner/life/actions/runs/401",
              id: 401,
              status: "completed",
            }),
            run({
              html_url: "https://github.com/owner/life/actions/runs/402",
              id: 402,
              status: "completed",
            }),
          ];
        },
        sleep: clock.sleep,
      })
    );
    expect(okAfterRetry).toEqual({ errors: [], waited: true });
    expect(dispatches).toEqual(["feat/test", "feat/test"]);

    // Second cancelled run must NOT trigger a 2nd retry; refuses with run URL.
    const clock2 = makeClock();
    const dispatches2: string[] = [];
    const refusedAfterSecond = ensureStaticCheckForMerge(
      baseEnsure({
        dispatchStaticWorkflow: (ref) => {
          dispatches2.push(ref);
          return { ok: true };
        },
        now: clock2.now,
        readJobs: () => [job("Static checks (Linux)", "cancelled")],
        readRuns: () => {
          if (dispatches2.length === 0) {
            return [];
          }
          const runs = [
            run({
              html_url: "https://github.com/owner/life/actions/runs/501",
              id: 501,
              status: "completed",
            }),
          ];
          if (dispatches2.length >= 2) {
            runs.push(
              run({
                html_url: "https://github.com/owner/life/actions/runs/502",
                id: 502,
                status: "completed",
              })
            );
          }
          return runs;
        },
        sleep: clock2.sleep,
      })
    );
    expect(dispatches2).toEqual(["feat/test", "feat/test"]);
    expect(refusedAfterSecond.errors[0]).toContain(
      "https://github.com/owner/life/actions/runs/502"
    );
  });

  test("fail-closes without retry on real check failure or unreadable GitHub API, and bounds wait timeout", () => {
    const clock = makeClock();
    const dispatches: string[] = [];
    const realFail = ensureStaticCheckForMerge(
      baseEnsure({
        dispatchStaticWorkflow: (ref) => {
          dispatches.push(ref);
          return { ok: true };
        },
        now: clock.now,
        readJobs: () => [
          job("Static checks (Linux)", "failure", [
            { conclusion: "success", name: "Run actions/checkout@v7" },
            { conclusion: "failure", name: "Run synthetic checks" },
          ]),
        ],
        readRuns: () =>
          dispatches.length === 0
            ? []
            : [
                run({
                  html_url: "https://github.com/owner/life/actions/runs/601",
                  id: 601,
                  status: "completed",
                }),
              ],
        sleep: clock.sleep,
      })
    );
    expect(dispatches).toEqual(["feat/test"]);
    expect(realFail.errors[0]).toContain(
      "https://github.com/owner/life/actions/runs/601"
    );

    // Unreadable GitHub API during polling fails closed immediately.
    const clockApi = makeClock();
    let calls = 0;
    const unreadable = ensureStaticCheckForMerge(
      baseEnsure({
        now: clockApi.now,
        readRuns: () => {
          calls += 1;
          return calls === 1 ? [] : undefined;
        },
        sleep: clockApi.sleep,
      })
    );
    expect(unreadable.errors[0]).toContain("Could not verify");

    // Bounded wait timeout refuses cleanly and does not start API calls at or past the deadline.
    const clockTimeout = makeClock();
    let timeoutReadRunsCalls = 0;
    const timedOut = ensureStaticCheckForMerge(
      baseEnsure({
        now: clockTimeout.now,
        pollIntervalMs: 30,
        readRuns: () => {
          timeoutReadRunsCalls += 1;
          return [];
        },
        sleep: clockTimeout.sleep,
        waitTimeoutMs: 60,
      })
    );
    expect(timedOut.errors[0]).toContain("Timed out");
    expect(clockTimeout.now()).toBe(60);
    // 1 initial read at t=0, 1 poll read at t=30; NO poll read at t=60 (deadline reached).
    expect(timeoutReadRunsCalls).toBe(2);
  });

  test("refuses Static-check-inherited fail-closed when base SHA verification is partial/unreadable", () => {
    const outcome = ensureStaticCheckForMerge(
      baseEnsure({
        body: "Static-check-inherited: partial base outage",
        isBaseShaStaticRed: () =>
          isShaStaticRedOf(
            [
              run({ head_sha: BASE, id: 701 }),
              run({ head_sha: BASE, id: 702 }),
            ],
            (id) =>
              id === 701
                ? undefined
                : [job("Static checks (Linux)", "failure")],
            BASE
          ),
        mergeBaseOid: OLD_BASE,
        readJobs: () => [],
        readRuns: () => [],
      })
    );
    expect(outcome.waited).toBe(false);
    expect(outcome.errors[0]).toContain(
      "Static-check-inherited refused: could not verify"
    );
  });

  test("does not redispatch when a pending-jobs run finishes with a genuine failure before the next poll", () => {
    const clock = makeClock();
    const dispatches: string[] = [];
    let poll = 0;
    const outcome = ensureStaticCheckForMerge(
      baseEnsure({
        dispatchStaticWorkflow: (ref) => {
          dispatches.push(ref);
          return { ok: true };
        },
        now: clock.now,
        readJobs: () =>
          poll === 1
            ? [{ conclusion: null, name: "Plan checks", status: "in_progress" }]
            : [
                job("Plan checks", "success"),
                job("Static checks (Linux)", "failure", [
                  { conclusion: "success", name: "Run actions/checkout@v7" },
                  { conclusion: "failure", name: "Run synthetic checks" },
                ]),
              ],
        readRuns: () => {
          poll += 1;
          return [
            run({
              html_url: "https://github.com/owner/life/actions/runs/801",
              id: 801,
              status: poll === 1 ? "in_progress" : "completed",
            }),
          ];
        },
        sleep: clock.sleep,
      })
    );
    expect(dispatches).toEqual([]);
    expect(outcome.waited).toBe(true);
    expect(outcome.errors[0]).toContain(
      "https://github.com/owner/life/actions/runs/801"
    );
  });

  test("does not redispatch on bun install failure", () => {
    const clock = makeClock();
    const dispatches: string[] = [];
    const outcome = ensureStaticCheckForMerge(
      baseEnsure({
        dispatchStaticWorkflow: (ref) => {
          dispatches.push(ref);
          return { ok: true };
        },
        now: clock.now,
        readJobs: () => [
          job("Static checks (Linux)", "failure", [
            { conclusion: "success", name: "Run actions/checkout@v7" },
            {
              conclusion: "failure",
              name: "Run bun install --frozen-lockfile --ignore-scripts",
            },
            { conclusion: "skipped", name: "Run synthetic checks" },
          ]),
        ],
        readRuns: () =>
          dispatches.length === 0
            ? []
            : [
                run({
                  html_url: "https://github.com/owner/life/actions/runs/802",
                  id: 802,
                  status: "completed",
                }),
              ],
        sleep: clock.sleep,
      })
    );
    expect(dispatches).toEqual(["feat/test"]);
    expect(outcome.errors[0]).toContain(
      "https://github.com/owner/life/actions/runs/802"
    );
  });

  test("enforces one shared deadline across dispatch, sleep, and slow API reads without accepting late green evidence", () => {
    let time = 0;
    const observedTimeouts: number[] = [];
    let readJobsCalls = 0;
    const outcome = ensureStaticCheckForMerge(
      baseEnsure({
        dispatchStaticWorkflow: (_ref, timeoutMs) => {
          if (timeoutMs !== undefined) {
            observedTimeouts.push(timeoutMs);
          }
          time += 20;
          return { ok: true };
        },
        now: () => time,
        pollIntervalMs: 30,
        readJobs: (_runId, timeoutMs) => {
          readJobsCalls += 1;
          if (timeoutMs !== undefined) {
            observedTimeouts.push(timeoutMs);
          }
          // Slow API call pushes clock past the 60ms deadline even though it returns green.
          time += 15;
          return [job("Static checks (Linux)", "success")];
        },
        readRuns: (_sha, timeoutMs) => {
          if (timeoutMs !== undefined) {
            observedTimeouts.push(timeoutMs);
          }
          return time === 0 ? [] : [run({ id: 901, status: "completed" })];
        },
        sleep: (ms) => {
          time += ms;
        },
        waitTimeoutMs: 60,
      })
    );
    // Initial readRuns at t=0 got remaining=60; dispatch at t=0 got remaining=60 -> t=20; sleep(30) -> t=50; readRuns got remaining=10; readJobs got remaining=10 -> t=65 > 60 -> refused!
    expect(observedTimeouts).toEqual([60, 60, 10, 10]);
    expect(readJobsCalls).toBe(1);
    expect(outcome.errors[0]).toContain("Timed out");
  });

  test("does not redispatch when a queued run with no jobs times out alongside a completed genuine failure", () => {
    const clock = makeClock();
    const dispatches: string[] = [];
    const outcome = ensureStaticCheckForMerge(
      baseEnsure({
        dispatchStaticWorkflow: (ref) => {
          dispatches.push(ref);
          return { ok: true };
        },
        jobsAppearTimeoutMs: 50,
        now: clock.now,
        pollIntervalMs: 10,
        readJobs: (runId) =>
          runId === 951
            ? [
                job("Plan checks", "success"),
                job("Static checks (Linux)", "failure", [
                  { conclusion: "success", name: "Run actions/checkout@v7" },
                  { conclusion: "failure", name: "Run synthetic checks" },
                ]),
              ]
            : [],
        readRuns: () => [
          run({
            html_url: "https://github.com/owner/life/actions/runs/951",
            id: 951,
            status: "completed",
          }),
          run({
            html_url: "https://github.com/owner/life/actions/runs/952",
            id: 952,
            status: "queued",
          }),
        ],
        sleep: clock.sleep,
        waitTimeoutMs: 360,
      })
    );
    expect(dispatches).toEqual([]);
    expect(outcome.waited).toBe(true);
    expect(outcome.errors[0]).toContain(
      "https://github.com/owner/life/actions/runs/951"
    );
  });

  test("enforces the shared deadline across initial reads and inherited base verification", () => {
    // 1) Slow initial readJobs pushing clock past deadline must reject green evidence.
    let time1 = 0;
    const initialTimeouts: number[] = [];
    const lateGreen = ensureStaticCheckForMerge(
      baseEnsure({
        now: () => time1,
        readJobs: (_runId, timeoutMs) => {
          if (timeoutMs !== undefined) {
            initialTimeouts.push(timeoutMs);
          }
          time1 += 70;
          return [job("Static checks (Linux)", "success")];
        },
        readRuns: (_sha, timeoutMs) => {
          if (timeoutMs !== undefined) {
            initialTimeouts.push(timeoutMs);
          }
          time1 += 10;
          return [run({ id: 961, status: "completed" })];
        },
        waitTimeoutMs: 60,
      })
    );
    expect(lateGreen.errors[0]).toContain("Timed out");
    expect(initialTimeouts).toEqual([60, 50]);

    // 2) Slow inherited base verification exceeding 360s deadline must refuse admission.
    let time2 = 0;
    let baseBudgetAtCall: number | undefined;
    const lateInherited = ensureStaticCheckForMerge(
      baseEnsure({
        body: "Static-check-inherited: main is red",
        isBaseShaStaticRed: (_baseOid, remainingMs) => {
          baseBudgetAtCall = remainingMs?.();
          time2 += 370;
          return true;
        },
        mergeBaseOid: OLD_BASE,
        now: () => time2,
        readJobs: () => [],
        readRuns: () => {
          time2 += 8;
          return [];
        },
        waitTimeoutMs: 360,
      })
    );
    expect(baseBudgetAtCall).toBe(352);
    expect(lateInherited.errors[0]).toContain("Timed out");
  });

  test("never dispatches a duplicate run while Plan checks is queued or in_progress past jobsAppearTimeoutMs", () => {
    const clock = makeClock();
    const dispatches: string[] = [];
    let poll = 0;
    const outcome = ensureStaticCheckForMerge(
      baseEnsure({
        dispatchStaticWorkflow: (ref) => {
          dispatches.push(ref);
          return { ok: true };
        },
        jobsAppearTimeoutMs: 20,
        now: clock.now,
        pollIntervalMs: 10,
        readJobs: () => {
          if (poll <= 2) {
            return [
              { conclusion: null, name: "Plan checks", status: "queued" },
            ];
          }
          if (poll <= 4) {
            return [
              { conclusion: null, name: "Plan checks", status: "in_progress" },
            ];
          }
          if (poll === 5) {
            return [
              job("Plan checks", "success"),
              {
                conclusion: null,
                name: "Static checks (Linux)",
                status: "queued",
              },
            ];
          }
          return [
            job("Plan checks", "success"),
            job("Static checks (Linux)", "success"),
          ];
        },
        readRuns: () => {
          poll += 1;
          return [
            run({
              id: 971,
              status: poll < 6 ? "in_progress" : "completed",
            }),
          ];
        },
        sleep: clock.sleep,
        waitTimeoutMs: 100,
      })
    );
    expect(dispatches).toEqual([]);
    expect(outcome).toEqual({ errors: [], waited: true });
    expect(clock.now()).toBe(50);
  });

  test("waits longer than 45s by default for a queued single-job static run to materialize jobs without self-cancelling", () => {
    const clock = makeClock();
    const dispatches: string[] = [];
    let poll = 0;
    const outcome = ensureStaticCheckForMerge(
      baseEnsure({
        dispatchStaticWorkflow: (ref) => {
          dispatches.push(ref);
          return { ok: true };
        },
        jobsAppearTimeoutMs: undefined,
        now: clock.now,
        pollIntervalMs: 15_000,
        readJobs: () => {
          if (poll <= 4) {
            return [];
          }
          if (poll === 5) {
            return [
              {
                conclusion: null,
                name: "Static checks (Linux)",
                status: "in_progress",
              },
            ];
          }
          return [job("Static checks (Linux)", "success")];
        },
        readRuns: () => {
          poll += 1;
          return [
            run({
              id: 972,
              status: poll < 6 ? "queued" : "completed",
            }),
          ];
        },
        sleep: clock.sleep,
        waitTimeoutMs: 360_000,
      })
    );
    expect(dispatches).toEqual([]);
    expect(outcome).toEqual({ errors: [], waited: true });
    expect(clock.now()).toBe(75_000);
  });
});
