// The prompt files' frozen record, `prompts/versions.json`: each version file's digest and its re-check, checked by
// `scripts/evals/prompt-versions.test.ts` and shown per prompt in docs/prompts.md.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "@life/server/src/core/hash";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { askOnce, llmFor } from "@life/server/src/models/llm";
import { z } from "zod";
import context from "../../apps/server/src/test-data/agent-prompt-context.json" with {
  type: "json",
};
import stageData from "../../apps/server/src/test-data/model-stage-fixtures.json";
import { parseScriptArgs } from "../shared/script-cli";

/** A prompt file's frozen record in `prompts/versions.json`: its text's digest and the cases re-run when it was made
 * (or `none: <why>`). */
export interface PromptVersion {
  receipt?: string;
  rechecked?: string;
  sha256?: string;
}

/**
 * The script that runs a stage's cases, by stage (a prompt file's name without its version), so a new version of a stage
 * with cases cannot drop them: its re-check must name what they gave, never `none`.
 */
export interface StageCase {
  checks?: { path: string; equals?: unknown; includes?: string }[];
  id: string;
  input?: unknown;
}
export interface StageFixture {
  cases: StageCase[];
  composition: boolean;
  frozen: Record<string, string>;
  previousText?: string;
  suite: string;
}
/** The one stage, suite and case inventory, shared by replay and live evaluation. */
export const STAGES = stageData as Record<string, StageFixture>;
export const SUITES = Object.fromEntries(
  Object.entries(STAGES).map(([stage, fixture]) => [stage, fixture.suite])
);

/** A prompt file's stage: its name without `.vN.md`. */
const VERSIONED = /\.v\d+\.md$/;
export const stageOf = (file: string) => file.replace(VERSIONED, "");

/** Each prompt file's record: an edit is a new version file, never a change to a recorded one. */
export const readPromptVersions = (): Record<string, PromptVersion> =>
  JSON.parse(
    readFileSync(join(LIFE_CODE_DIR, "prompts", "versions.json"), "utf8")
  );

const CaseCall = z
  .object({
    id: z.string(),
    input: z.unknown(),
    log: z
      .object({
        engine: z.string().min(1),
        input: z.number().nonnegative(),
        model: z.string().min(1),
        ok: z.literal(true),
        output: z.number().positive(),
        prompt: z.string(),
        run: z.string(),
      })
      .strict(),
    output: z.unknown(),
    run: z.string(),
    system: z.string().min(1),
  })
  .strict();
const Receipt = z
  .object({
    codeSha256: z.string(),
    engine: z.string().min(1),
    file: z.string(),
    mode: z.literal("live"),
    model: z.string().min(1),
    outcomes: z.array(
      z
        .object({
          id: z.string(),
          inputSha256: z.string(),
          outputSha256: z.string(),
          passed: z.literal(true),
          systemSha256: z.string(),
        })
        .strict()
    ),
    outputs: z.string(),
    outputsSha256: z.string(),
    promptSha256: z.string(),
    realCalls: z.number().int().positive(),
  })
  .strict();
export type CaseCall = z.infer<typeof CaseCall>;
export type LiveReceipt = z.infer<typeof Receipt>;
export const jsonDigest = (value: unknown) => sha256Hex(JSON.stringify(value));

/** Grade the named fabricated expectations; missing data cannot be an expected null. */
export function casePasses(fixture: StageCase, output: unknown) {
  return (
    !!fixture.checks?.length &&
    fixture.checks.every((check) => {
      let value = output;
      for (const key of check.path.split(".")) {
        if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) {
          return false;
        }
        value = (value as Record<string, unknown>)[key];
      }
      return (
        (Object.hasOwn(check, "equals")
          ? JSON.stringify(value) === JSON.stringify(check.equals)
          : true) &&
        (check.includes === undefined ||
          (typeof value === "string" && value.includes(check.includes)))
      );
    })
  );
}

