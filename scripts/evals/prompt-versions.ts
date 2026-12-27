// The prompt files' frozen record, `prompts/versions.json`: each version file's digest and its re-check, checked by
// `scripts/evals/prompt-versions.test.ts` and shown per prompt in docs/prompts.md.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { askOnce, llmFor } from "@life/server/src/models/llm";
import { missingFirstRouteKeyOf } from "@life/server/src/models/runtime-auth";
import { blockSplitter, parseBlock } from "@life/server/src/wire/answer-blocks";
import { z } from "zod";

import { parseScriptArgs } from "../shared/script-cli";
import { readStageSystem, STAGES } from "./stage-systems";
import type { StageCase, StageFixture } from "./stage-systems";

export { readStageSystem, STAGES } from "./stage-systems";
export type { StageCase, StageFixture } from "./stage-systems";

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
export const SUITES = Object.fromEntries(
  Object.entries(STAGES).map(([stage, fixture]) => [stage, fixture.suite])
);

/** A prompt file's stage: its name without `.vN.md`. */
const VERSIONED = /\.v\d+\.md$/;
export const stageOf = (file: string) => file.replace(VERSIONED, "");

/** Each prompt file's record: an edit is a new version file, never a change to a recorded one. */
export const readPromptVersions = (): Record<string, PromptVersion> =>
  JSON.parse(
    readFileSync(join(LIFE_CODE_DIR, "prompts", "versions.json"), "utf-8")
  );

