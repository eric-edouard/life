// The prompt files' frozen record, `prompts/versions.json`: each version file's digest and its re-check, checked by
// `scripts/evals/prompt-versions.test.ts` and shown per prompt in docs/prompts.md.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { askOnce, llmFor } from "@life/server/src/models/llm";
import { z } from "zod";

import { parseScriptArgs } from "../shared/script-cli";
import type { CaseCall, PromptVersion } from "./prompt-versions-receipts";
import {
  CASE_OWNER,
  CaseCallSchema,
  casePasses,
  comparableSystemOf,
  MD_END,
  outputOf,
  portableSystemOf,
  primaryRouteProblemOf,
  readCode,
  resultOf,
  stageOf,
  VERSIONED,
} from "./prompt-versions-receipts";
import { readStageSystem, STAGES } from "./stage-systems";
import type { StageCase } from "./stage-systems";

export { readStageSystem, STAGES } from "./stage-systems";
export type { StageCase, StageFixture } from "./stage-systems";
export type {
  CaseCall,
  LiveReceipt,
  PromptVersion,
} from "./prompt-versions-receipts";
export {
  casePasses,
  jsonDigest,
  outputOf,
  portableSystemOf,
  primaryRouteProblemOf,
  readPromptVersions,
  receiptCodeDigest,
  receiptCodeFilesOf,
  receiptProblemsOf,
  stageOf,
  SUITES,
  versionProblemsOf,
} from "./prompt-versions-receipts";

/** The words the model sent in this run (`askOnce` keeps each route's answer beside its input). */
const sentTextIn = async (dir: string): Promise<string> => {
  const { readdirSync } = await import("node:fs");
  const kept = readdirSync(dir)
    .filter((f) => f.endsWith(".json") && f !== "input.json")
    .map((f): unknown => JSON.parse(readFileSync(join(dir, f), "utf-8")));
  const texts = kept.flatMap((k) =>
    typeof k === "object" &&
    k !== null &&
    "text" in k &&
    typeof k.text === "string"
      ? [k.text]
      : []
  );
  return texts.length === 1 ? (texts[0] ?? "") : "";
};

/**
 * The cases of a frozen version's live receipt whose recorded system today's code renders differently: the guard on what
 * composes a stage's prompt beside its code digest (a version pointer, a composed fragment). None for a historical text.
 */
export async function renderedSystemProblemsOf(
  file: string,
  version: PromptVersion,
  render: typeof readStageSystem = readStageSystem
): Promise<string[]> {
  const stage = stageOf(file);
  const fixture = STAGES[stage];
  if (
    !(fixture && (version.receipt ?? "") !== "") ||
    fixture.frozen[file] === version.sha256
  ) {
    return [];
  }
  const { readOwnerName } =
    await import("@life/server/src/models/prompt-parts");
  const calls = z
    .array(CaseCallSchema)
    .parse(JSON.parse(readCode(`prompts/rechecks/${stage}.calls.json`)));
  const changed = await Promise.all(
    calls.map(async (call) => {
      const item = fixture.cases.find((c) => c.id === call.id);
      const now = item && (await render(stage, file, item));
      return now !== undefined &&
        comparableSystemOf(now, readOwnerName()) ===
          comparableSystemOf(call.system, CASE_OWNER)
        ? []
        : [`${file}: stale live receipt (rendered system changed: ${call.id})`];
    })
  );
  return changed.flat();
}

type ReplayTransport = (
  input: unknown,
  system: string,
  id: string
) => Promise<unknown>;

async function buildCaseLog(
  run: string,
  file: string,
  llm: { engine: string; model: string },
  isReplay: boolean
) {
  const { logDays, logEvents } = await import("@life/server/src/core/log");
  const prompt = file.replace(MD_END, "");
  if (isReplay) {
    return {
      engine: llm.engine,
      input: 0,
      model: llm.model,
      ok: true as const,
      output: 0,
      prompt,
      run,
    };
  }
  const days = await logDays();
  const logs = days
    .flatMap((day) => logEvents(day, "model.run"))
    .filter((event) => event.run === run);
  const [line] = logs;
  if (logs.length !== 1 || line?.ok !== true) {
    throw new Error("no unique successful live call");
  }
  if (line.engine !== llm.engine || line.model !== llm.model) {
    throw new Error("live engine/model does not match");
  }
  const tokens = z
    .object({ input: z.number().optional(), output: z.number().optional() })
    .safeParse(line.tokens);
  return {
    engine: llm.engine,
    ...(typeof line.router === "string" && {
      host: typeof line.host === "string" ? line.host : "",
      router: line.router,
    }),
    input: tokens.success ? (tokens.data.input ?? 0) : 0,
    model: llm.model,
    ok: true as const,
    output: tokens.success ? (tokens.data.output ?? 0) : 0,
    prompt,
    run,
  };
}

