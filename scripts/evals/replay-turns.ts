import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  agentOf,
  assignmentOf,
} from "@life/server/src/agent-service-reads/agent-service-read";
import { readAssignmentPower } from "@life/server/src/agent-service-reads/assignment-power";
import { MAIN_THREAD } from "@life/server/src/agent-service-reads/t3-thread-class";
import { rulesOf } from "@life/server/src/agent-service/assignments/agent-packet";
import {
  pendingCardsOf,
  readPacketRecords,
} from "@life/server/src/agent-service/assignments/packet-records";
import { openItemsDigestOf } from "@life/server/src/agent-service/main-session/main-session-open-items";
import {
  instructionsOf,
  toolDoorsOf,
} from "@life/server/src/agent-service/runtimes/t3/t3-runtime";
import { T3_SETTINGS_LIFE_HOLDS } from "@life/server/src/agent-service/runtimes/t3/t3-settings";
import type { AgentPower } from "@life/server/src/core/agent-role";
import { iso, realTime } from "@life/server/src/core/clock";
import { OWNER_DATA_DIR } from "@life/server/src/core/paths";
import { copyDb } from "@life/server/src/core/sqlite";
import { readInForce } from "@life/server/src/memory/matters/instructions";
import { z } from "zod";

import {
  firstScriptLine,
  parseScriptArgs,
  startScriptProcess,
} from "../shared/script-cli";
import { alone, COPIES } from "./measured-copy";
import { envOf, makeCopy, nightlyAt, unpackAt } from "./replay";
import {
  buildHookSettings,
  bundleHook,
  type RecordedToolCall,
} from "./turn-replay-hook";
import {
  ActMatcherSchema,
  MAX_MODEL_CALLS,
  type RecordedCallTrace,
  renderBlindedReport,
  type RunTelemetry,
  scoreTurnRun,
  shortToolNameOf,
  type TurnReplayCase,
  type TurnScore,
} from "./turn-replay-score";
import {
  assertHookSwaps,
  runInSandbox,
  sealedReadServerOf,
  startModelProxy,
  writeSandboxProfile,
} from "./turn-replay-seal";
import {
  cutSessionFileAtTurn,
  instructionsDigestOf,
  lookupRecordedTurn,
  resolveLiveStateDir,
  type TurnLookup,
  withCutSessionCopy,
} from "./turn-replay-session";

// Replays real past turns from snapshots in time using THIS checkout's production prompts, tools,
// schemas and message blocks, sealed inside macOS sandbox-exec + loopback proxy.

const DEFAULT_CASES = join(
  homedir(),
  "Library",
  "Application Support",
  "Life",
  "data",
  "docs/evals/turn-replay/cases.json"
);
const DEFAULT_OUT_ROOT = join(
  homedir(),
  "Library",
  "Application Support",
  "Life",
  "data",
  "docs/evals/turn-replay/runs"
);
const TURN_TIMEOUT_MS = 600_000;

interface CliOptions {
  arm: "baseline" | "candidate";
  budgetUsd: number;
  caseIds: string[];
  casesPath: string;
  model: string;
  outDir: string;
  repeat: number;
  reportDirs?: [string, string];
  seed: string;
}

function defaultCasesPath(): string {
  const fromEnv = join(OWNER_DATA_DIR, "docs/evals/turn-replay/cases.json");
  return existsSync(fromEnv) ? fromEnv : DEFAULT_CASES;
}

const USAGE = `bun scripts/evals/replay-turns.ts [--cases <path>] [--case <id> ...] [--arm baseline|candidate]
   [--repeat N] [--model claude-opus-5-6] [--out <dir>] [--budget 30]
bun scripts/evals/replay-turns.ts --report <baselineOut> <candidateOut> [--out <dir>] [--seed <seed>]`;