const CaseCall = z
  .object({
    id: z.string(),
    input: z.unknown(),
    log: z
      .object({
        engine: z.string().min(1),
        // An API engine's router and the host that answered (`model.run`): a fallback shows here.
        host: z.string().optional(),
        input: z.number().nonnegative(),
        model: z.string().min(1),
        ok: z.literal(true),
        output: z.number().positive(),
        prompt: z.string(),
        router: z.string().optional(),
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
    routes: z.array(z.string()).optional(),
  })
  .strict();
export type CaseCall = z.infer<typeof CaseCall>;
export type LiveReceipt = z.infer<typeof Receipt>;
export const jsonDigest = (value: unknown) => sha256Hex(JSON.stringify(value));

const blockBodyIn = (text: string, kind: string): unknown => {
  let body: unknown;
  const splitter = blockSplitter({
    block: (f, isOpen) => {
      const read = isOpen || f.kind !== kind ? undefined : parseBlock(f);
      body = read && !("error" in read) ? read.body : body;
    },
    words: () => undefined,
  });
  splitter.push(text);
  splitter.end();
  return body;
};

/**
 * What a case asked, from the model's raw `text` too: a case that asks for his reply is about the reply, and one sent
 * as he gets it, outside the JSON the case wraps it in, is the same reply (its JSON is then only a block's own).
 */
export const outputOf = (
  item: StageCase,
  output: unknown,
  text: string
): unknown =>
  item.checks?.every((c) => c.path.split(".")[0] === "reply") === true &&
  text !== "" &&
  !(typeof output === "object" && output !== null && "reply" in output)
    ? { reply: text }
    : output;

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

/** Grade the named fabricated expectations; missing data cannot be an expected null. */
export function casePasses(fixture: StageCase, output: unknown): boolean {
  return (
    fixture.checks !== undefined &&
    fixture.checks.length > 0 &&
    fixture.checks.every((check) => {
      if (check.anyOf) {
        return check.anyOf.some((checks) =>
          casePasses({ ...fixture, checks }, output)
        );
      }
      let value = output;
      const parts = check.path.split(".");
      for (const [i, key] of parts.entries()) {
        // `*`: the next field of every item, flattened: a list for `equals`, comma-joined for the text checks.
        if (Array.isArray(value) && key === "*") {
          const field = parts[i + 1] ?? "";
          const all = value.flatMap((item: unknown): unknown[] => {
            if (
              typeof item === "object" &&
              item !== null &&
              Object.hasOwn(item, field)
            ) {
              const entry: unknown = new Map(Object.entries(item)).get(field);
              return Array.isArray(entry) ? entry : [entry];
            }
            return [];
          });
          value = Object.hasOwn(check, "equals") ? all : all.join(",");
          break;
        }
        // `reply.question`: what a reply's last block of that kind holds, only if Life can read it as his phone gets it.
        if (typeof value === "string") {
          value = blockBodyIn(value, key);
          continue;
        }
        // `action=open`: the list's first item with that value, for answers whose order carries no meaning.
        if (Array.isArray(value) && key.includes("=")) {
          const list: unknown[] = value;
          value = list.find(
            (v) =>
              typeof v === "object" &&
              v !== null &&
              Object.entries(v).some(([k, x]) => `${k}=${x}` === key)
          );
          continue;
        }
        if (
          value === null ||
          typeof value !== "object" ||
          !Object.hasOwn(value, key)
        ) {
          return check.not !== undefined;
        }
        value = (value as Record<string, unknown>)[key];
      }
      return (
        (value !== undefined || check.not !== undefined) &&
        (Object.hasOwn(check, "equals")
          ? JSON.stringify(value) === JSON.stringify(check.equals)
          : true) &&
        (check.not === undefined || value !== check.not) &&
        (check.oneOf?.includes(value) ?? true) &&
        (check.includes === undefined ||
          (typeof value === "string" && value.includes(check.includes))) &&
        (check.includesOneOf === undefined ||
          (typeof value === "string" &&
            check.includesOneOf.some((words) => value.includes(words)))) &&
        (check.excludes === undefined ||
          (typeof value === "string" &&
            !new RegExp(check.excludes, "iu").test(value)))
      );
    })
  );
}

const MODEL_STAGE_FIXTURES =
  "apps/server/src/test-data/model-stage-fixtures.json";
const SHARED_RECEIPT_CODE: readonly string[] = [];
// `llm.ts`, `prompt-parts.ts`, `owner-request-pages.ts`, and `agent-packet.ts` (kept on `agent-service-brief`) are
// omitted from the raw code digest: rendered system text is checked whole against every receipt's recorded systems
// (`renderedSystemProblemsOf`), so lint/format/quota edits stop invalidating all 26 stages while real prompt changes
// stale only the affected stage(s) (owner, 19–21 Dec 2026).
const ASK_NEED_PAGE_CODE = ["apps/server/src/memory/asks/needs.ts"] as const;
const OWNER_REQUEST_RULES_CODE = [
  ...ASK_NEED_PAGE_CODE,
  "apps/server/src/memory/owner-requests/request-submission.ts",
] as const;
const STAGE_RECEIPT_CODE: Record<string, readonly string[]> = {
  "agent-service-brief": [
    "apps/server/src/test-data/agent-prompt-context.json",
    "apps/server/src/agent-service/assignments/agent-packet.ts",
  ],
  "answer-first": ["apps/server/src/wire/answer-blocks.ts"],
  "ask-pages": [],
  "ask-push-page": [],
  "ask-visual-backfill": [],
  "draft-ask": [
    "apps/server/src/agent-service/main-session/main-session-prompt.ts",
  ],
  "first-turn": [
    "apps/server/src/test-data/agent-prompt-context.json",
    "apps/server/src/agent-service/assignments/first-turns.ts",
  ],
  "host-access": [],
  "main-session": ["apps/server/src/wire/answer-blocks.ts"],
  "main-session-carried": [
    "apps/server/src/agent-service/main-session/main-session-fresh.ts",
  ],
  "main-session-health": [
    "apps/server/src/agent-service/main-session/main-session-prompt.ts",
    "apps/server/src/agent-service/main-session/main-session-health.ts",
  ],
  "main-session-steer": [
    "apps/server/src/agent-service/main-session/main-session-prompt.ts",
  ],
  "matter-briefing": [],
  "owner-request-rules": OWNER_REQUEST_RULES_CODE,
  "owner-request-self-check": [
    "apps/server/src/memory/owner-requests/owner-request-preview.ts",
    ...OWNER_REQUEST_RULES_CODE,
  ],
  "person-now": [],
  "person-portrait": [],
  "reminder-judge": [
    "apps/server/src/agent-service/assignments/reminder-packet.ts",
  ],
  "send-guard-t3-refusal": [
    "apps/server/src/agent-service/runtimes/tool-guard.ts",
  ],
  "setup-interview": [
    "apps/server/src/agent-service/main-session/main-session-prompt.ts",
  ],
  "spending-stop": [
    "apps/server/src/test-data/agent-prompt-context.json",
    "apps/server/src/agent-service/owner-requests/spending-stop.ts",
  ],
  "spending-stop-waiting": [
    "apps/server/src/agent-service/owner-requests/spending-stop.ts",
  ],
};
const stageCodeOf = (stage: string): readonly string[] => {
  const direct = STAGE_RECEIPT_CODE[stage];
  if (direct) {
    return direct;
  }
  if (stage.startsWith("ask-")) {
    return ASK_NEED_PAGE_CODE;
  }
  if (stage.startsWith("event-")) {
    return ["apps/server/src/events/events.ts"];
  }
  return [];
};
const readCode = (file: string) =>
  readFileSync(join(LIFE_CODE_DIR, file), "utf-8");
const stageFixtureDigestOf = (
  stage: string,
  read: (file: string) => string
): string => {
  const raw = read(MODEL_STAGE_FIXTURES);
  try {
    const parsed = z.record(z.string(), z.unknown()).safeParse(JSON.parse(raw));
    if (parsed.success && Object.hasOwn(parsed.data, stage)) {
      return jsonDigest(parsed.data[stage]);
    }
  } catch {
    // Mock readers in unit tests may supply plain placeholder strings.
  }
  return sha256Hex(raw);
};
export const receiptCodeFilesOf = (stage: string): readonly string[] => [
  ...SHARED_RECEIPT_CODE,
  ...stageCodeOf(stage),
];
export const receiptCodeDigest = (stage: string, read = readCode): string =>
  jsonDigest([
    ...receiptCodeFilesOf(stage).map((file) => [file, sha256Hex(read(file))]),
    [MODEL_STAGE_FIXTURES, stageFixtureDigestOf(stage, read)],
  ]);

/** A replay can exercise this writer, but its mode is retained and refused by the frozen-version validator. */
function resultOf(
  file: string,
  text: string,
  calls: CaseCall[],
  fixture: StageFixture,
  mode: "live" | "replay",
  codeSha256 = receiptCodeDigest(stageOf(file))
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
    routes: routesUsedOf(calls),
  };
}

/** Every `router:host` the calls were answered on, sorted; undefined for an engine without routers. */
const routesUsedOf = (calls: CaseCall[]): string[] | undefined => {
  const used = [
    ...new Set(
      calls.flatMap(({ log }) =>
        (log.router ?? "") !== "" ? [`${log.router}:${log.host ?? ""}`] : []
      )
    ),
  ].toSorted((a, b) => a.localeCompare(b));
  return used.length > 0 ? used : undefined;
};

/**
 * Why a live case run would not reach the engine's first route: an API engine skips a router whose key is missing and
 * answers from the next, so cases would grade the fallback model.
 */
export const primaryRouteProblemOf = (
  llm: { engine: string; model: string },
  env: Record<string, string | undefined> = Bun.env
): string | undefined => {
  const missing = missingFirstRouteKeyOf(llm, env);
  if (!missing) {
    return undefined; // claude, codex, or the key is set
  }
  return `${llm.engine}'s first route (${missing.router}) needs ${missing.key}, which this process lacks, so calls would answer from a fallback host. Put it in this checkout's .env (a worktree has none) or export it, then run again.`;
};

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
      receipt.codeSha256 !== receiptCodeDigest(stageOf(file), read)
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
    if (calls.some((call) => portableSystemOf(call.system) !== call.system)) {
      return ["live receipt contains machine path"];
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
      ...((v.rechecked ?? "") !== "" ? [] : [`${file}: no rechecked`]),
      ...(fixture ? [] : [`${file}: stage has no named case fixture`]),
      ...(!historical && fixture
        ? receiptProblemsOf(file, text, v, fixture, read).map(
            (problem) => `${file}: ${problem}`
          )
        : []),
      ...(v.sha256 === sha256Hex(text)
        ? []
        : [`${file}: edited in place (make a new version file)`]),
      ...(suite !== undefined && !isThere(suite)
        ? [`${file}: suite ${suite} is no file`]
        : []),
      ...(suite !== undefined &&
      !historical &&
      v.rechecked?.startsWith("none") === true
        ? [`${file}: has a suite (${suite}) but re-checked none`]
        : []),
    ];
  }),
  ...Object.keys(versions)
    .filter((f) => !files.some((x) => x.file === f))
    .map((f) => `${f}: an entry with no file`),
];

