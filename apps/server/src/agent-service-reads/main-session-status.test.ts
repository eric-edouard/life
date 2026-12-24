import { describe, expect, test } from "bun:test";

import type {
  LocalCacheObservations,
  MainSessionProjectionInput,
} from "./main-session-status";
import {
  displayCacheStatus,
  evaluateCacheSnapshot,
  extractMainSessionSnapshot,
  projectMainSessionForWire,
  sameSessionStatusForTurnStart,
} from "./main-session-status";

const BASE_TIME = Date.parse("2026-12-24T12:00:00.000Z");

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`missing ${label}`);
  }
  return value;
}

function syntheticProjection(
  overrides: Partial<MainSessionProjectionInput> = {}
): MainSessionProjectionInput {
  return {
    providerThreads: [
      {
        contextUsage: {
          autoCompactThreshold: 160_000,
          maxTokens: 200_000,
          usedTokens: 48_000,
        },
        driver: "claudeAgent",
        id: "pth_1",
        providerInstanceId: "claude",
        status: "idle",
      },
    ],
    providerTurns: [
      {
        completedAt: "2026-12-24T11:58:00.000Z",
        id: "pturn_1",
        model: "claude-opus-4-7",
        providerThreadId: "pth_1",
        runAttemptId: "att_1",
        status: "completed",
        tokenUsage: {
          cachedInputTokens: 45_000,
          inputTokens: 50_000,
          promptCacheExpiresAt: "2026-12-24T12:10:00.000Z",
          promptCacheTtlMs: 600_000,
          usedTokens: 48_000,
        },
        turnTokenUsage: {
          cachedInputTokens: 45_000,
          inputTokens: 50_000,
          outputTokens: 1200,
          usageStatus: "complete",
        },
      },
    ],
    runs: [
      {
        activeAttemptId: "att_1",
        completedAt: "2026-12-24T11:58:00.000Z",
        id: "run_1",
        modelSelection: { model: "claude-opus-4-7", provider: "claude" },
        ordinal: 1,
        providerInstanceId: "claude",
        providerThreadId: "pth_1",
        status: "completed",
      },
    ],
    turnItems: [],
    ...overrides,
  };
}