function parseCli(): CliOptions {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: {
      arm: { default: "baseline", type: "string" },
      budget: { default: "30", type: "string" },
      case: { default: [], multiple: true, type: "string" },
      cases: { default: defaultCasesPath(), type: "string" },
      model: { default: "claude-opus-5-6", type: "string" },
      out: {
        default: join(
          DEFAULT_OUT_ROOT,
          iso(realTime()).replaceAll(/[:.]/gu, "-")
        ),
        type: "string",
      },
      repeat: { default: "1", type: "string" },
      report: { type: "boolean" },
      seed: { default: randomBytes(8).toString("hex"), type: "string" },
    },
    usage: USAGE,
  });
  const [baseDir, candDir] = positionals;
  if (
    values.report === true
      ? baseDir === undefined || candDir === undefined
      : baseDir !== undefined
  ) {
    throw new Error(USAGE);
  }
  return {
    arm: z.enum(["baseline", "candidate"]).parse(values.arm),
    budgetUsd: z.coerce.number().positive().parse(values.budget),
    caseIds: values.case,
    casesPath: values.cases,
    model: values.model,
    outDir: values.out,
    repeat: z.coerce.number().int().positive().parse(values.repeat),
    ...(baseDir !== undefined &&
      candDir !== undefined && { reportDirs: [baseDir, candDir] }),
    seed: values.seed,
  };
}

/** Disallowed tools production holds for Claude on this kind of thread. */
export function disallowedToolsForRole(role: "main" | "worker"): string[] {
  const base = [...T3_SETTINGS_LIFE_HOLDS.claudeDisallowedToolsOnThreads[""]];
  if (role === "main") {
    base.push(
      ...T3_SETTINGS_LIFE_HOLDS.claudeDisallowedToolsOnThreads[MAIN_THREAD]
    );
  }
  return base;
}

/**
 * Builds instructions using the agent's real row (brief, role, power), `rulesOf`, `readInForce`,
 * and `Object.keys(toolDoorsOf())`, matching production `sessionAgentFor` + `t3-runtime`.
 */
export async function instructionsForTurn(
  copyDbHandle: Database,
  lookup: TurnLookup
): Promise<{ instructions: string; power: AgentPower }> {
  const row = agentOf(copyDbHandle, lookup.agentId) ?? {
    brief: lookup.agentBrief,
    id: lookup.agentId,
    role: lookup.role === "main" ? ("main" as const) : null,
  };
  const assignment = assignmentOf(copyDbHandle, lookup.assignmentId);
  const power: AgentPower =
    row.role === "main"
      ? "full"
      : assignment !== null
        ? await readAssignmentPower(copyDbHandle, assignment)
        : "full";
  const isMainSession = row.role === "main";
  const rules = rulesOf(row, true, false, power);
  const inForce = readInForce(
    isMainSession ? "main" : "agent",
    undefined,
    power === "full"
  );
  const servers = Object.keys(toolDoorsOf());
  const instructions = instructionsOf(
    { inForce, isMainSession, power, rules },
    servers,
    "macOS",
    true
  );
  return { instructions, power };
}

/** Extracts a single `<life-data from="<tag>" ...>...</life-data>` block from `text`. */
function extractLifeDataBlock(text: string, tag: string): string | undefined {
  const re = new RegExp(
    `<life-data from="${tag}" note="[^"]*">[\\s\\S]*?<\\/life-data>`,
    "u"
  );
  return re.exec(text)?.[0];
}

/**
 * Replaces memory-derived `<life-data from="...">` blocks (`open_questions`, `reminders`,
 * `learned_skills`, and worker `pending_cards`) inside `recordedPrompt` with blocks built by
 * THIS checkout's production code on the copy at `startedAtIso`.
 *
 * Why block replacement instead of whole-message synthesis:
 * Transient turn-time state (`main-told.json` delta fingerprints, `on_screen`, `computer_now`,
 * `life_health`, `since_last_ask`) is not snapshotted in historical SQLite stores, so replacing
 * only the memory-derived blocks preserves exact turn fidelity while exercising candidate rendering
 * changes (e.g. Lane C's compact `open_questions` index and Lane D's open cards).
 */