const MD_END = /\.md$/;
/** The owner every live case is asked for (`bootstrapFabricatedPromptDir`, refused otherwise in `evaluateStage`). */
const CASE_OWNER = "Avery";
/** A temp, home or install path a rendered prompt names: the run's machine's, never the prompt's. */
const MACHINE_PATH =
  /\/(?:private\/)?(?:tmp|var|Users|home|opt|usr|root)\/[^\s`'")\]]+|(?<![\w/])[A-Za-z]:[\\/][^\s`'")\]]+/gu;
/** A rendered system with this machine's local paths made neutral, so a committed receipt carries none. */
export const portableSystemOf = (system: string) =>
  system.replace(MACHINE_PATH, "<path>");
/** A rendered system as comparable across machines: the owner's name and its machine's paths made neutral. */
const comparableSystemOf = (system: string, owner: string) =>
  portableSystemOf(system).replaceAll(owner, "{{owner}}");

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
    .array(CaseCall)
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
  const tokens = line.tokens as { input?: number; output?: number } | undefined;
  return {
    engine: llm.engine,
    ...(typeof line.router === "string" && {
      host: typeof line.host === "string" ? line.host : "",
      router: line.router,
    }),
    input: tokens?.input ?? 0,
    model: llm.model,
    ok: true as const,
    output: tokens?.output ?? 0,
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
  return transport ? call : CaseCall.parse(call);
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
      console.log(
        `${values.stage}: ${receipt.realCalls} live calls, ${receipt.outcomes.length} cases passed (${receipt.engine}/${receipt.model}${receipt.routes ? ` on ${receipt.routes.join(", ")}` : ""})`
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
