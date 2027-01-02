// Prompt-version receipt schemas, case grading, code-digest calculation, and validation helpers.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { isObject } from "@life/server/src/core/settings";
import { missingFirstRouteKeyOf } from "@life/server/src/models/runtime-auth";
import { blockSplitter, parseBlock } from "@life/server/src/wire/answer-blocks";
import { z } from "zod";

import { STAGES } from "./stage-systems";
import type { StageCase, StageFixture } from "./stage-systems";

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
export const VERSIONED = /\.v\d+\.md$/;
export const MD_END = /\.md$/;
export const stageOf = (file: string) => file.replace(VERSIONED, "");

const PromptVersionSchema = z.object({
  receipt: z.string().optional(),
  rechecked: z.string().optional(),
  sha256: z.string().optional(),
});

/** Each prompt file's record: an edit is a new version file, never a change to a recorded one. */
export const readPromptVersions = (): Record<string, PromptVersion> =>
  z
    .record(z.string(), PromptVersionSchema)
    .parse(
      JSON.parse(
        readFileSync(join(LIFE_CODE_DIR, "prompts", "versions.json"), "utf-8")
      )
    );

export const CaseCallSchema = z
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

export const ReceiptSchema = z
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

export type CaseCall = z.infer<typeof CaseCallSchema>;
export type LiveReceipt = z.infer<typeof ReceiptSchema>;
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
        // `*`: the next field of every item: as they are for `equals`, flattened and comma-joined for the text checks.
        if (Array.isArray(value) && key === "*") {
          const field = parts[i + 1] ?? "";
          const all = value.flatMap((item: unknown): unknown[] => {
            if (
              typeof item === "object" &&
              item !== null &&
              Object.hasOwn(item, field)
            ) {
              return [new Map(Object.entries(item)).get(field)];
            }
            return [];
          });
          value = Object.hasOwn(check, "equals") ? all : all.flat().join(",");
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
        if (Array.isArray(value)) {
          if (key === "length") {
            value = value.length;
            continue;
          }
          if (!Object.hasOwn(value, key)) {
            return check.not !== undefined;
          }
          const list: unknown[] = value;
          value = list[Number(key)];
          continue;
        }
        if (!isObject(value) || !Object.hasOwn(value, key)) {
          return check.not !== undefined;
        }
        value = value[key];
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

export const readCode = (file: string) =>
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

/** A replay can exercise this writer, but its mode is retained and refused by the frozen-version validator. */
export function resultOf(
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

/** The owner every live case is asked for (`bootstrapFabricatedPromptDir`, refused otherwise in `evaluateStage`). */
export const CASE_OWNER = "Avery";
/** A temp, home or install path a rendered prompt names: the run's machine's, never the prompt's. */
const MACHINE_PATH =
  /\/(?:private\/)?(?:tmp|var|Users|home|opt|usr|root)\/[^\s`'")\]]+|(?<![\w/])[A-Za-z]:[\\/][^\s`'")\]]+/gu;
/** A rendered system with this machine's local paths made neutral, so a committed receipt carries none. */
export const portableSystemOf = (system: string) =>
  system.replace(MACHINE_PATH, "<path>");
/** A rendered system as comparable across machines: the owner's name and its machine's paths made neutral. */
export const comparableSystemOf = (system: string, owner: string) =>
  portableSystemOf(system).replaceAll(owner, "{{owner}}");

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
    const receipt = ReceiptSchema.parse(JSON.parse(read(version.receipt)));
    if (receipt.outputs !== `prompts/rechecks/${stageOf(file)}.calls.json`) {
      return ["live outputs do not match"];
    }
    const calls = z
      .array(CaseCallSchema)
      .parse(JSON.parse(read(receipt.outputs)));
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
    if (
      JSON.stringify(receipt) !== JSON.stringify(ReceiptSchema.parse(expected))
    ) {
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
