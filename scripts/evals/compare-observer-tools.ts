// Offline A/B experiment comparing the matter observer's JSON read-request loop ("json") against
// real read-only tools ("tools") on the same model, items, reads, byte limits, and production validation.
// Reuses `compare-observer-prompts.ts`, `matter-eval.ts`, and `observeMatter` without touching product code.
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { Engine } from "@life/server/src/core/engine";
import { sha256Hex } from "@life/server/src/core/hash";
import { logDays, logEvents } from "@life/server/src/core/log";
import { LIFE_STATE_DIR, OWNER_DATA_DIR } from "@life/server/src/core/paths";
import { spendGuard } from "@life/server/src/host/health/spending";
import { isOpenMatter } from "@life/server/src/memory/matters/matter-events";
import { relevantMattersOf } from "@life/server/src/memory/matters/matter-subject";
import {
  MATTER_OBSERVER_PROMPT,
  MAX_READS,
  observeMatter,
} from "@life/server/src/memory/observer/matter-observer";
import type { ObserverReaders } from "@life/server/src/memory/observer/matter-observer-readers";
import type { ReadRequest } from "@life/server/src/memory/observer/matter-reread";
import { isReplyMatterKeyOf } from "@life/server/src/memory/replies/reply-matter";
import type { Llm, Tokens } from "@life/server/src/models/contract/model-call";
import { add, NONE } from "@life/server/src/models/contract/model-call";
import { llmFor } from "@life/server/src/models/llm";
import { promptTextOf } from "@life/server/src/models/prompt-parts";
import type { MatterNow } from "@life/server/src/records/matter-event";
import { z } from "zod";

import { parseScriptArgs } from "../shared/script-cli";
import type { SampleItem } from "./compare-observer-prompts";
import {
  askObserverJson,
  cutAtArrival,
  isInCheckout,
  parseSample,
  readersOf,
} from "./compare-observer-prompts";
import type { MatterEvalFixture } from "./matter-eval";
import { readersForFixture, readMatterFixture } from "./matter-eval";
import type {
  ArmResult,
  BlindEntry,
  ExperimentArm,
} from "./observer-tools-report";
import {
  BlindEntrySchema,
  buildBlindDisagreements,
  loadCompletedResults,
  scoreFixture,
  summarizeArmResults,
  summarizeMatter,
  TokenSchema,
} from "./observer-tools-report";
import type { ReadToolExecutor, ToolsModelRun } from "./observer-tools-runner";
import {
  assertNotLiveDirs,
  createReadToolExecutor,
  MAX_TOTAL_READ_BYTES,
  runToolsModel,
  toolsPromptOf,
} from "./observer-tools-runner";

export type {
  ArmResult,
  BlindEntry,
  ExperimentArm,
} from "./observer-tools-report";
export {
  buildBlindDisagreements,
  loadCompletedResults,
  summarizeArmResults,
} from "./observer-tools-report";

export interface EvalCase {
  fixture?: MatterEvalFixture;
  id: string;
  kind: string;
  sample?: SampleItem;
}

export interface FakeRunners {
  askJson: (opts: {
    id: string;
    input: unknown;
    llm: Llm;
    round: number;
    run: string;
    system: string;
  }) => Promise<{ answer: unknown; tokens: Tokens }>;
  askTools: (opts: {
    executor: ReadToolExecutor;
    input: unknown;
    llm: Llm;
    maxCalls: number;
    system: string;
  }) => Promise<ToolsModelRun>;
}

export const caseDigestOf = (
  arm: ExperimentArm,
  system: string,
  llm: Pick<Llm, "effort" | "engine" | "model">,
  evalCase: EvalCase
) =>
  sha256Hex(
    JSON.stringify([
      arm,
      system,
      llm.engine,
      llm.model,
      llm.effort ?? "",
      evalCase.sample ?? evalCase.fixture,
    ])
  ).slice(0, 16);

const loggedTokensOf = async (run: string): Promise<Tokens> => {
  const days = await logDays();
  const calls = days
    .flatMap((day) => logEvents(day, "model.run"))
    .filter((e) => e.run === run);
  return calls.reduce((acc, e) => {
    const parsed = TokenSchema.safeParse(e.tokens ?? {});
    return parsed.success ? add(acc, parsed.data) : acc;
  }, NONE);
};