const RECEIPT_CODE = [
  "scripts/evals/prompt-versions.ts",
  "apps/server/src/test-data/agent-prompt-context.json",
  "apps/server/src/test-data/model-stage-fixtures.json",
  "apps/server/src/models/llm.ts",
  "apps/server/src/models/prompt-parts.ts",
  "apps/server/src/memory/owner-requests/request-submission.ts",
  "apps/server/src/memory/owner-requests/owner-request-pages.ts",
  "apps/server/src/memory/owner-requests/owner-request-preview.ts",
  "apps/server/src/agent-service/assignments/agent-packet.ts",
  "apps/server/src/agent-service/assignments/first-turns.ts",
  "apps/server/src/agent-service/assignments/role-agents.ts",
  "apps/server/src/agent-service/owner-requests/spending-stop.ts",
  "apps/server/src/wire/answer-blocks.ts",
  "apps/server/src/agent-service/main-session/main-session-prompt.ts",
  "apps/server/src/memory/asks/needs.ts",
  "apps/server/src/events/events.ts",
  "apps/server/src/agent-service/t3/life-work.ts",
];
const readCode = (file: string) =>
  readFileSync(join(LIFE_CODE_DIR, file), "utf8");
export const receiptCodeDigest = (read = readCode) =>
  jsonDigest(RECEIPT_CODE.map((file) => [file, sha256Hex(read(file))]));

/** A replay can exercise this writer, but its mode is retained and refused by the frozen-version validator. */
function resultOf(
  file: string,
  text: string,
  calls: CaseCall[],
  fixture: StageFixture,
  mode: "live" | "replay",
  codeSha256 = receiptCodeDigest()
) {
  if (calls.length !== fixture.cases.length || !calls.length) {
    throw new Error("incomplete case run");
  }
  const [first] = calls;
  if (!first) {
    throw new Error("no calls");
  }
  const outcomes = fixture.cases.map((item, i) => {
    const call = calls[i];
    if (
      !call ||
      item.id !== call.id ||
      jsonDigest(item.input) !== jsonDigest(call.input) ||
      !casePasses(item, call.output)
    ) {
      throw new Error(`failed case: ${item.id}`);
    }
    return {
      id: item.id,
      inputSha256: jsonDigest(call.input),
      outputSha256: jsonDigest(call.output),
      passed: true as const,
      systemSha256: sha256Hex(call.system),
    };
  });
  return {
    codeSha256,
    engine: first.log.engine,
    file,
    mode,
    model: first.log.model,
    outcomes,
    outputs: `prompts/rechecks/${stageOf(file)}.calls.json`,
    outputsSha256: jsonDigest(calls),
    promptSha256: sha256Hex(text),
    realCalls: mode === "live" ? calls.length : 0,
  };
}

export function receiptProblemsOf(
  file: string,
  text: string,
  version: PromptVersion,
  fixture: StageFixture,
  read = readCode
) {
  try {
    if (version.receipt !== `prompts/rechecks/${stageOf(file)}.json`) {
      return ["no live receipt"];
    }
    const receipt = Receipt.parse(JSON.parse(read(version.receipt)));
    if (receipt.outputs !== `prompts/rechecks/${stageOf(file)}.calls.json`) {
      return ["live outputs do not match"];
    }
    const calls = z.array(CaseCall).parse(JSON.parse(read(receipt.outputs)));
    if (
      receipt.file !== file ||
      receipt.promptSha256 !== sha256Hex(text) ||
      receipt.codeSha256 !== receiptCodeDigest(read)
    ) {
      return ["stale live receipt"];
    }
    if (
      receipt.outputs !== `prompts/rechecks/${stageOf(file)}.calls.json` ||
      receipt.outputsSha256 !== jsonDigest(calls)
    ) {
      return ["live outputs do not match"];
    }
    const expected = resultOf(
      file,
      text,
      calls,
      fixture,
      "live",
      receipt.codeSha256
    );
    if (JSON.stringify(receipt) !== JSON.stringify(Receipt.parse(expected))) {
      return ["live outcomes do not match"];
    }
    for (const call of calls) {
      if (
        call.log.engine !== receipt.engine ||
        call.log.model !== receipt.model ||
        call.log.run !== call.run ||
        !call.run.startsWith("prompt-case-") ||
        call.log.prompt !== file.replace(MD_END, "")
      ) {
        return ["live call log does not match"];
      }
    }
    if (new Set(calls.map((call) => call.run)).size !== calls.length) {
      return ["duplicate live call"];
    }
    return [];
  } catch {
    return ["invalid or failed live receipt"];
  }
}