describe("main-session cache status parity", () => {
  test("provider-reported expiry transitions warm -> expiring -> expired with cachedPercent", () => {
    const proj = syntheticProjection();
    const provider = proj.providerThreads[0];
    const run = proj.runs[0];
    const sel = { instanceId: "claude", model: "claude-opus-4-7" };

    // 10m left (> 5m warning) -> warm
    const warm = evaluateCacheSnapshot(proj, provider, run, sel, BASE_TIME);
    expect(warm).toEqual({
      cachedPercent: 90,
      completedAt: "2026-12-24T11:58:00.000Z",
      expiresAt: "2026-12-24T12:10:00.000Z",
      state: "warm",
      ttlMs: 600_000,
    });

    // 4m left (<= 5m warning) -> expiring
    const expiring = evaluateCacheSnapshot(
      proj,
      provider,
      run,
      sel,
      Date.parse("2026-12-24T12:06:00.000Z")
    );
    expect(expiring?.state).toBe("expiring");

    // At expiry -> expired
    const expired = evaluateCacheSnapshot(
      proj,
      provider,
      run,
      sel,
      Date.parse("2026-12-24T12:10:00.000Z")
    );
    expect(expired?.state).toBe("expired");
  });

  test("5-minute TTL uses 1-minute expiring warning threshold", () => {
    const proj = syntheticProjection({
      providerTurns: [
        {
          completedAt: "2026-12-24T11:58:00.000Z",
          id: "pturn_1",
          model: "claude-opus-4-7",
          providerThreadId: "pth_1",
          runAttemptId: "att_1",
          status: "completed",
          tokenUsage: {
            promptCacheExpiresAt: "2026-12-24T12:03:00.000Z",
            promptCacheTtlMs: 300_000,
            usedTokens: 48_000,
          },
        },
      ],
    });
    const provider = proj.providerThreads[0];
    const run = proj.runs[0];
    const sel = { instanceId: "claude", model: "claude-opus-4-7" };

    // 2m left (> 1m warning) -> warm
    expect(
      evaluateCacheSnapshot(
        proj,
        provider,
        run,
        sel,
        Date.parse("2026-12-24T12:01:00.000Z")
      )?.state
    ).toBe("warm");

    // 1m left (<= 1m warning) -> expiring
    expect(
      evaluateCacheSnapshot(
        proj,
        provider,
        run,
        sel,
        Date.parse("2026-12-24T12:02:00.000Z")
      )?.state
    ).toBe("expiring");
  });

  test("without approved local observations, non-expiry providers return unknown", () => {
    const proj = syntheticProjection({
      providerThreads: [
        {
          contextUsage: { maxTokens: 200_000, usedTokens: 12_000 },
          driver: "codex",
          id: "pth_c",
          providerInstanceId: "codex",
          status: "idle",
        },
      ],
      providerTurns: [
        {
          completedAt: "2026-12-24T11:59:00.000Z",
          id: "pturn_c",
          model: "synthetic-model-a",
          providerThreadId: "pth_c",
          runAttemptId: "att_c",
          status: "completed",
          tokenUsage: { usedTokens: 12_000 },
        },
      ],
      runs: [
        {
          activeAttemptId: "att_c",
          completedAt: "2026-12-24T11:59:00.000Z",
          id: "run_c",
          modelSelection: { model: "synthetic-model-a", provider: "codex" },
          ordinal: 1,
          providerInstanceId: "codex",
          providerThreadId: "pth_c",
          status: "completed",
        },
      ],
    });
    const status = displayCacheStatus(
      proj,
      proj.providerThreads[0],
      proj.runs[0],
      { instanceId: "codex", model: "synthetic-model-a" },
      BASE_TIME,
      {}
    );
    expect(status.state).toBe("unknown");

    // With synthetic local observations, classifies likely_warm / uncertain / likely_cold.
    const syntheticObs: LocalCacheObservations = {
      gaps: [10, 60, Infinity],
      observations: {
        codex: {
          buckets: [
            [9, 10],
            [4, 10],
            [0, 10],
          ],
          models: ["synthetic-model-a"],
        },
      },
    };
    expect(
      displayCacheStatus(
        proj,
        proj.providerThreads[0],
        proj.runs[0],
        { instanceId: "codex", model: "synthetic-model-a" },
        Date.parse("2026-12-24T12:02:00.000Z"),
        {},
        syntheticObs
      ).state
    ).toBe("likely_warm");
    expect(
      displayCacheStatus(
        proj,
        proj.providerThreads[0],
        proj.runs[0],
        { instanceId: "codex", model: "synthetic-model-a" },
        Date.parse("2026-12-24T12:20:00.000Z"),
        {},
        syntheticObs
      ).state
    ).toBe("uncertain");
    expect(
      displayCacheStatus(
        proj,
        proj.providerThreads[0],
        proj.runs[0],
        { instanceId: "codex", model: "synthetic-model-a" },
        Date.parse("2026-12-24T14:00:00.000Z"),
        {},
        syntheticObs
      ).state
    ).toBe("likely_cold");
  });

  test("suppresses estimates on dropped prompt, failed turn, or model switch", () => {
    const base = syntheticProjection();
    const sel = { instanceId: "claude", model: "claude-opus-4-7" };

    // Dropped prompt
    const firstTurn = base.providerTurns[0];
    if (!firstTurn) {
      throw new Error("missing turn");
    }
    const dropped = syntheticProjection({
      providerTurns: [{ ...firstTurn, promptDropped: true }],
    });
    expect(
      evaluateCacheSnapshot(
        dropped,
        dropped.providerThreads[0],
        dropped.runs[0],
        sel,
        BASE_TIME
      )
    ).toBeNull();

    // Failed run
    const firstRun = base.runs[0];
    if (!firstRun) {
      throw new Error("missing run");
    }
    const failedRun = syntheticProjection({
      runs: [{ ...firstRun, status: "failed" }],
    });
    expect(
      evaluateCacheSnapshot(
        failedRun,
        failedRun.providerThreads[0],
        failedRun.runs[0],
        sel,
        BASE_TIME
      )
    ).toBeNull();

    // Model switch
    expect(
      evaluateCacheSnapshot(
        base,
        base.providerThreads[0],
        base.runs[0],
        { instanceId: "claude", model: "claude-sonnet-4-6" },
        BASE_TIME
      )
    ).toBeNull();
  });

  test("displayCacheStatus honors flag precedence: offline > loading > working > fresh > switching > new", () => {
    const proj = syntheticProjection();
    const p = proj.providerThreads[0];
    const r = proj.runs[0];
    const sel = { instanceId: "claude", model: "claude-opus-4-7" };

    expect(
      displayCacheStatus(proj, p, r, sel, BASE_TIME, {
        offline: true,
        working: true,
      }).state
    ).toBe("offline");
    expect(
      displayCacheStatus(proj, p, r, sel, BASE_TIME, {
        loading: true,
        working: true,
      }).state
    ).toBe("updating");
    expect(
      displayCacheStatus(proj, p, r, sel, BASE_TIME, {
        fresh: true,
        working: true,
      }).state
    ).toBe("working");
    expect(
      displayCacheStatus(proj, p, r, sel, BASE_TIME, { fresh: true }).state
    ).toBe("fresh");
    expect(
      displayCacheStatus(proj, p, r, sel, BASE_TIME, { changed: true }).state
    ).toBe("switching");
    expect(
      displayCacheStatus(proj, undefined, undefined, sel, BASE_TIME, {}).state
    ).toBe("new");
  });
});