function cutFixtureAtNow(fixture: MatterEvalFixture): MatterEvalFixture {
  const limitMs = Date.parse(fixture.now);
  const isKnown = (at: string) => Date.parse(at) <= limitMs;
  const batches = fixture.batches
    .map((b) => b.filter((i) => isKnown(i.at)))
    .filter((b) => b.length > 0);
  return { ...fixture, batches };
}

/** Strips JSON-read-loop fields (`round`, `roundsRemaining`, `readsRemaining`, `reads`) from the tools arm input. */
function toolsInputOf(payload: unknown): unknown {
  if (
    payload === null ||
    typeof payload !== "object" ||
    Array.isArray(payload)
  ) {
    return payload;
  }
  const hidden = new Set([
    "reads",
    "readsRemaining",
    "round",
    "roundsRemaining",
  ]);
  return Object.fromEntries(
    Object.entries(payload).filter(([key]) => !hidden.has(key))
  );
}

async function runSingleBatch(params: {
  arm: ExperimentArm;
  batch: readonly SampleItem["items"][number][];
  byId: Map<string, MatterNow>;
  caseId: string;
  instructions?: string;
  llm: Llm;
  maxCalls: number;
  maxTotalBytes?: number;
  now: Date;
  readers: ObserverReaders;
  runners?: FakeRunners;
  system: string;
}) {
  const all = [...params.byId.values()];
  const run = `observer-tools-eval-${crypto.randomUUID()}`;
  let calls = 0;
  let reads = 0;
  let bytesRead = 0;
  let tokens: Tokens = NONE;
  const budgetLeft = () => Math.max(0, params.maxCalls - calls);

  if (params.arm === "json") {
    const res = await observeMatter(
      {
        items: params.batch,
        lookup: all,
        matters: relevantMattersOf(params.batch, all, params.now),
      },
      {
        ask: async (payload, round) => {
          if (budgetLeft() <= 0) {
            throw new Error("max_calls_reached");
          }
          calls += 1;
          const answer = params.runners
            ? await params.runners
                .askJson({
                  id: params.caseId,
                  input: payload,
                  llm: params.llm,
                  round,
                  run,
                  system: params.system,
                })
                .then((r) => {
                  tokens = add(tokens, r.tokens);
                  return r.answer;
                })
            : await askObserverJson({
                id: params.caseId,
                input: payload,
                llm: params.llm,
                run,
                system: params.system,
              });
          const parsedNeed = z
            .object({ need: z.array(z.unknown()) })
            .safeParse(answer);
          if (parsedNeed.success) {
            reads += parsedNeed.data.need.length;
          }
          return answer;
        },
        instructions: params.instructions,
        now: params.now,
        readers: params.readers,
      }
    );
    if (!params.runners) {
      tokens = await loggedTokensOf(run);
    }
    return { bytesRead, calls, reads, res, tokens };
  }

  // "tools" arm: runs tool-enabled model once per observer pass (initial + optional refused retry),
  // replaying recorded ReadRequests into `observeMatter` so `byId` and `readInRun` match production exactly.
  const executor = createReadToolExecutor({
    byId: new Map(params.byId),
    lookup: all,
    maxReads: MAX_READS,
    maxTotalBytes: params.maxTotalBytes ?? MAX_TOTAL_READ_BYTES,
    readers: params.readers,
  });
  let pendingFinal: unknown = undefined;
  let hasPendingFinal = false;
  let replayedCount = 0;

  const res = await observeMatter(
    {
      items: params.batch,
      lookup: all,
      matters: relevantMattersOf(params.batch, all, params.now),
    },
    {
      ask: async (payload) => {
        if (hasPendingFinal) {
          hasPendingFinal = false;
          const out = pendingFinal;
          pendingFinal = undefined;
          return out;
        }
        if (budgetLeft() <= 0) {
          throw new Error("max_calls_reached");
        }
        const beforeCount = executor.requests.length;
        const askTools = params.runners?.askTools ?? runToolsModel;
        const turn = await askTools({
          executor,
          input: toolsInputOf(payload),
          llm: params.llm,
          maxCalls: budgetLeft(),
          system: params.system,
        });
        calls += turn.calls;
        tokens = add(tokens, turn.tokens);
        const newReqs: readonly ReadRequest[] = executor.requests.slice(
          Math.max(beforeCount, replayedCount)
        );
        replayedCount = executor.requests.length;
        if (newReqs.length > 0) {
          pendingFinal = turn.answer;
          hasPendingFinal = true;
          return { need: [...newReqs] };
        }
        return turn.answer;
      },
      instructions: params.instructions,
      now: params.now,
      readers: executor.replayReaders(),
    }
  );
  reads = executor.readsMade;
  bytesRead = executor.bytesRead;
  return { bytesRead, calls, reads, res, tokens };
}