/**
 * What is wrong with the record: a file with no entry or no re-check, a file edited in place, an entry with no file, a
 * stage whose suite is no script, or a stage with a suite that re-checked none.
 */
export const versionProblemsOf = (
  files: { file: string; text: string }[],
  versions: Record<string, PromptVersion>,
  isThere = (path: string) => existsSync(join(LIFE_CODE_DIR, path)),
  suites = SUITES,
  stages = STAGES,
  read = readCode
) => [
  ...files.flatMap(({ file, text }) => {
    const v = versions[file];
    const suite = suites[stageOf(file)];
    const fixture = stages[stageOf(file)];
    const historical = fixture?.frozen[file] === v?.sha256;
    if (!v) {
      return [`${file}: no entry in prompts/versions.json`];
    }
    return [
      ...(v.rechecked ? [] : [`${file}: no rechecked`]),
      ...(fixture ? [] : [`${file}: stage has no named case fixture`]),
      ...(!historical && fixture
        ? receiptProblemsOf(file, text, v, fixture, read).map(
            (problem) => `${file}: ${problem}`
          )
        : []),
      ...(v.sha256 === sha256Hex(text)
        ? []
        : [`${file}: edited in place (make a new version file)`]),
      ...(suite && !isThere(suite)
        ? [`${file}: suite ${suite} is no file`]
        : []),
      ...(suite && !historical && v.rechecked?.startsWith("none")
        ? [`${file}: has a suite (${suite}) but re-checked none`]
        : []),
    ];
  }),
  ...Object.keys(versions)
    .filter((f) => !files.some((x) => x.file === f))
    .map((f) => `${f}: an entry with no file`),
];

const MD_END = /\.md$/;
const SLOT = /\{\{(\w+)\}\}/g;
const readAssignmentMessage = async (
  stage: "first-turn" | "spending-stop"
): Promise<string> => {
  if (stage === "first-turn") {
    const { firstTurnOf } = await import(
      "@life/server/src/agent-service/assignments/first-turns"
    );
    return firstTurnOf(context.worker, {
      ...context.assignment,
      opened_by: "owner",
    });
  }

  const { spendingStopMessageOf } = await import(
    "@life/server/src/agent-service/owner-requests/spending-stop"
  );
  const { usd, stop, step } = context.spending;
  return spendingStopMessageOf(usd, stop, step).line;
};
const readAgentStageSystem = async (
  stage: string
): Promise<string | undefined> => {
  if (stage === "spending-stop-waiting") {
    const { spendingStopWaitingMessage } = await import(
      "@life/server/src/agent-service/owner-requests/spending-stop"
    );
    return spendingStopWaitingMessage();
  }
  if (stage === "caretaker-brief") {
    const { caretakerBriefOf } = await import(
      "@life/server/src/agent-service/assignments/role-agents"
    );
    return caretakerBriefOf({ core: "fixture-core", ui: "fixture-ui" });
  }
  if (
    stage === "desk-brief" ||
    stage === "answer-first" ||
    stage === "main-session"
  ) {
    const { readMainBrief, rulesOf } = await import(
      "@life/server/src/agent-service/assignments/agent-packet"
    );
    return stage === "desk-brief"
      ? rulesOf(context.worker, false)
      : readMainBrief();
  }
  if (stage === "first-turn" || stage === "spending-stop") {
    return readAssignmentMessage(stage);
  }
  return stage === "matter-words" || stage === "setup-interview"
    ? readSessionMessage(stage)
    : undefined;
};
const readSessionMessage = async (stage: string): Promise<string> => {
  const { messageOf, SETUP_INTERVIEW } = await import(
    "@life/server/src/agent-service/main-session/main-session-prompt"
  );
  const { openAgentServiceStore } = await import(
    "@life/server/src/agent-service/store/agent-service-writes"
  );
  const { LIFE_STATE_DIR } = await import("@life/server/src/core/paths");
  const db = openAgentServiceStore(join(LIFE_STATE_DIR, "prompt-cases.sqlite"));
  try {
    if (stage === "setup-interview") {
      return messageOf(db, {
        screen: { tab: SETUP_INTERVIEW },
        words: "Help me set up Life.",
      }).text;
    }
    return messageOf(db, {
      matter: "matter_example",
      words: "What should happen on this matter?",
    }).text;
  } finally {
    db.close();
  }
};