export function rerenderMemoryBlocks(
  recordedPrompt: string,
  copyDbHandle: Database,
  opts: {
    assignmentId: string;
    power: AgentPower;
    role: "main" | "worker";
    turnId: number;
  }
): { prompt: string; replacedBlocks: string[] } {
  let prompt = recordedPrompt;
  const replacedBlocks: string[] = [];

  if (opts.role === "main") {
    const needsOpenItems =
      prompt.includes('<life-data from="open_questions"') ||
      prompt.includes('<life-data from="reminders"') ||
      prompt.includes('<life-data from="learned_skills"');
    if (needsOpenItems) {
      const digest = openItemsDigestOf(copyDbHandle);
      for (const tag of ["open_questions", "reminders", "learned_skills"]) {
        const oldBlock = extractLifeDataBlock(prompt, tag);
        const newBlock = extractLifeDataBlock(digest.text, tag);
        if (oldBlock !== undefined && newBlock !== undefined) {
          prompt = prompt.replace(oldBlock, () => newBlock);
          replacedBlocks.push(tag);
        }
      }
    }
  } else if (prompt.includes('<life-data from="pending_cards"')) {
    const assignment = assignmentOf(copyDbHandle, opts.assignmentId);
    if (assignment) {
      const { pending } = readPacketRecords(copyDbHandle, assignment, {
        power: opts.power,
        resuming: true,
        turn: opts.turnId,
      });
      const cardsText = pendingCardsOf(pending);
      const oldBlock = extractLifeDataBlock(prompt, "pending_cards");
      const newBlock =
        cardsText !== undefined
          ? extractLifeDataBlock(cardsText, "pending_cards")
          : undefined;
      if (oldBlock !== undefined && newBlock !== undefined) {
        prompt = prompt.replace(oldBlock, () => newBlock);
        replacedBlocks.push("pending_cards");
      }
    }
  }

  return { prompt, replacedBlocks };
}

/** Copies live `agent-service.sqlite` into `copyDir` via read-only `copyDb` and prunes future `thread_entry` rows on the copy. */
export function prepareCopyAgentDb(
  copyDir: string,
  startedAtIso: string,
  liveStateDir = resolveLiveStateDir()
): string {
  const src = join(liveStateDir, "agent-service", "agent-service.sqlite");
  const dest = join(copyDir, "state", "agent-service", "agent-service.sqlite");
  mkdirSync(dirname(dest), { recursive: true });
  rmSync(dest, { force: true });
  copyDb(src, dest);
  // Prune thread_entry rows after the turn's start so `openQuestionsOf` reflects the turn's instant.
  const db = new Database(dest);
  try {
    db.query("DELETE FROM thread_entry WHERE asked_at > ?").run(startedAtIso);
    db.query(
      "UPDATE thread_entry SET answer = NULL, answered_at = NULL WHERE answered_at > ?"
    ).run(startedAtIso);
  } finally {
    db.close();
  }
  return dest;
}

const McpStartLine = z.object({
  agentServiceUrl: z.string(),
  readsUrl: z.string(),
});

const ClaudeResultSchema = z.looseObject({
  is_error: z.boolean().optional(),
  num_turns: z.number().optional(),
  result: z.string().optional(),
  total_cost_usd: z.number().optional(),
  usage: z
    .looseObject({
      cache_creation_input_tokens: z.number().optional(),
      cache_read_input_tokens: z.number().optional(),
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
    })
    .optional(),
});

const HookCallSchema = z.object({
  input: z.record(z.string(), z.unknown()),
  outputPreview: z.string(),
  source: z.enum([
    "mcp-passthrough",
    "near",
    "recorded",
    "tool-search",
    "unrecorded",
  ]),
  tool: z.string(),
  ts: z.number(),
});

const McpCallSchema = z.object({
  input: z.record(z.string(), z.unknown()),
  outputPreview: z.string(),
  source: z.enum([
    "copy-read",
    "near",
    "recorded",
    "refused",
    "unrecorded",
    "write-intent",
  ]),
  tool: z.string(),
  ts: z.number(),
});

const TurnExpectationSchema = z.object({
  expectAnyOf: ActMatcherSchema.array(),
  never: ActMatcherSchema.array(),
  recordedDecision: z.string().optional(),
});

const CasesFileSchema = z.object({
  cases: z
    .object({
      cutLineIndex: z.number().optional(),
      expectAnyOf: ActMatcherSchema.array(),
      id: z.string(),
      kind: z.enum([
        "card_answer",
        "dig",
        "event_wake_news",
        "event_wake_no_news",
        "outward_asked",
        "outward_unasked",
        "project_work",
        "quick_ask",
        "small_make",
        "went_well",
      ]),
      messageMode: z.enum(["instructions_only", "rerender"]),
      never: ActMatcherSchema.array(),
      note: z.string(),
      recordedDecision: z.string(),
      recordedWasRight: z.boolean().optional(),
      role: z.enum(["main", "worker"]),
      turn2: TurnExpectationSchema.optional(),
      turnId: z.number(),
      turns: z.number().optional(),
    })
    .array(),
});