async function evaluateCase(
  stage: string,
  file: string,
  item: StageCase,
  transport?: ReplayTransport
) {
  const { randomUUID } = await import("node:crypto");
  const { LIFE_STATE_DIR } = await import("@life/server/src/core/paths");
  const { readsOf } = await import("@life/server/src/memory/runs/run");
  const { spendGuard } = await import("@life/server/src/host/health/spending");
  const llm = llmFor(STAGES[stage]?.tier ?? "main");
  if (!transport) {
    await spendGuard(llm.engine);
  }
  const system = await readStageSystem(stage, file, item);
  const run = `prompt-case-${randomUUID()}`;
  const dir = join(LIFE_STATE_DIR, "prompt-cases", run);
  const output = transport
    ? await transport(item.input, system, item.id)
    : outputOf(
        item,
        await askOnce({
          dir,
          input: item.input,
          llm,
          prompt: file.replace(MD_END, ""),
          reads: readsOf([{ source: "memory", unit: item.id }]),
          run,
          system,
          timeoutMs: 120_000,
        }),
        await sentTextIn(dir)
      );
  const log = await buildCaseLog(run, file, llm, transport !== undefined);
  const call = {
    id: item.id,
    input: item.input,
    log,
    output,
    run,
    system: portableSystemOf(system),
  };
  if (!casePasses(item, output)) {
    throw new Error(`failed case: ${item.id}; output kept in ${dir}`);
  }
  return transport ? call : CaseCallSchema.parse(call);
}

/** A case a live run can grade: made-up input and at least one named expectation. */
const hasLiveContract = (item: StageCase) =>
  Boolean(item.input) && (item.checks?.length ?? 0) > 0;

/** What a case run stands on, checked before the first call: made-up data, one version of `stage`, a live route. */
async function readCaseRun(stage: string, transport?: ReplayTransport) {
  const fixture = STAGES[stage];
  if (fixture?.cases.every(hasLiveContract) !== true) {
    throw new Error(`${stage}: no live case contract`);
  }
  const { readdirSync } = await import("node:fs");
  const { OWNER_DATA_DIR } = await import("@life/server/src/core/paths");
  const { isOwnLife } = await import("@life/server/src/core/platform");
  if (isOwnLife(OWNER_DATA_DIR)) {
    throw new Error("prompt cases require fabricated isolated data");
  }
  if (!existsSync(join(OWNER_DATA_DIR, "fabricated-prompt-cases.json"))) {
    throw new Error("missing fabricated-case marker");
  }
  if (!transport) {
    const { readOwnerName } =
      await import("@life/server/src/models/prompt-parts");
    if (readOwnerName() !== "Avery") {
      throw new Error(
        "Live cases require Avery as the fabricated owner to match the scenarios."
      );
    }
  }
  const files = readdirSync(join(LIFE_CODE_DIR, "prompts")).filter(
    (candidate) => stageOf(candidate) === stage && VERSIONED.test(candidate)
  );
  if (files.length !== 1) {
    throw new Error(`${stage}: select exactly one version`);
  }
  const [file] = files;
  if (file === undefined) {
    throw new Error("no prompt");
  }
  const routeProblem = transport
    ? undefined
    : primaryRouteProblemOf(llmFor(fixture.tier ?? "main"));
  if (routeProblem !== undefined) {
    throw new Error(routeProblem);
  }
  return { file, fixture };
}

