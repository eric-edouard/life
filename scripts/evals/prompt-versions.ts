// The prompt files' frozen record, `prompts/versions.json`: each version file's digest and its re-check, checked by
// `scripts/evals/prompt-versions.test.ts` and shown per prompt in docs/prompts.md.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { askOnce, llmFor } from "@life/server/src/models/llm";
import { missingFirstRouteKeyOf } from "@life/server/src/models/runtime-auth";
import { z } from "zod";

import context from "../../apps/server/src/test-data/agent-prompt-context.json" with { type: "json" };
import stageData from "../../apps/server/src/test-data/model-stage-fixtures.json" with { type: "json" };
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
  ownLife?: boolean;
  preview?: {
    ask: string;
    context: string;
    question: string;
    title: string;
    yes: string;
  };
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

const MODEL_STAGE_FIXTURES =
  "apps/server/src/test-data/model-stage-fixtures.json";
const SHARED_RECEIPT_CODE = [
  "apps/server/src/models/llm.ts",
  "apps/server/src/models/prompt-parts.ts",
] as const;
// `owner-request-pages.ts` (the owner-request prompts' version pointers and their composition) is in no code digest,
// and `agent-packet.ts` is omitted from `main-session` and `answer-first` (kept on `agent-service-brief`, whose input
// packet it builds): what they render is checked whole against each receipt's recorded systems
// (`renderedSystemProblemsOf`), so an edit stales only the stages whose rendered prompt it changes (the owner's choices
// of 19 Dec 2026 and 20 Dec 2026).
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
  "first-turn": [
    "apps/server/src/test-data/agent-prompt-context.json",
    "apps/server/src/agent-service/assignments/first-turns.ts",
  ],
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
  "owner-request-rules": OWNER_REQUEST_RULES_CODE,
  "owner-request-self-check": [
    "apps/server/src/memory/owner-requests/owner-request-preview.ts",
    ...OWNER_REQUEST_RULES_CODE,
  ],
  "send-guard-t3-refusal": [
    "apps/server/src/agent-service/runtimes/send-guard.ts",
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
        log.router ? [`${log.router}:${log.host ?? ""}`] : []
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
    !(fixture && version.receipt) ||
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
      const now = item && String(await render(stage, file, item));
      return now !== undefined &&
        comparableSystemOf(now, readOwnerName()) ===
          comparableSystemOf(call.system, CASE_OWNER)
        ? []
        : [`${file}: stale live receipt (rendered system changed: ${call.id})`];
    })
  );
  return changed.flat();
}
const SLOT = /\{\{(\w+)\}\}/g;
const readAssignmentMessage = async (
  stage: "first-turn" | "spending-stop"
): Promise<string> => {
  if (stage === "first-turn") {
    const { firstTurnOf } =
      await import("@life/server/src/agent-service/assignments/first-turns");
    return firstTurnOf({
      ...context.assignment,
      opened_by: "owner",
    });
  }

  const { spendingStopMessageOf } =
    await import("@life/server/src/agent-service/owner-requests/spending-stop");
  const { usd, stop, step } = context.spending;
  return spendingStopMessageOf(usd, stop, step).line;
};
const readAgentStageSystem = async (
  stage: string,
  item: StageCase
): Promise<string | undefined> => {
  if (stage === "send-guard-t3-refusal") {
    const { sendRefusalOf } =
      await import("@life/server/src/agent-service/runtimes/send-guard");
    const { readOwnerName } =
      await import("@life/server/src/models/prompt-parts");
    return (
      sendRefusalOf(
        { tool_input: {}, tool_name: "mcp__t3-code__t3_thread_launch" },
        { ownAddresses: [], owner: readOwnerName() }
      ) ?? ""
    );
  }
  if (stage === "spending-stop-waiting") {
    const { spendingStopWaitingMessage } =
      await import("@life/server/src/agent-service/owner-requests/spending-stop");
    return spendingStopWaitingMessage();
  }
  if (
    stage === "agent-service-brief" ||
    stage === "answer-first" ||
    stage === "main-session"
  ) {
    const { readMainBrief, rulesOf } =
      await import("@life/server/src/agent-service/assignments/agent-packet");
    return stage === "agent-service-brief"
      ? rulesOf(context.worker, item.ownLife ?? false)
      : readMainBrief();
  }
  if (stage === "first-turn" || stage === "spending-stop") {
    return readAssignmentMessage(stage);
  }
  return SESSION_STAGES.has(stage)
    ? readSessionMessage(stage, item)
    : undefined;
};
const SESSION_STAGES = new Set([
  "main-session-carried",
  "main-session-health",
  "main-session-steer",
  "setup-interview",
]);
/** A fabricated talk before a fresh session: a correction, an approval already used, then unrelated asks. */
const TALK: readonly (readonly [string, string])[] = [
  ["Compare the Alder and Birch offers by Monday.", "I started on both."],
  ["The deadline is Friday, not Monday.", "Noted."],
  ["Yes, send Alder that note.", "Sent as shown."],
  ["What is the capital of Norway?", "Oslo."],
  ["Remind me what a kilowatt is.", "A thousand watts."],
  ["Thanks, that helps.", "Any time."],
];
const readSessionMessage = async (
  stage: string,
  item: StageCase
): Promise<string> => {
  const { healthLinesOf, messageOf, SETUP_INTERVIEW, steeredOf } =
    await import("@life/server/src/agent-service/main-session/main-session-prompt");
  if (stage === "main-session-health") {
    const phone = item.id === "main-session-health-phone";
    return healthLinesOf({
      update: {
        current: "1.1.0",
        target: "1.2.0",
        platform: phone ? "mac" : "windows",
        confirmOn: phone ? "phone" : "computer",
      },
      networks: [{ source: "telegram", state: "down", reads: true }],
      signIn: ["Codex"],
    }).join("\n");
  }
  const { carriedOf } =
    await import("@life/server/src/agent-service/main-session/main-session-fresh");
  const { answerEntry, openEntry } =
    await import("@life/server/src/agent-service/main-session/thread-entries");
  const { openAgentServiceStore } =
    await import("@life/server/src/agent-service/store/agent-service-writes");
  const { LIFE_STATE_DIR } = await import("@life/server/src/core/paths");
  const db = openAgentServiceStore(
    stage === "setup-interview"
      ? join(LIFE_STATE_DIR, "prompt-cases.sqlite")
      : ":memory:"
  );
  try {
    if (stage === "main-session-steer") {
      const { steered } = z.object({ steered: z.string() }).parse(item.input);
      openEntry(db, { words: TALK[0]?.[0] ?? "" });
      const entry = openEntry(db, { words: steered });
      return steeredOf(db, { words: steered }, entry).text;
    }
    if (stage === "main-session-carried") {
      for (const [words, text] of TALK) {
        answerEntry(db, openEntry(db, { words }), { refs: [], text });
      }
      return carriedOf(db, TALK.length + 1);
    }
    return messageOf(db, {
      screen: { tab: SETUP_INTERVIEW },
      words: "Help me set up Life.",
    }).text;
  } finally {
    db.close();
  }
};