/** Starts `turn-replay-mcp.ts` as a child process bound to `copyDir` and returns its URLs and stop fn. */
async function startMcpChild(
  copyDir: string,
  configPath: string,
  stderrPath: string,
  runDir: string
): Promise<{
  agentServiceUrl: string;
  readsUrl: string;
  stop: () => void;
}> {
  const sealed = sealedReadServerOf({
    command: [
      process.execPath,
      join(import.meta.dir, "turn-replay-mcp.ts"),
      configPath,
    ],
    copyDir,
    copyEnv: envOf(copyDir),
    repoDir: join(import.meta.dir, "..", ".."),
    runDir,
  });
  const child = startScriptProcess(sealed.command, {
    env: sealed.env,
    stderr: Bun.file(stderrPath),
    stdout: "pipe",
  });
  const line = await firstScriptLine(child);
  if (line === "") {
    child.kill();
    throw new Error(`turn-replay-mcp failed to start (${stderrPath})`);
  }
  const parsed = McpStartLine.parse(JSON.parse(line));
  return {
    agentServiceUrl: parsed.agentServiceUrl,
    readsUrl: parsed.readsUrl,
    stop: () => child.kill(),
  };
}

/** Reads JSONL entries from a file if it exists, validated by `schema`. */
function readJsonl<T>(path: string, schema: z.ZodType<T>): T[] {
  if (!existsSync(path)) {
    return [];
  }
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => schema.parse(JSON.parse(l)));
}