/** Only the cases `ids` of `stage`, each to its end (one failing stops no other). Writes no receipt: that takes every case. */
export async function evaluateNamedCases(
  stage: string,
  ids: readonly string[],
  transport?: ReplayTransport
): Promise<{ id: string; problem?: string }[]> {
  const { file, fixture } = await readCaseRun(stage, transport);
  const items = ids.map((id) => {
    const item = fixture.cases.find((c) => c.id === id);
    if (item === undefined) {
      throw new Error(`${stage}: no case ${id}`);
    }
    return item;
  });
  const results: { id: string; problem?: string }[] = [];
  for (const item of items) {
    try {
      await evaluateCase(stage, file, item, transport);
      results.push({ id: item.id });
    } catch (error) {
      results.push({
        id: item.id,
        problem: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}

/** Evaluate fabricated cases only; injecting a replay transport never produces live evidence. */
export async function evaluateStage(
  stage: string,
  transport?: ReplayTransport
) {
  const { file, fixture } = await readCaseRun(stage, transport);
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const calls: CaseCall[] = [];
  for (const item of fixture.cases) {
    calls.push(await evaluateCase(stage, file, item, transport));
  }
  const receipt = resultOf(
    file,
    readCode(`prompts/${file}`),
    calls,
    fixture,
    transport ? "replay" : "live"
  );
  if (!transport) {
    z.array(CaseCallSchema).parse(calls);
    mkdirSync(join(LIFE_CODE_DIR, "prompts/rechecks"), { recursive: true });
    writeFileSync(
      join(LIFE_CODE_DIR, receipt.outputs),
      `${JSON.stringify(calls, null, 2)}\n`
    );
    writeFileSync(
      join(LIFE_CODE_DIR, `prompts/rechecks/${stage}.json`),
      `${JSON.stringify(receipt, null, 2)}\n`
    );
  }
  return receipt;
}

/** Pure pre-execution summary of live calls for one or more stages (`--plan`, `--max-calls`). */
export const planStageCalls = (
  stageNames: readonly string[]
): {
  stages: { calls: number; stage: string }[];
  totalCalls: number;
} => {
  const expanded =
    stageNames.length === 1 && stageNames[0] === "all"
      ? Object.keys(STAGES).toSorted((a, b) => a.localeCompare(b))
      : [...new Set(stageNames)];
  const stages = expanded.map((stage) => {
    const fixture = STAGES[stage];
    if (fixture?.cases.every(hasLiveContract) !== true) {
      throw new Error(`${stage}: no live case contract`);
    }
    return { calls: fixture.cases.length, stage };
  });
  return {
    stages,
    totalCalls: stages.reduce((sum, item) => sum + item.calls, 0),
  };
};

/** Creates an isolated synthetic Avery data directory for live prompt case runs (never touches owner data). */
export const bootstrapFabricatedPromptDir = async (
  dir: string
): Promise<string> => {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { isOwnLife } = await import("@life/server/src/core/platform");
  if (isOwnLife(dir)) {
    throw new Error("refusing to bootstrap fabricated cases in owner data dir");
  }
  await mkdir(join(dir, "truth"), { recursive: true });
  await mkdir(join(dir, "memory"), { recursive: true });
  await Promise.all([
    writeFile(
      join(dir, "fabricated-prompt-cases.json"),
      `${JSON.stringify({ owner: "Avery", synthetic: true }, undefined, 2)}\n`
    ),
    writeFile(
      join(dir, "truth/me.md"),
      "# Avery\n\nFabricated owner profile for isolated prompt case verification.\n"
    ),
    writeFile(
      join(dir, "truth/people.yaml"),
      "schemaVersion: 1\npeople:\n  - id: me\n    name: Avery\n"
    ),
    writeFile(
      join(dir, "memory/zones.jsonl"),
      `${JSON.stringify({ from: "2026-01-01T00:00:00.000Z", schemaVersion: 1, tz: "Europe/Berlin" })}\n`
    ),
  ]);
  return dir;
};

if (import.meta.main) {
  const { values } = parseScriptArgs({
    options: {
      "bootstrap-fabricated": { type: "string" },
      case: { type: "string" },
      "max-calls": { type: "string" },
      plan: { type: "boolean" },
      "run-cases": { type: "boolean" },
      stage: { type: "string" },
    },
    usage:
      "Usage: bun scripts/evals/prompt-versions.ts [--plan --stage <stage|all>] [--bootstrap-fabricated <dir>] [--run-cases --stage <stage> [--case <id,id>] [--max-calls <n>]]",
  });
  if (
    values["bootstrap-fabricated"] !== undefined &&
    values["bootstrap-fabricated"] !== ""
  ) {
    const dir = await bootstrapFabricatedPromptDir(
      values["bootstrap-fabricated"]
    );
    process.stdout.write(`bootstrapped fabricated prompt-case dir: ${dir}\n`);
  } else if (values.plan === true) {
    const requested = (values.stage ?? "all")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const plan = planStageCalls(requested);
    for (const row of plan.stages) {
      process.stdout.write(`${row.stage}: ${row.calls} live calls\n`);
    }
    process.stdout.write(
      `total: ${plan.totalCalls} live calls across ${plan.stages.length} stage(s)\n`
    );
  } else {
    if (
      values["run-cases"] !== true ||
      values.stage === undefined ||
      values.stage === ""
    ) {
      throw new Error(
        "use --run-cases --stage <stage>, --plan, or --bootstrap-fabricated <dir>; checks never call a model"
      );
    }
    const plan = planStageCalls([values.stage]);
    const named = values.case?.split(",");
    const needed = named?.length ?? plan.totalCalls;
    if (values["max-calls"] !== undefined) {
      const cap = Number(values["max-calls"]);
      if (!Number.isSafeInteger(cap) || cap < 0) {
        throw new Error(`invalid --max-calls: ${values["max-calls"]}`);
      }
      if (needed > cap) {
        throw new Error(
          `${values.stage} needs ${needed} live calls, exceeding --max-calls ${cap}`
        );
      }
    }
    if (named === undefined) {
      const receipt = await evaluateStage(values.stage);
      process.stdout.write(
        `${values.stage}: ${receipt.realCalls} live calls, ${receipt.outcomes.length} cases passed (${receipt.engine}/${receipt.model}${receipt.routes ? ` on ${receipt.routes.join(", ")}` : ""})\n`
      );
    } else {
      const results = await evaluateNamedCases(values.stage, named);
      for (const r of results) {
        process.stdout.write(`${r.id}: ${r.problem ?? "passed"}\n`);
      }
      process.exitCode = results.some((r) => r.problem !== undefined) ? 1 : 0;
    }
  }
}