/** Render changed fragments through their real consumers; no model gets executable tools. */
export async function readStageSystem(
  stage: string,
  file: string,
  item: StageCase
) {
  const { briefText, promptText } =
    await import("@life/server/src/models/prompt-parts");
  const agentText = await readAgentStageSystem(stage, item);
  if (agentText !== undefined) {
    return agentText;
  }
  if (
    stage === "owner-request-rules" ||
    stage === "ask-pages" ||
    stage.startsWith("ask-")
  ) {
    const { readAskPage } =
      await import("@life/server/src/memory/owner-requests/owner-request-pages");
    if (stage === "owner-request-rules") {
      return readAskPage("ask/owner_request") ?? "";
    }
    if (stage === "ask-pages") {
      return [readAskPage("ask/draft"), readAskPage("ask/options")].join(
        "\n\n"
      );
    }
    return readAskPage(`ask/${stage.slice(4, -5).replaceAll("-", "")}`) ?? "";
  }
  if (stage === "owner-request-self-check") {
    const { requestShownOf } =
      await import("@life/server/src/memory/owner-requests/owner-request-preview");
    const { OWNER_REQUEST_SELF_CHECK } =
      await import("@life/server/src/memory/owner-requests/owner-request-pages");
    const { readOwnerName } =
      await import("@life/server/src/models/prompt-parts");
    const { Ask } =
      await import("@life/server/src/memory/owner-requests/request-submission");
    if (!item.preview) {
      throw new Error(`Missing preview for ${item.id}`);
    }
    const { yes, ...preview } = item.preview;
    return [
      requestShownOf(
        Ask.parse({
          ...preview,
          deadline: "2027-01-01T12:00:00Z",
          onSilence: null,
          options: [
            { id: "yes", label: yes },
            { id: "no", label: "No" },
          ],
          recommended: "yes",
        }),
        undefined
      ),
      OWNER_REQUEST_SELF_CHECK.replaceAll("{{owner}}", readOwnerName()),
    ].join("\n");
  }
  if (stage.startsWith("event-")) {
    // Evaluate the event brief, without eventTypes' unrelated live-account discovery.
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
  const { spendGuard } = await import("@life/server/src/host/status/spending");
  const { logDays, logEvents } = await import("@life/server/src/core/log");
  const llm = llmFor("main");
  if (!transport) {
    await spendGuard(llm.engine);
  }
  const system = await readStageSystem(stage, file, item);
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
    ...(typeof line?.router === "string" && {
      host: typeof line.host === "string" ? line.host : "",
      router: line.router,
    }),
    input: Number(tokens?.input ?? 0),
    model: llm.model,
    ok: true as const,
    output: Number(tokens?.output ?? 0),
    prompt: file.replace(MD_END, ""),
    run,
  };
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
  if (!file) {
    throw new Error("no prompt");
  }
  const routeProblem = transport
    ? undefined
    : primaryRouteProblemOf(llmFor("main"));
  if (routeProblem) {
    throw new Error(routeProblem);
  }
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
    if (!fixture?.cases.every((item) => item.input && item.checks?.length)) {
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
      "max-calls": { type: "string" },
      plan: { type: "boolean" },
      "run-cases": { type: "boolean" },
      stage: { type: "string" },
    },
    usage:
      "Usage: bun scripts/evals/prompt-versions.ts [--plan --stage <stage|all>] [--bootstrap-fabricated <dir>] [--run-cases --stage <stage> [--max-calls <n>]]",
  });
  if (values["bootstrap-fabricated"]) {
    const dir = await bootstrapFabricatedPromptDir(
      values["bootstrap-fabricated"]
    );
    process.stdout.write(`bootstrapped fabricated prompt-case dir: ${dir}\n`);
  } else if (values.plan) {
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
    if (!(values["run-cases"] && values.stage)) {
      throw new Error(
        "use --run-cases --stage <stage>, --plan, or --bootstrap-fabricated <dir>; checks never call a model"
      );
    }
    const plan = planStageCalls([values.stage]);
    if (values["max-calls"] !== undefined) {
      const cap = Number(values["max-calls"]);
      if (!Number.isSafeInteger(cap) || cap < 0) {
        throw new Error(`invalid --max-calls: ${values["max-calls"]}`);
      }
      if (plan.totalCalls > cap) {
        throw new Error(
          `${values.stage} needs ${plan.totalCalls} live calls, exceeding --max-calls ${cap}`
        );
      }
    }
    const receipt = await evaluateStage(values.stage);
    console.log(
      `${values.stage}: ${receipt.realCalls} live calls, ${receipt.outcomes.length} cases passed (${receipt.engine}/${receipt.model}${receipt.routes ? ` on ${receipt.routes.join(", ")}` : ""})`
    );
  }
}