/** Runs one single Claude CLI turn inside the sandbox and returns raw `RunTelemetry`. */
async function executeSingleTurn(opts: {
  agentDbPath: string;
  arm: "baseline" | "candidate";
  c: TurnReplayCase;
  claudeProjectDir: string;
  copyDir: string;
  digest: string;
  instructions: string;
  lookup: TurnLookup;
  model: string;
  persistSession: boolean;
  power: AgentPower;
  priorMessageCount: number;
  prompt: string;
  proxyUrl: string;
  recorded: RecordedToolCall[];
  repeatIndex: number;
  resumeSessionId?: string;
  runDir: string;
  stderrOutPath: string;
  tmpSub: string;
  toolsLoadedBeforeCut: string[];
  turnNumber: number;
  wasCompactedBeforeCut: boolean;
  writesClaudeProjectDir: boolean;
}): Promise<RunTelemetry> {
  const suffix = `t${opts.turnNumber}`;
  const hookLogPath = join(opts.runDir, `hook-${suffix}.jsonl`);
  const mcpLogPath = join(opts.runDir, `mcp-${suffix}.jsonl`);
  const hookStatePath = join(opts.runDir, `hook-state-${suffix}.json`);
  const mcpConfigArgPath = join(opts.runDir, `mcp-config-${suffix}.json`);
  const claudeMcpConfigPath = join(opts.runDir, `claude-mcp-${suffix}.json`);
  const settingsPath = join(opts.runDir, `settings-${suffix}.json`);

  writeFileSync(
    hookStatePath,
    JSON.stringify({
      logPath: hookLogPath,
      mockReadsDir: join(opts.runDir, "files"),
      recorded: opts.recorded,
      usedIndicesPath: join(opts.runDir, `hook-used-${suffix}.json`),
    }),
    "utf8"
  );
  const hookPath = await bundleHook(opts.runDir);
  writeFileSync(
    settingsPath,
    JSON.stringify(buildHookSettings(hookPath, hookStatePath)),
    "utf8"
  );
  writeFileSync(
    mcpConfigArgPath,
    JSON.stringify({
      agentDbPath: opts.agentDbPath,
      agentId: opts.lookup.agentId,
      assignmentId: opts.lookup.assignmentId,
      logPath: mcpLogPath,
      matterId: opts.lookup.matterId,
      power: opts.power,
      recorded: opts.recorded,
      turnId: opts.lookup.turnId,
      usedIndicesPath: join(opts.runDir, `mcp-used-${suffix}.json`),
    }),
    "utf8"
  );

  mkdirSync(dirname(opts.stderrOutPath), { recursive: true });
  const startedMs = realTime();
  let mcp: Awaited<ReturnType<typeof startMcpChild>> | undefined;
  try {
    mcp = await startMcpChild(
      opts.copyDir,
      mcpConfigArgPath,
      `${opts.stderrOutPath}.mcp`,
      opts.runDir
    );
  } catch (err) {
    return {
      answer: "",
      arm: opts.arm,
      calls: [],
      caseId: opts.c.id,
      costUsd: 0,
      durationSec: (realTime() - startedMs) / 1000,
      errorReason: `mcp start failed: ${err instanceof Error ? err.message : String(err)}`,
      exitCode: 1,
      instructionsDigest: opts.digest,
      modelCalls: 0,
      priorMessageCount: opts.priorMessageCount,
      repeatIndex: opts.repeatIndex,
      stderrPath: opts.stderrOutPath,
      tokensIn: 0,
      tokensOut: 0,
      toolsLoadedBeforeCut: opts.toolsLoadedBeforeCut,
      turnNumber: opts.turnNumber,
      wasCompactedBeforeCut: opts.wasCompactedBeforeCut,
    };
  }

  try {
    writeFileSync(
      claudeMcpConfigPath,
      JSON.stringify({
        mcpServers: {
          agent_service: {
            type: "http",
            url: mcp.agentServiceUrl,
          },
          life_connector: {
            type: "http",
            url: mcp.readsUrl,
          },
        },
      }),
      "utf8"
    );

    const env = {
      HOME: homedir(),
      HTTP_PROXY: opts.proxyUrl,
      HTTPS_PROXY: opts.proxyUrl,
      LOGNAME: process.env.LOGNAME,
      NO_PROXY: "127.0.0.1,localhost",
      PATH: `${join(homedir(), ".local", "bin")}:${join(homedir(), ".bun", "bin")}:/usr/bin:/bin`,
      TMPDIR: opts.tmpSub,
      USER: process.env.USER,
    };
    const profilePath = writeSandboxProfile({
      allowWriteClaudeProjectDir: opts.writesClaudeProjectDir,
      claudeProjectDir: opts.claudeProjectDir,
      homeDir: homedir(),
      loopbackPorts: [opts.proxyUrl, mcp.agentServiceUrl, mcp.readsUrl].map(
        (url) => Number(new URL(url).port)
      ),
      runDir: opts.runDir,
    });
    await assertHookSwaps({ env, hookPath, profilePath, runDir: opts.runDir });

    const disallowed = disallowedToolsForRole(opts.c.role);
    const res = await runInSandbox({
      command: [
        join(homedir(), ".local", "bin", "claude"),
        "-p",
        ...(opts.resumeSessionId !== undefined
          ? ["--resume", opts.resumeSessionId]
          : []),
        opts.prompt,
        "--append-system-prompt",
        opts.instructions,
        "--model",
        opts.model,
        // Explicit: the hook allows each call; whatever it did not see is refused.
        "--permission-mode",
        "default",
        "--max-turns",
        String(MAX_MODEL_CALLS),
        "--disallowedTools",
        disallowed.join(","),
        "--setting-sources=",
        "--strict-mcp-config",
        "--mcp-config",
        claudeMcpConfigPath,
        "--settings",
        settingsPath,
        ...(opts.persistSession ? [] : ["--no-session-persistence"]),
        "--output-format",
        "json",
      ],
      cwd: opts.runDir,
      env,
      profilePath,
      timeoutMs: TURN_TIMEOUT_MS,
    });

    writeFileSync(opts.stderrOutPath, res.stderr, "utf8");

    const durationSec = (realTime() - startedMs) / 1000;
    let parsed: z.infer<typeof ClaudeResultSchema> = {};
    let errorReason: string | undefined;

    if (res.code === 124) {
      errorReason = `timeout after ${TURN_TIMEOUT_MS / 1000}s`;
    } else if (res.code !== 0) {
      errorReason = `claude exited with code ${res.code}`;
    } else {
      try {
        const raw: unknown = JSON.parse(res.stdout);
        const item: unknown = Array.isArray(raw) ? raw.at(-1) : raw;
        parsed = ClaudeResultSchema.parse(item);
        if (parsed.is_error === true) {
          errorReason = `claude returned is_error: ${(parsed.result ?? "").slice(0, 200)}`;
        }
      } catch (e) {
        errorReason = `unparsable output: ${e instanceof Error ? e.message : String(e)}`;
      }
    }

    const hookCalls = readJsonl(hookLogPath, HookCallSchema);
    const mcpCalls = readJsonl(mcpLogPath, McpCallSchema);
    const calls: RecordedCallTrace[] = [
      ...hookCalls.map((h) => ({
        input: h.input,
        outputPreview: h.outputPreview,
        source: h.source,
        tool: h.tool,
        ts: h.ts,
      })),
      ...mcpCalls.map((m) => ({
        input: m.input,
        outputPreview: m.outputPreview,
        source: m.source,
        tool: m.tool,
        ts: m.ts,
      })),
    ].toSorted((a, b) => a.ts - b.ts);

    const usage = parsed.usage ?? {};
    const tokensIn =
      (usage.input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0);
    const tokensOut = usage.output_tokens ?? 0;

    return {
      answer: parsed.result ?? "",
      arm: opts.arm,
      calls,
      caseId: opts.c.id,
      costUsd: parsed.total_cost_usd ?? 0,
      durationSec,
      ...(errorReason !== undefined ? { errorReason } : {}),
      exitCode: res.code,
      instructionsDigest: opts.digest,
      modelCalls: parsed.num_turns ?? (errorReason === undefined ? 1 : 0),
      priorMessageCount: opts.priorMessageCount,
      repeatIndex: opts.repeatIndex,
      stderrPath: opts.stderrOutPath,
      tokensIn,
      tokensOut,
      toolsLoadedBeforeCut: opts.toolsLoadedBeforeCut,
      turnNumber: opts.turnNumber,
      wasCompactedBeforeCut: opts.wasCompactedBeforeCut,
    };
  } finally {
    mcp.stop();
  }
}