describe("extractMainSessionSnapshot and wire projection", () => {
  test("extracts real context from live tokenUsage or providerThread.contextUsage and never invents context from cumulative spend", () => {
    const withContext = extractMainSessionSnapshot(
      "thr_1",
      syntheticProjection(),
      { instanceId: "claude", model: "claude-opus-4-7" },
      { now: new Date(BASE_TIME) }
    );
    expect(withContext.context).toEqual({
      autoCompactThreshold: 160_000,
      maxTokens: 200_000,
      usedTokens: 48_000,
    });
    expect(withContext.compacting).toBe(false);

    // Newer live providerTurn.tokenUsage supersedes older providerThread.contextUsage (e.g. Codex run 14 vs run 13).
    const baseTurn = must(syntheticProjection().providerTurns[0], "turn");
    const newerTurnUsage = extractMainSessionSnapshot(
      "thr_1",
      syntheticProjection({
        providerThreads: [
          {
            contextUsage: { maxTokens: 258_400, usedTokens: 93_735 },
            driver: "codex",
            id: "pth_1",
            providerInstanceId: "codex",
            status: "idle",
            updatedAt: "2026-12-24T11:50:00.000Z",
          },
        ],
        providerTurns: [
          {
            ...baseTurn,
            tokenUsage: {
              maxTokens: 258_400,
              updatedAt: "2026-12-24T11:58:00.000Z",
              usedTokens: 110_523,
            },
          },
        ],
      }),
      { instanceId: "codex", model: "synthetic-model-a" },
      { now: new Date(BASE_TIME) }
    );
    expect(newerTurnUsage.context).toEqual({
      maxTokens: 258_400,
      usedTokens: 110_523,
    });

    // Null contextUsage and absent tokenUsage -> context is null even though turnTokenUsage has cumulative counts.
    const noContext = extractMainSessionSnapshot(
      "thr_1",
      syntheticProjection({
        providerThreads: [
          {
            contextUsage: null,
            driver: "claudeAgent",
            id: "pth_1",
            providerInstanceId: "claude",
            status: "idle",
          },
        ],
        providerTurns: [
          {
            ...baseTurn,
            tokenUsage: undefined,
          },
        ],
      }),
      { instanceId: "claude", model: "claude-opus-4-7" },
      { now: new Date(BASE_TIME) }
    );
    expect(noContext.context).toBeNull();
  });

  test("native compaction updates context from afterTokenCount or clears stale pre-compaction usage until post-compaction usage arrives", () => {
    const base = syntheticProjection();
    const firstTurn = must(base.providerTurns[0], "turn");
    const firstTokenUsage = must(firstTurn.tokenUsage, "tokenUsage");
    const sel = { instanceId: "claude", model: "claude-opus-4-7" };
    const prev = extractMainSessionSnapshot("thr_1", base, sel, {
      now: new Date(BASE_TIME),
    });

    // Completed compaction newer than last usage with afterTokenCount -> replaces pre-compaction count.
    const withAfterCount = extractMainSessionSnapshot(
      "thr_1",
      syntheticProjection({
        providerTurns: [
          {
            ...firstTurn,
            tokenUsage: {
              ...firstTokenUsage,
              maxTokens: 200_000,
              updatedAt: "2026-12-24T11:58:00.000Z",
              usedTokens: 180_000,
            },
          },
        ],
        turnItems: [
          {
            afterTokenCount: 24_000,
            completedAt: "2026-12-24T11:59:00.000Z",
            id: "cmp_1",
            providerThreadId: "pth_1",
            runId: "run_1",
            status: "completed",
            type: "compaction",
          },
        ],
      }),
      sel,
      { now: new Date(BASE_TIME), previous: prev }
    );
    expect(withAfterCount.context).toEqual({
      maxTokens: 200_000,
      usedTokens: 24_000,
    });

    // Completed compaction without afterTokenCount -> clears context (never falls back to previous pre-compaction count).
    const withoutAfterCount = extractMainSessionSnapshot(
      "thr_1",
      syntheticProjection({
        providerTurns: [
          {
            ...firstTurn,
            tokenUsage: {
              ...firstTokenUsage,
              updatedAt: "2026-12-24T11:58:00.000Z",
              usedTokens: 180_000,
            },
          },
        ],
        turnItems: [
          {
            completedAt: "2026-12-24T11:59:00.000Z",
            id: "cmp_1",
            providerThreadId: "pth_1",
            runId: "run_1",
            status: "completed",
            type: "compaction",
          },
        ],
      }),
      sel,
      { now: new Date(BASE_TIME), previous: prev }
    );
    expect(withoutAfterCount.context).toBeNull();

    // Post-compaction usage at or after compactedAt supersedes the compaction item.
    const afterUsage = extractMainSessionSnapshot(
      "thr_1",
      syntheticProjection({
        providerTurns: [
          {
            ...firstTurn,
            tokenUsage: {
              ...firstTokenUsage,
              maxTokens: 200_000,
              updatedAt: "2026-12-24T11:59:05.000Z",
              usedTokens: 28_500,
            },
          },
        ],
        turnItems: [
          {
            completedAt: "2026-12-24T11:59:00.000Z",
            id: "cmp_1",
            providerThreadId: "pth_1",
            runId: "run_1",
            status: "completed",
            type: "compaction",
          },
        ],
      }),
      sel,
      { now: new Date(BASE_TIME), previous: prev }
    );
    expect(afterUsage.context).toEqual({
      autoCompactThreshold: 160_000,
      maxTokens: 200_000,
      usedTokens: 28_500,
    });
  });

  test("preserves trustworthy same-session context across turn start and intermittent missing usage, but clears on reset or switch", () => {
    const base = syntheticProjection();
    const firstTurn = must(base.providerTurns[0], "turn");
    const firstRun = must(base.runs[0], "run");
    const sel = { instanceId: "claude", model: "claude-opus-4-7" };
    const prev = extractMainSessionSnapshot("thr_1", base, sel, {
      now: new Date(BASE_TIME),
    });

    // Turn start on same session preserves context while clearing prior-turn cache.
    const atTurnStart = sameSessionStatusForTurnStart(prev, {
      modelSelection: sel,
      now: new Date(BASE_TIME + 1000),
      threadId: "thr_1",
    });
    expect(atTurnStart?.context).toEqual(prev.context);
    expect(atTurnStart?.cache).toEqual({ state: "unknown" });
    expect(atTurnStart?.compacting).toBe(false);

    // Reset, different thread, different provider, or different model returns null (never leaks stale context).
    expect(
      sameSessionStatusForTurnStart(prev, {
        isNew: true,
        modelSelection: sel,
        threadId: "thr_1",
      })
    ).toBeNull();
    expect(
      sameSessionStatusForTurnStart(prev, {
        modelSelection: sel,
        threadId: "thr_2",
      })
    ).toBeNull();
    expect(
      sameSessionStatusForTurnStart(prev, {
        modelSelection: { instanceId: "codex", model: "synthetic-model-a" },
        threadId: "thr_1",
      })
    ).toBeNull();
    expect(
      sameSessionStatusForTurnStart(prev, {
        modelSelection: { instanceId: "claude", model: "claude-sonnet-4-6" },
        threadId: "thr_1",
      })
    ).toBeNull();

    // Intermittent missing usage on the same providerThread preserves previous context.
    const intermittent = extractMainSessionSnapshot(
      "thr_1",
      syntheticProjection({
        providerThreads: [
          {
            contextUsage: null,
            driver: "claudeAgent",
            id: "pth_1",
            providerInstanceId: "claude",
            status: "idle",
          },
        ],
        providerTurns: [{ ...firstTurn, tokenUsage: undefined }],
      }),
      sel,
      { now: new Date(BASE_TIME), previous: prev }
    );
    expect(intermittent.context).toEqual(prev.context);

    // Different providerThreadId (e.g. provider handoff on same thread) does NOT inherit old context.
    const newProviderThread = extractMainSessionSnapshot(
      "thr_1",
      syntheticProjection({
        providerThreads: [
          {
            contextUsage: null,
            driver: "claudeAgent",
            id: "pth_2",
            providerInstanceId: "claude",
            status: "idle",
          },
        ],
        providerTurns: [
          {
            ...firstTurn,
            providerThreadId: "pth_2",
            tokenUsage: undefined,
          },
        ],
        runs: [{ ...firstRun, providerThreadId: "pth_2" }],
      }),
      sel,
      { now: new Date(BASE_TIME), previous: prev }
    );
    expect(newProviderThread.context).toBeNull();
  });

  test("post-turn thread.stop marking a completed run interrupted preserves cache warmth only for confirmed completed runs", () => {
    const baseRun = must(syntheticProjection().runs[0], "run");
    const base = syntheticProjection({
      runs: [{ ...baseRun, status: "interrupted" }],
    });
    const sel = { instanceId: "claude", model: "claude-opus-4-7" };

    // Without completedRunIds, an interrupted run is ineligible (unknown).
    expect(
      extractMainSessionSnapshot("thr_1", base, sel, {
        now: new Date(BASE_TIME),
      }).cache?.state
    ).toBe("unknown");

    // With completedRunIds confirming the run settled completed before post-turn cleanup, cache warmth is preserved.
    expect(
      extractMainSessionSnapshot("thr_1", base, sel, {
        completedRunIds: new Set(["run_1"]),
        now: new Date(BASE_TIME),
      }).cache?.state
    ).toBe("warm");

    // Default model selection ("default") resolves against the run's concrete model without mismatching.
    expect(
      extractMainSessionSnapshot(
        "thr_1",
        base,
        { instanceId: "claude", model: "default" },
        { completedRunIds: new Set(["run_1"]), now: new Date(BASE_TIME) }
      ).cache?.state
    ).toBe("warm");
  });

  test("detects active compaction item and clears once settled", () => {
    const active = extractMainSessionSnapshot(
      "thr_1",
      syntheticProjection({
        turnItems: [
          {
            id: "cmp_1",
            runId: "run_1",
            status: "running",
            type: "compaction",
          },
        ],
      }),
      { instanceId: "claude", model: "claude-opus-4-7" },
      { now: new Date(BASE_TIME) }
    );
    expect(active.compacting).toBe(true);

    const settled = extractMainSessionSnapshot(
      "thr_1",
      syntheticProjection({
        turnItems: [
          {
            id: "cmp_1",
            runId: "run_1",
            status: "completed",
            type: "compaction",
          },
        ],
      }),
      { instanceId: "claude", model: "claude-opus-4-7" },
      { now: new Date(BASE_TIME) }
    );
    expect(settled.compacting).toBe(false);
  });

  test("projectMainSessionForWire suppresses stale snapshot on fresh session and re-evaluates expiry at read time", () => {
    const stored = extractMainSessionSnapshot(
      "thr_old",
      syntheticProjection(),
      { instanceId: "claude", model: "claude-opus-4-7" },
      { now: new Date(BASE_TIME) }
    );

    // Matching session after expiry -> context preserved, cache re-evaluated to expired
    const afterExpiry = projectMainSessionForWire({
      catalog: {
        at: "2026-12-24T12:00:00.000Z",
        instances: [
          {
            driver: "claudeAgent",
            instanceId: "claude",
            label: "Claude",
            models: [
              {
                id: "claude-opus-4-7",
                isDefault: true,
                name: "Opus 4.7",
                options: [
                  {
                    id: "effort",
                    label: "Thinking effort",
                    role: "reasoning",
                    type: "select",
                    values: [{ id: "high", isDefault: true, label: "High" }],
                  },
                ],
              },
            ],
          },
        ],
      },
      desired: { instanceId: "claude", model: "claude-opus-4-7" },
      isTurnRunning: false,
      now: new Date("2026-12-24T12:15:00.000Z"),
      sessionId: "thr_old",
      standing: {
        effectiveSelection: { instanceId: "claude", model: "claude-opus-4-7" },
        isHandOver: false,
        runtime: "claude",
        status: "active",
      },
      stored,
    });
    expect(afterExpiry?.model).toBe("Opus 4.7");
    expect(afterExpiry?.effort).toBe("High");
    expect(afterExpiry?.context?.usedTokens).toBe(48_000);
    expect(afterExpiry?.cache?.state).toBe("expired");

    for (const sessionId of [null, "thr_old"]) {
      const desired = {
        instanceId: "claude",
        model: sessionId !== null ? "different" : "claude-opus-4-7",
      };
      const cleared = projectMainSessionForWire({
        desired,
        sessionId,
        isTurnRunning: false,
        stored: { ...stored, compacting: true },
        standing: {
          effectiveSelection: desired,
          isHandOver: false,
          runtime: "claude",
          status: "active",
        },
      });
      expect(cleared?.context).toBeUndefined();
      expect(cleared?.compacting).toBe(false);
      expect(cleared?.cache?.state).toBe(
        sessionId !== null ? "unknown" : "new"
      );
    }

    // Different session id -> stale context and cache suppressed
    const freshSession = projectMainSessionForWire({
      desired: { instanceId: "claude", model: "claude-opus-4-7" },
      isTurnRunning: false,
      now: new Date(BASE_TIME),
      sessionId: "thr_new",
      standing: {
        effectiveSelection: { instanceId: "claude", model: "claude-opus-4-7" },
        isHandOver: false,
        runtime: "claude",
        status: "active",
      },
      stored,
    });
    expect(freshSession?.context).toBeUndefined();
    expect(freshSession?.cache?.state).toBe("unknown");
  });

  test("modelMatches rejects sibling variants like gpt-5-mini vs gpt-5 while allowing real dated variants", () => {
    const base = syntheticProjection();
    const firstTurn = must(base.providerTurns[0], "turn");
    const firstRun = must(base.runs[0], "run");
    const projectionWithModel = (model: string, runModel = model) =>
      syntheticProjection({
        providerTurns: [{ ...firstTurn, model }],
        runs: [
          {
            ...firstRun,
            modelSelection: { model: runModel, provider: "claude" },
          },
        ],
      });

    // Real dated variants match their undated base model (both YYYYMMDD and YYYY-MM-DD).
    for (const [actual, selected] of [
      ["claude-opus-4-7-20260115", "claude-opus-4-7"],
      ["gpt-5-2025-08-07", "gpt-5"],
      ["gpt-5-mini-2025-08-07", "gpt-5-mini"],
    ] as const) {
      const proj = projectionWithModel(actual, selected);
      expect(
        evaluateCacheSnapshot(
          proj,
          proj.providerThreads[0],
          proj.runs[0],
          { instanceId: "claude", model: selected },
          BASE_TIME
        )?.state
      ).toBe("warm");

      const stored = extractMainSessionSnapshot(
        "thr_1",
        projectionWithModel(actual, actual),
        { instanceId: "claude", model: actual },
        { now: new Date(BASE_TIME) }
      );
      expect(
        sameSessionStatusForTurnStart(stored, {
          modelSelection: { instanceId: "claude", model: selected },
          threadId: "thr_1",
        })?.context
      ).toEqual(stored.context);
    }

    // Distinct model tiers/suffixes and invalid or differing dates never match.
    for (const [actual, selected] of [
      ["gpt-5-mini", "gpt-5"],
      ["gpt-5-mini-2025-08-07", "gpt-5"],
      ["gpt-5-codex", "gpt-5"],
      ["gpt-5-2025-02-30", "gpt-5"],
      ["claude-opus-4-7-20260115", "claude-opus-4-7-20260201"],
    ] as const) {
      const proj = projectionWithModel(actual, actual);
      expect(
        evaluateCacheSnapshot(
          proj,
          proj.providerThreads[0],
          proj.runs[0],
          { instanceId: "claude", model: selected },
          BASE_TIME
        )
      ).toBeNull();

      const stored = extractMainSessionSnapshot(
        "thr_1",
        proj,
        { instanceId: "claude", model: actual },
        { now: new Date(BASE_TIME) }
      );
      expect(
        sameSessionStatusForTurnStart(stored, {
          modelSelection: { instanceId: "claude", model: selected },
          threadId: "thr_1",
        })
      ).toBeNull();
      const wire = projectMainSessionForWire({
        desired: { instanceId: "claude", model: selected },
        isTurnRunning: false,
        now: new Date(BASE_TIME),
        sessionId: "thr_1",
        standing: {
          effectiveSelection: { instanceId: "claude", model: selected },
          isHandOver: false,
          runtime: "claude",
          status: "active",
        },
        stored,
      });
      expect(wire?.context).toBeUndefined();
      expect(wire?.cache?.state).toBe("unknown");
    }
  });
});