/** Runs one case (`SampleItem` or `MatterEvalFixture`) under one arm ("json" or "tools"). */
export async function runEvalCase(params: {
  arm: ExperimentArm;
  evalCase: EvalCase;
  llm: Llm;
  maxCalls: number;
  maxTotalBytes?: number;
  runners?: FakeRunners;
  system: string;
}): Promise<ArmResult> {
  const started = performance.now();
  const digest = caseDigestOf(
    params.arm,
    params.system,
    params.llm,
    params.evalCase
  );
  const base = {
    arm: params.arm,
    digest,
    id: params.evalCase.id,
    kind: params.evalCase.kind,
  };
  let [calls, reads, bytesRead, refused] = [0, 0, 0, 0];
  let tokens: Tokens = NONE;
  const rejections: string[] = [];

  try {
    if (params.evalCase.fixture) {
      const fixture = cutFixtureAtNow(params.evalCase.fixture);
      const now = new Date(fixture.now);
      const byId = new Map(
        (fixture.initialMatters ?? []).map((m) => [m.id, m])
      );
      const initialIds = new Set(byId.keys());
      const readers = readersForFixture(fixture);
      for (const batch of fixture.batches) {
        const out = await runSingleBatch({
          arm: params.arm,
          batch,
          byId,
          caseId: fixture.id,
          llm: params.llm,
          maxCalls: Math.max(0, params.maxCalls - calls),
          maxTotalBytes: params.maxTotalBytes,
          now,
          readers,
          runners: params.runners,
          system: params.system,
        });
        calls += out.calls;
        reads += out.reads;
        bytesRead += out.bytesRead;
        tokens = add(tokens, out.tokens);
        refused += out.res.rejected.length;
        rejections.push(
          ...out.res.rejected.map((r) => JSON.stringify(r).slice(0, 300))
        );
        if (out.res.rejected.some((r) => r.kind === "parse")) {
          throw new Error("unreadable answer");
        }
        for (const m of out.res.applied) {
          byId.set(m.id, m);
        }
      }
      const score = scoreFixture(fixture, byId);
      const finalAll = [...byId.values()];
      const openMatters = finalAll.filter(isOpenMatter);
      const closedIds = finalAll
        .filter((m) => !isOpenMatter(m))
        .map((m) => m.id)
        .toSorted((a, b) => a.localeCompare(b));
      return {
        ...base,
        bytesRead,
        calls,
        closedIds,
        isFollowed: openMatters.some((m) => !initialIds.has(m.id)),
        matters: openMatters.map(summarizeMatter),
        opened: openMatters.some((m) => !initialIds.has(m.id)),
        reads,
        refused,
        rejections,
        score,
        seconds: Number(((performance.now() - started) / 1000).toFixed(2)),
        tokens,
      };
    }

    if (params.evalCase.sample === undefined) {
      throw new Error(
        `eval case ${params.evalCase.id} has neither fixture nor sample`
      );
    }
    const item = cutAtArrival(params.evalCase.sample);
    const now = new Date(item.arrivedAt);
    const byId = new Map(item.matters.map((m) => [m.id, m]));
    const had = new Set(item.matters.map((m) => m.id));
    const out = await runSingleBatch({
      arm: params.arm,
      batch: item.items,
      byId,
      caseId: item.id,
      instructions: item.instructions,
      llm: params.llm,
      maxCalls: params.maxCalls,
      maxTotalBytes: params.maxTotalBytes,
      now,
      readers: readersOf(item),
      runners: params.runners,
      system: params.system,
    });
    calls = out.calls;
    reads = out.reads;
    bytesRead = out.bytesRead;
    tokens = out.tokens;
    refused = out.res.rejected.length;
    rejections.push(
      ...out.res.rejected.map((r) => JSON.stringify(r).slice(0, 300))
    );
    if (out.res.rejected.some((r) => r.kind === "parse")) {
      throw new Error("unreadable answer");
    }
    const refs = new Set(item.items.map((i) => i.ref));
    const citing = new Set(
      out.res.events
        .filter((e) => "refs" in e && e.refs.some((r) => refs.has(r.ref)))
        .map((e) => e.matterId)
    );
    const left = [
      ...new Map(out.res.applied.map((m) => [m.id, m] as const)).values(),
    ].filter((m) => isOpenMatter(m) && (!had.has(m.id) || citing.has(m.id)));
    const isReply = (m: MatterNow) => isReplyMatterKeyOf(m.matterKey);
    const counted = left.filter((m) => isReply(m) === (item.kind === "reply"));
    const isReal = item.kind !== "noise";
    const isFollowed = counted.length > 0;
    const opened = counted.some((m) => !had.has(m.id));
    const closedIds = out.res.applied
      .filter((m) => !isOpenMatter(m))
      .map((m) => m.id)
      .toSorted((a, b) => a.localeCompare(b));
    return {
      ...base,
      bytesRead,
      calls,
      closedIds,
      isFollowed,
      matters: counted.map(summarizeMatter),
      opened,
      reads,
      refused,
      rejections,
      score: {
        closureExpected: 0,
        closureHits: closedIds.length,
        criticalMissed: 0,
        duplicates: Math.max(0, counted.length - 1),
        expected: isReal ? 1 : 0,
        falseCloses: 0,
        hits: isReal && isFollowed ? 1 : 0,
        nudges: counted.filter((m) => m.delivery === "offer").length,
        produced: isFollowed ? 1 : 0,
        unwanted: !isReal && opened ? 1 : 0,
      },
      seconds: Number(((performance.now() - started) / 1000).toFixed(2)),
      tokens,
    };
  } catch (error) {
    return {
      ...base,
      bytesRead,
      calls,
      closedIds: [],
      error: error instanceof Error ? error.message : String(error),
      isFollowed: false,
      matters: [],
      opened: false,
      reads,
      refused,
      rejections,
      score: {
        closureExpected: 0,
        closureHits: 0,
        criticalMissed: 0,
        duplicates: 0,
        expected: 0,
        falseCloses: 0,
        hits: 0,
        nudges: 0,
        produced: 0,
        unwanted: 0,
      },
      seconds: Number(((performance.now() - started) / 1000).toFixed(2)),
      tokens,
    };
  }
}