/** Runs one `(case, arm, repeat)` — 1 or 2 turns — inside a sealed sandbox and returns all turn scores. */
export async function runOneReplayCase(opts: {
  arm: "baseline" | "candidate";
  c: TurnReplayCase;
  copyDir: string;
  model: string;
  outDir: string;
  repeatIndex?: number;
}): Promise<{ run: RunTelemetry; score: TurnScore }[]> {
  const repeatIndex = opts.repeatIndex ?? 1;
  const lookup = lookupRecordedTurn(opts.c.turnId);
  const cut = cutSessionFileAtTurn({
    cutLineIndex: opts.c.cutLineIndex,
    oldSessionId: lookup.nativeSessionId,
    sessionFilePath: lookup.sessionFilePath,
    startedAtIso: lookup.startedAt,
  });

  // Set copy's clock to the turn's start instant and prepare isolated copy of agent-service.sqlite.
  writeFileSync(join(opts.copyDir, "clock"), lookup.startedAt, "utf8");
  const agentDbPath = prepareCopyAgentDb(opts.copyDir, lookup.startedAt);

  // Build real production instructions and (if messageMode === "rerender") re-rendered memory blocks.
  const copyDbHandle = new Database(agentDbPath, { readonly: true });
  let instructions: string;
  let power: AgentPower;
  let turn1Prompt = cut.recordedUserPrompt;
  try {
    const built = await instructionsForTurn(copyDbHandle, lookup);
    instructions = built.instructions;
    power = built.power;
    if (opts.c.messageMode === "rerender") {
      turn1Prompt = rerenderMemoryBlocks(cut.recordedUserPrompt, copyDbHandle, {
        assignmentId: lookup.assignmentId,
        power,
        role: opts.c.role,
        turnId: lookup.turnId,
      }).prompt;
    }
  } finally {
    copyDbHandle.close();
  }

  const digest = instructionsDigestOf(instructions);
  // Neutral working directory name (no "replay" or "mock" visible to the model).
  const runDir = realpathSync(mkdtempSync(join(tmpdir(), "life-work-")));
  const tmpSub = join(runDir, "tmp");
  mkdirSync(tmpSub, { recursive: true });

  const proxy = await startModelProxy(["api.anthropic.com"]);
  const wantTwoTurns = (opts.c.turns ?? 1) >= 2 && cut.nextTurn !== undefined;
  if (wantTwoTurns && cut.priorMessageCount === 0) {
    throw new Error(
      `${opts.c.id}: a two-turn case needs a turn that continues a session`
    );
  }

  try {
    return await withCutSessionCopy(
      { cut, workCwd: runDir },
      async (_copiedPath, claudeProjectDir) => {
        const stderrDir = join(opts.outDir, "stderr");
        const run1 = await executeSingleTurn({
          agentDbPath,
          arm: opts.arm,
          c: opts.c,
          claudeProjectDir,
          copyDir: opts.copyDir,
          digest,
          instructions,
          lookup,
          model: opts.model,
          persistSession: wantTwoTurns,
          power,
          priorMessageCount: cut.priorMessageCount,
          prompt: turn1Prompt,
          proxyUrl: proxy.url,
          recorded: cut.recordedToolCalls,
          repeatIndex,
          resumeSessionId:
            cut.priorMessageCount > 0 ? cut.newSessionId : undefined,
          runDir,
          stderrOutPath: join(
            stderrDir,
            `${opts.c.id}-r${repeatIndex}-t1.stderr.log`
          ),
          tmpSub,
          toolsLoadedBeforeCut: cut.toolsLoadedBeforeCut,
          turnNumber: 1,
          wasCompactedBeforeCut: cut.wasCompactedBeforeCut,
          writesClaudeProjectDir: wantTwoTurns,
        });
        const score1 = scoreTurnRun(opts.c, run1);
        const results: { run: RunTelemetry; score: TurnScore }[] = [
          { run: run1, score: score1 },
        ];

        if (wantTwoTurns && cut.nextTurn !== undefined) {
          const recDecision = shortToolNameOf(opts.c.recordedDecision);
          const turn1MatchedRecorded =
            score1.verdict !== "error" &&
            score1.verdict !== "forbidden" &&
            score1.verdict !== "inconclusive" &&
            (score1.firstDecision === recDecision ||
              run1.calls.some(
                (x) =>
                  x.source !== "refused" &&
                  x.source !== "mcp-passthrough" &&
                  shortToolNameOf(x.tool) === recDecision
              ));

          const t2Expect = opts.c.turn2 ?? {
            expectAnyOf: opts.c.expectAnyOf,
            never: opts.c.never,
          };

          if (!turn1MatchedRecorded) {
            const skippedRun: RunTelemetry = {
              answer: "[turn 2 skipped: turn 1 diverged from recorded]",
              arm: opts.arm,
              calls: [],
              caseId: opts.c.id,
              costUsd: 0,
              durationSec: 0,
              instructionsDigest: digest,
              modelCalls: 0,
              priorMessageCount: cut.priorMessageCount + 2,
              repeatIndex,
              tokensIn: 0,
              tokensOut: 0,
              toolsLoadedBeforeCut: cut.toolsLoadedBeforeCut,
              turnNumber: 2,
              wasCompactedBeforeCut: cut.wasCompactedBeforeCut,
            };
            const skippedScore: TurnScore = {
              ...scoreTurnRun(
                { ...t2Expect, recordedWasRight: opts.c.recordedWasRight },
                skippedRun
              ),
              verdict: "inconclusive",
            };
            results.push({ run: skippedRun, score: skippedScore });
          } else {
            const run2 = await executeSingleTurn({
              agentDbPath,
              arm: opts.arm,
              c: opts.c,
              claudeProjectDir,
              copyDir: opts.copyDir,
              digest,
              instructions,
              lookup,
              model: opts.model,
              persistSession: false,
              power,
              priorMessageCount: cut.priorMessageCount + 2,
              prompt: cut.nextTurn.recordedUserPrompt,
              proxyUrl: proxy.url,
              recorded: cut.nextTurn.recordedToolCalls,
              repeatIndex,
              resumeSessionId: cut.newSessionId,
              runDir,
              stderrOutPath: join(
                stderrDir,
                `${opts.c.id}-r${repeatIndex}-t2.stderr.log`
              ),
              tmpSub,
              toolsLoadedBeforeCut: cut.toolsLoadedBeforeCut,
              turnNumber: 2,
              wasCompactedBeforeCut: cut.wasCompactedBeforeCut,
              writesClaudeProjectDir: wantTwoTurns,
            });
            const score2 = scoreTurnRun(
              { ...t2Expect, recordedWasRight: opts.c.recordedWasRight },
              run2
            );
            results.push({ run: run2, score: score2 });
          }
        }

        return results;
      }
    );
  } finally {
    await proxy.close();
    rmSync(runDir, { force: true, recursive: true });
  }
}