/** Render changed fragments through their real consumers; no model gets executable tools. */
export async function readStageSystem(stage: string, file: string) {
  const { briefText, promptText } = await import(
    "@life/server/src/models/prompt-parts"
  );
  if (stage === "life-work-opening") {
    const { lifeWorkOpeningOf } = await import(
      "@life/server/src/agent-service/t3/life-work"
    );
    return lifeWorkOpeningOf("lw_1234567890");
  }
  const agentText = await readAgentStageSystem(stage);
  if (agentText !== undefined) {
    return agentText;
  }
  if (
    stage === "decision-rules" ||
    stage === "ask-pages" ||
    stage.startsWith("ask-")
  ) {
    const { readAskPage } = await import(
      "@life/server/src/memory/owner-requests/owner-request-pages"
    );
    if (stage === "decision-rules") {
      return readAskPage("ask/decision") ?? "";
    }
    if (stage === "ask-pages") {
      return [readAskPage("ask/draft"), readAskPage("ask/options")].join(
        "\n\n"
      );
    }
    return readAskPage(`ask/${stage.slice(4, -5)}`) ?? "";
  }
  if (stage === "decision-self-check") {
    const { readOwnerRequestPreview } = await import(
      "@life/server/src/memory/owner-requests/owner-request-preview"
    );
    const { Ask } = await import(
      "@life/server/src/memory/owner-requests/request-submission"
    );
    return readOwnerRequestPreview(
      Ask.parse({
        ask: "Approve the appointment",
        context: "The appointment is available.",
        deadline: "2027-01-01T12:00:00Z",
        onSilence: null,
        options: [
          { id: "yes", label: "Book it" },
          { id: "no", label: "No" },
        ],
        question: "Book the appointment?",
        recommended: "yes",
        title: "Renew passport",
      }),
      undefined,
      "fabricated-preview"
    );
  }
  if (stage.startsWith("event-")) {
    // Evaluate the exact lazy description bytes, without eventTypes' unrelated live-account discovery.
    return briefText(file.replace(MD_END, ""));
  }
  if (!STAGES[stage]?.composition) {
    return promptText(file.replace(MD_END, ""));
  }
  // Unchanged standing texts replay their slots; changed ones require a production consumer above.
  if (stage !== "connector-instructions" && !STAGES[stage]?.frozen[file]) {
    throw new Error(`no production composition for ${stage}`);
  }
  const fills = Object.fromEntries(
    [...readCode(`prompts/${file}`).matchAll(SLOT)]
      .filter((match) => match[1] !== "owner")
      .map((match) => [match[1], `fabricated-${match[1]}`])
  );
  return briefText(file.replace(MD_END, ""), [], fills);
}