/** Loads either a `SampleItem[]` JSON file or a `MatterEvalFixture` file/directory. */
export function loadEvalCases(target: string): EvalCase[] {
  if (statSync(target).isDirectory()) {
    return readdirSync(target)
      .filter((f) => f.endsWith(".json"))
      .toSorted((a, b) => a.localeCompare(b))
      .map((f) => {
        const fixture = readMatterFixture(join(target, f));
        return { fixture, id: fixture.id, kind: "fixture" };
      });
  }
  const raw = readFileSync(target, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (Array.isArray(parsed)) {
    return parseSample(raw).map((sample) => ({
      id: sample.id,
      kind: sample.kind,
      sample,
    }));
  }
  const fixture = readMatterFixture(target);
  return [{ fixture, id: fixture.id, kind: "fixture" }];
}

/** Orchestrates an experiment run with `--max-calls` cap, incremental save, resume, and blind diffing. */
export async function runComparison(opts: {
  blindMapPath: string;
  cases: readonly EvalCase[];
  llm: Llm;
  maxCalls: number;
  maxTotalBytes?: number;
  outPath: string;
  ownerDataDir?: string;
  runners?: FakeRunners;
  stateDir?: string;
  systems: Record<ExperimentArm, string>;
}) {
  assertNotLiveDirs(
    opts.ownerDataDir ?? OWNER_DATA_DIR,
    opts.stateDir ?? LIFE_STATE_DIR
  );
  if (!Number.isInteger(opts.maxCalls) || opts.maxCalls <= 0) {
    throw new Error("--max-calls must be a positive integer");
  }
  const jobs = opts.cases.flatMap((evalCase) =>
    (["json", "tools"] as const).map((arm) => ({
      arm,
      digest: caseDigestOf(arm, opts.systems[arm], opts.llm, evalCase),
      evalCase,
    }))
  );
  const done = loadCompletedResults(
    opts.outPath,
    new Set(jobs.map((j) => j.digest))
  );
  const pending = jobs.filter(
    (j) => !done.some((r) => r.digest === j.digest && r.arm === j.arm)
  );
  let callsUsed = 0;
  let stoppedEarly = false;

  for (const job of pending) {
    const remaining = opts.maxCalls - callsUsed;
    if (remaining <= 0) {
      stoppedEarly = true;
      break;
    }
    if (!opts.runners) {
      await spendGuard(opts.llm.engine);
    }
    const result = await runEvalCase({
      arm: job.arm,
      evalCase: job.evalCase,
      llm: opts.llm,
      maxCalls: remaining,
      maxTotalBytes: opts.maxTotalBytes,
      runners: opts.runners,
      system: opts.systems[job.arm],
    });
    callsUsed += result.calls;
    done.push(result);
    appendFileSync(opts.outPath, `${JSON.stringify(result)}\n`, {
      mode: 0o600,
    });
  }

  const priorMap: BlindEntry[] = existsSync(opts.blindMapPath)
    ? z
        .array(BlindEntrySchema)
        .parse(JSON.parse(readFileSync(opts.blindMapPath, "utf8")))
    : [];
  const { disagreements, mapping } = buildBlindDisagreements(done, priorMap);
  writeFileSync(opts.blindMapPath, `${JSON.stringify(mapping, null, 2)}\n`, {
    mode: 0o600,
  });

  return {
    callsUsed,
    disagreements,
    items: done,
    stoppedEarly,
    totals: summarizeArmResults(done),
  };
}

if (import.meta.main) {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: {
      "blind-map": { type: "string" },
      engine: { type: "string" },
      limit: { type: "string" },
      "max-calls": { type: "string" },
      one: { type: "string" },
      out: { type: "string" },
      prompt: { type: "string" },
    },
    usage:
      "Usage: bun scripts/evals/compare-observer-tools.ts [sample.json|fixtures-dir] --out <results.jsonl> --max-calls <N> [--blind-map <map.json>] [--limit <N>] [--one <id>] [--engine <engine>] [--prompt <prompt.md>]",
  });
  const target = positionals[0] ?? "scripts/evals/matter-fixtures";
  const outPath = values.out;
  const maxCallsRaw = values["max-calls"];
  if (outPath === undefined || maxCallsRaw === undefined) {
    throw new Error("--out and --max-calls are required (see --help)");
  }
  const maxCalls = Number(maxCallsRaw);
  if (!Number.isInteger(maxCalls) || maxCalls <= 0) {
    throw new Error("--max-calls must be a positive integer");
  }
  const blindMapPath = values["blind-map"] ?? `${outPath}.blind-map.json`;
  if (isInCheckout(outPath) || isInCheckout(blindMapPath)) {
    throw new Error(
      "--out and --blind-map must be paths outside the Life checkout"
    );
  }
  assertNotLiveDirs(OWNER_DATA_DIR, LIFE_STATE_DIR);

  const llm = llmFor(
    "main",
    values.engine === undefined ? undefined : Engine.parse(values.engine)
  );
  const basePrompt = promptTextOf(
    readFileSync(
      values.prompt ?? `prompts/${MATTER_OBSERVER_PROMPT}.md`,
      "utf8"
    )
  );
  const systems: Record<ExperimentArm, string> = {
    json: basePrompt,
    tools: toolsPromptOf(basePrompt),
  };
  let cases = loadEvalCases(target);
  if (values.one !== undefined) {
    cases = cases.filter((c) => c.id === values.one);
  }
  if (values.limit !== undefined) {
    const limit = Number(values.limit);
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error("--limit must be a positive integer");
    }
    cases = cases.slice(0, limit);
  }
  if (cases.length === 0) {
    throw new Error("no matching items or fixtures");
  }
  for (const c of cases) {
    if (c.sample) {
      cutAtArrival(c.sample);
    }
  }

  const report = await runComparison({
    blindMapPath,
    cases,
    llm,
    maxCalls,
    outPath,
    systems,
  });
  process.stdout.write(
    `${JSON.stringify(
      {
        blindMapPath,
        callsUsed: report.callsUsed,
        disagreements: report.disagreements,
        engine: `${llm.engine}/${llm.model}`,
        items: report.items.map((r) => ({
          arm: r.arm,
          calls: r.calls,
          error: r.error,
          id: r.id,
          reads: r.reads,
          refused: r.refused,
          score: r.score,
          seconds: r.seconds,
          tokens: r.tokens,
        })),
        stoppedEarly: report.stoppedEarly,
        totals: report.totals,
      },
      null,
      2
    )}\n`
  );
  process.exitCode =
    report.stoppedEarly || report.items.some((r) => r.error !== undefined)
      ? 1
      : 0;
}