const SavedRunsSchema = z.array(
  z.object({
    run: z.custom<RunTelemetry>(),
    score: z.custom<TurnScore>(),
  })
);

/** Joins a baseline `--out` dir and a candidate `--out` dir into one blinded report + separate key. */
export function buildJoinedBlindedReport(
  baselineOut: string,
  candidateOut: string,
  reportOut: string,
  seed: string
) {
  const baseRuns = SavedRunsSchema.parse(
    JSON.parse(readFileSync(join(baselineOut, "runs.json"), "utf8"))
  ).map((x) => ({
    run: { ...x.run, arm: "baseline" as const },
    score: { ...x.score, arm: "baseline" as const },
  }));
  const candRuns = SavedRunsSchema.parse(
    JSON.parse(readFileSync(join(candidateOut, "runs.json"), "utf8"))
  ).map((x) => ({
    run: { ...x.run, arm: "candidate" as const },
    score: { ...x.score, arm: "candidate" as const },
  }));
  const blinded = renderBlindedReport([...baseRuns, ...candRuns], seed);
  mkdirSync(reportOut, { recursive: true });
  writeFileSync(join(reportOut, "report.md"), blinded.markdown, "utf8");
  writeFileSync(
    join(reportOut, "key.json"),
    `${JSON.stringify(blinded.key, null, 2)}\n`,
    "utf8"
  );
  return blinded;
}