type ReplayTransport = (
  input: unknown,
  system: string,
  id: string
) => Promise<unknown>;
async function evaluateCase(
  stage: string,
  file: string,
  item: StageCase,
  transport?: ReplayTransport
) {
  const { randomUUID } = await import("node:crypto");
  const { LIFE_STATE_DIR } = await import("@life/server/src/core/paths");
  const { readsOf } = await import("@life/server/src/memory/runs/run");
  const { spendGuard } = await import("@life/server/src/host/outputs/spending");
  const { logDays, logEvents } = await import("@life/server/src/core/log");
  const llm = llmFor("main");
  if (!transport) {
    await spendGuard(llm.engine);
  }
  const system = await readStageSystem(stage, file);
  const run = `prompt-case-${randomUUID()}`;
  const dir = join(LIFE_STATE_DIR, "prompt-cases", run);
  const output = transport
    ? await transport(item.input, system, item.id)
    : await askOnce({
        dir,
        input: item.input,
        llm,
        prompt: file.replace(MD_END, ""),
        reads: readsOf([{ source: "memory", unit: item.id }]),
        run,
        system,
        timeoutMs: 120_000,
      });
  const days = transport ? [] : await logDays();
  const logs = days
    .flatMap((day) => logEvents(day, "model.run"))
    .filter((event) => event.run === run);
  if (!transport && (logs.length !== 1 || logs[0]?.ok !== true)) {
    throw new Error("no unique successful live call");
  }
  const [line] = logs;
  const tokens = line?.tokens as
    | { input?: number; output?: number }
    | undefined;
  if (!transport && (line?.engine !== llm.engine || line.model !== llm.model)) {
    throw new Error("live engine/model does not match");
  }
  const log = {
    engine: llm.engine,
    input: Number(tokens?.input ?? 0),
    model: llm.model,
    ok: true as const,
    output: Number(tokens?.output ?? 0),
    prompt: file.replace(MD_END, ""),
    run,
  };
  const call = { id: item.id, input: item.input, log, output, run, system };
  if (!casePasses(item, output)) {
    throw new Error(`failed case: ${item.id}; output kept in ${dir}`);
  }
  return transport ? call : CaseCall.parse(call);
}

/** Evaluate fabricated cases only; injecting a replay transport never produces live evidence. */
export async function evaluateStage(
  stage: string,
  transport?: ReplayTransport
) {
  const fixture = STAGES[stage];
  if (!fixture?.cases.every((item) => item.input && item.checks?.length)) {
    throw new Error(`${stage}: no live case contract`);
  }
  const { readdirSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { OWNER_DATA_DIR } = await import("@life/server/src/core/paths");
  const { isOwnLife } = await import("@life/server/src/core/platform");
  if (isOwnLife(OWNER_DATA_DIR)) {
    throw new Error("prompt cases require fabricated isolated data");
  }
  if (!existsSync(join(OWNER_DATA_DIR, "fabricated-prompt-cases.json"))) {
    throw new Error("missing fabricated-case marker");
  }
  const files = readdirSync(join(LIFE_CODE_DIR, "prompts")).filter(
    (candidate) => stageOf(candidate) === stage && VERSIONED.test(candidate)
  );
  if (files.length !== 1) {
    throw new Error(`${stage}: select exactly one version`);
  }
  const [file] = files;
  if (!file) {
    throw new Error("no prompt");
  }
  const calls: CaseCall[] = [];
  for (const item of fixture.cases) {
    // biome-ignore lint/performance/noAwaitInLoops: reserve and semantic failure stop the next bounded call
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
    z.array(CaseCall).parse(calls);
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

if (import.meta.main) {
  const { values } = parseScriptArgs({
    options: { "run-cases": { type: "boolean" }, stage: { type: "string" } },
    usage:
      "Usage: bun scripts/evals/prompt-versions.ts --run-cases --stage <stage>",
  });
  if (!(values["run-cases"] && values.stage)) {
    throw new Error(
      "use --run-cases --stage <stage>; checks never call a model"
    );
  }
  const receipt = await evaluateStage(values.stage);
  console.log(
    `${values.stage}: ${receipt.realCalls} live calls, ${receipt.outcomes.length} cases passed (${receipt.engine}/${receipt.model})`
  );
}