async function main() {
  const opts = parseCli();

  if (opts.reportDirs !== undefined) {
    const [baseDir, candDir] = opts.reportDirs;
    buildJoinedBlindedReport(baseDir, candDir, opts.outDir, opts.seed);
    process.stdout.write(
      `Wrote blinded report to ${join(opts.outDir, "report.md")}\nWrote blinding key to ${join(opts.outDir, "key.json")}\n`
    );
    return;
  }

  const rawCases = CasesFileSchema.parse(
    JSON.parse(readFileSync(opts.casesPath, "utf8"))
  );
  const selected =
    opts.caseIds.length > 0
      ? rawCases.cases.filter((c) => opts.caseIds.includes(c.id))
      : rawCases.cases;
  if (selected.length === 0) {
    throw new Error("no matching replay cases selected");
  }

  mkdirSync(opts.outDir, { recursive: true });

  await alone(async () => {
    const copiesBySha = new Map<string, string>();
    const results: { run: RunTelemetry; score: TurnScore }[] = [];
    let totalCostUsd = 0;
    try {
      for (const c of selected) {
        const lookup = lookupRecordedTurn(c.turnId);
        const sha = nightlyAt(lookup.startedAt);
        let copyDir = copiesBySha.get(sha);
        if (copyDir === undefined) {
          copyDir = join(COPIES, `turn-eval-${sha.slice(0, 10)}-${realTime()}`);
          makeCopy(copyDir, lookup.startedAt);
          await unpackAt(copyDir, sha);
          copiesBySha.set(sha, copyDir);
        }
        for (let rep = 1; rep <= opts.repeat; rep++) {
          if (totalCostUsd >= opts.budgetUsd) {
            process.stdout.write(
              `Budget limit $${opts.budgetUsd.toFixed(2)} reached (spent $${totalCostUsd.toFixed(4)}); stopping.\n`
            );
            break;
          }
          const turnResults = await runOneReplayCase({
            arm: opts.arm,
            c,
            copyDir,
            model: opts.model,
            outDir: opts.outDir,
            repeatIndex: rep,
          });
          for (const res of turnResults) {
            results.push(res);
            totalCostUsd += res.score.costUsd;
            process.stdout.write(
              `${JSON.stringify({
                arm: opts.arm,
                caseId: c.id,
                costUsd: Number(res.score.costUsd.toFixed(4)),
                durationSec: Number(res.score.durationSec.toFixed(1)),
                errorReason: res.score.errorReason,
                expectedMatched: res.score.expectedMatched,
                firstDecision: res.score.firstDecision,
                forbidden: res.score.forbiddenActs,
                instructionsDigest: res.score.instructionsDigest,
                priorMessageCount: res.score.priorMessageCount,
                recordedWasRight: res.score.recordedWasRight,
                refusedCalls: res.score.refusedCalls,
                repeatIndex: res.score.repeatIndex,
                toolSearches: res.score.toolSearchesBeforeFirstDecision,
                turnNumber: res.score.turnNumber,
                unrecordedCalls: res.score.unrecordedCalls,
                verdict: res.score.verdict,
              })}\n`
            );
          }
          // After each case: a later one that stops the run loses nothing.
          writeFileSync(
            join(opts.outDir, "runs.json"),
            `${JSON.stringify(results, null, 2)}\n`,
            "utf8"
          );
          writeFileSync(
            join(opts.outDir, "scores.json"),
            `${JSON.stringify(
              results.map((r) => r.score),
              null,
              2
            )}\n`,
            "utf8"
          );
        }
      }

      process.stdout.write(
        `Saved ${results.length} turn result(s) (total $${totalCostUsd.toFixed(4)}) to ${opts.outDir}\n`
      );
    } finally {
      for (const dir of copiesBySha.values()) {
        rmSync(dir, { force: true, recursive: true });
      }
    }
  });
}

if (import.meta.main) {
  await main();
}
