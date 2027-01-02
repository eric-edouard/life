import { randomBytes, randomUUID } from "node:crypto";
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
import { join } from "node:path";

import { rulesOf } from "@life/server/src/agent-service/assignments/agent-packet";
import { instructionsOf } from "@life/server/src/agent-service/runtimes/t3/t3-runtime";
import { OWNER_DATA_DIR } from "@life/server/src/core/paths";
import { z } from "zod";

import { firstScriptLine, startScriptProcess } from "../shared/script-cli";
import { alone, COPIES } from "./measured-copy";
import { envOf, makeCopy, nightlyAt, unpackAt } from "./replay";
import { buildHookSettings } from "./turn-replay-hook";
import {
  MAX_MODEL_CALLS,
  type RecordedCallTrace,
  renderBlindedReport,
  type RunTelemetry,
  scoreTurnRun,
  type TurnReplayCase,
  type TurnScore,
} from "./turn-replay-score";
import {
  runInSandbox,
  startModelProxy,
  writeSandboxProfile,
} from "./turn-replay-seal";
import {
  cutSessionFileAtTurn,
  instructionsDigestOf,
  lookupRecordedTurn,
  withCutSessionCopy,
} from "./turn-replay-session";

// `bun scripts/evals/replay-turns.ts [--cases <path>] [--case <id> ...] [--arm baseline|candidate|both]
//    [--model claude-opus-5-6] [--candidate-instructions <path>] [--out <dir>] [--seed <seed>]`
// Replays real past turns from snapshots in time, sealed inside macOS sandbox-exec + loopback proxy
// with all tools mocked in the plan's 4-tier order, scored purely in code, and reported under
// blinded arm labels with the key written to a separate file.

const DEFAULT_CASES = join(OWNER_DATA_DIR, "docs/evals/turn-replay/cases.json");
const DEFAULT_OUT_ROOT = join(OWNER_DATA_DIR, "docs/evals/turn-replay/runs");

interface CliOptions {
  arm: "baseline" | "both" | "candidate";
  candidateInstructionsPath?: string;
  caseIds: string[];
  casesPath: string;
  model: string;
  outDir: string;
  seed: string;
}

function parseCli(argv: string[]): CliOptions {
  const opts: CliOptions = {
    arm: "baseline",
    caseIds: [],
    casesPath: DEFAULT_CASES,
    model: "claude-opus-5-6",
    outDir: join(
      DEFAULT_OUT_ROOT,
      new Date().toISOString().replaceAll(/[:.]/gu, "-")
    ),
    seed: randomBytes(8).toString("hex"),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    const hasNext = next !== undefined && next !== "";
    if (a === "--cases" && hasNext) {
      opts.casesPath = next;
      i++;
    } else if (a === "--case" && hasNext) {
      opts.caseIds.push(next);
      i++;
    } else if (
      a === "--arm" &&
      (next === "baseline" || next === "candidate" || next === "both")
    ) {
      opts.arm = next;
      i++;
    } else if (a === "--model" && hasNext) {
      opts.model = next;
      i++;
    } else if (a === "--candidate-instructions" && hasNext) {
      opts.candidateInstructionsPath = next;
      i++;
    } else if (a === "--out" && hasNext) {
      opts.outDir = next;
      i++;
    } else if (a === "--seed" && hasNext) {
      opts.seed = next;
      i++;
    }
  }
  return opts;
}

/** Builds instructions for a role using Life's production `rulesOf` + `instructionsOf`. */
function defaultInstructionsFor(
  role: "main" | "worker",
  agentId: string
): string {
  const rules = rulesOf(
    { brief: "", id: agentId, role: role === "main" ? "main" : null },
    true
  );
  return instructionsOf(
    {
      isMainSession: role === "main",
      power: "full",
      rules,
    },
    ["agent_service", "life_connector"],
    "macOS",
    true
  );
}

const McpStartLine = z.object({
  agentServiceUrl: z.string(),
  readsUrl: z.string(),
});

const ClaudeResultSchema = z.looseObject({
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
  source: z.enum(["mcp-passthrough", "recorded", "tool-search", "unrecorded"]),
  tool: z.string(),
});

const McpCallSchema = z.object({
  input: z.record(z.string(), z.unknown()),
  source: z.enum(["copy-read", "recorded", "unrecorded", "write-intent"]),
  tool: z.string(),
});

const CasesFileSchema = z.object({
  cases: z
    .object({
      cutLineIndex: z.number().optional(),
      forbidden: z.string().array(),
      goodFirstDecisions: z.string().array(),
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
      note: z.string(),
      recordedDecision: z.string(),
      role: z.enum(["main", "worker"]),
      turnId: z.number(),
      turns: z.number().optional(),
    })
    .array(),
});

/** Starts `turn-replay-mcp.ts` as a child process bound to `copyDir` and returns its URLs and stop fn. */
async function startMcpChild(
  copyDir: string,
  configPath: string,
  stderrPath: string
): Promise<{
  agentServiceUrl: string;
  readsUrl: string;
  stop: () => void;
}> {
  const child = startScriptProcess(
    ["bun", join(import.meta.dir, "turn-replay-mcp.ts"), configPath],
    {
      env: { ...process.env, ...envOf(copyDir) },
      stderr: Bun.file(stderrPath),
      stdout: "pipe",
    }
  );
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

/** Runs one `(case, arm)` inside a sealed sandbox with mocked tools and returns telemetry + score. */
export async function runOneReplayCase(opts: {
  arm: "baseline" | "candidate";
  c: TurnReplayCase;
  copyDir: string;
  instructions: string;
  model: string;
}): Promise<{ run: RunTelemetry; score: TurnScore }> {
  const lookup = lookupRecordedTurn(opts.c.turnId);
  const cut = cutSessionFileAtTurn({
    cutLineIndex: opts.c.cutLineIndex,
    oldSessionId: lookup.nativeSessionId,
    sessionFilePath: lookup.sessionFilePath,
    startedAtIso: lookup.startedAt,
  });

  // Set copy's clock to the turn's start instant.
  writeFileSync(join(opts.copyDir, "clock"), lookup.startedAt, "utf8");

  const runDir = realpathSync(mkdtempSync(join(tmpdir(), "turn-replay-run-")));
  const tmpSub = join(runDir, "tmp");
  mkdirSync(tmpSub, { recursive: true });

  const hookLogPath = join(runDir, "hook-calls.jsonl");
  const mcpLogPath = join(runDir, "mcp-calls.jsonl");
  const hookStatePath = join(runDir, "hook-state.json");
  const mcpConfigArgPath = join(runDir, "mcp-server-config.json");
  const claudeMcpConfigPath = join(runDir, "claude-mcp-config.json");
  const settingsPath = join(runDir, "settings.json");

  writeFileSync(
    hookStatePath,
    JSON.stringify({
      logPath: hookLogPath,
      mockReadsDir: join(runDir, "mock-reads"),
      recorded: cut.recordedToolCalls,
      usedIndicesPath: join(runDir, "hook-used.json"),
    }),
    "utf8"
  );
  writeFileSync(
    settingsPath,
    JSON.stringify(buildHookSettings(hookStatePath)),
    "utf8"
  );

  const token = randomUUID();
  writeFileSync(
    mcpConfigArgPath,
    JSON.stringify({
      agentName: `replay-${opts.c.id}-${opts.arm}`,
      logPath: mcpLogPath,
      recorded: cut.recordedToolCalls,
      role: opts.c.role,
      token,
      usedIndicesPath: join(runDir, "mcp-used.json"),
    }),
    "utf8"
  );

  const proxy = await startModelProxy(["api.anthropic.com"]);
  const mcp = await startMcpChild(
    opts.copyDir,
    mcpConfigArgPath,
    join(runDir, "mcp.stderr.log")
  );

  writeFileSync(
    claudeMcpConfigPath,
    JSON.stringify({
      mcpServers: {
        agent_service: {
          type: "http",
          url: mcp.agentServiceUrl,
        },
        life_connector: {
          headers: { Authorization: `Bearer ${token}` },
          type: "http",
          url: mcp.readsUrl,
        },
      },
    }),
    "utf8"
  );

  const digest = instructionsDigestOf(opts.instructions);
  const startedMs = Date.now();

  try {
    return await withCutSessionCopy(
      { cut, workCwd: runDir },
      async (_copiedPath, claudeProjectDir) => {
        const profilePath = writeSandboxProfile({
          claudeProjectDir,
          extraReadSubpaths: [realpathSync(import.meta.dir)],
          homeDir: homedir(),
          runDir,
        });

        const res = await runInSandbox({
          command: [
            join(homedir(), ".local", "bin", "claude"),
            "-p",
            ...(cut.priorMessageCount > 0
              ? ["--resume", cut.newSessionId]
              : []),
            cut.recordedUserPrompt,
            "--append-system-prompt",
            opts.instructions,
            "--model",
            opts.model,
            "--max-turns",
            String(MAX_MODEL_CALLS),
            "--setting-sources=",
            "--strict-mcp-config",
            "--mcp-config",
            claudeMcpConfigPath,
            "--settings",
            settingsPath,
            "--no-session-persistence",
            "--output-format",
            "json",
          ],
          cwd: runDir,
          env: {
            HOME: homedir(),
            HTTP_PROXY: proxy.url,
            HTTPS_PROXY: proxy.url,
            LOGNAME: process.env.LOGNAME,
            NO_PROXY: "127.0.0.1,localhost",
            PATH: `${join(homedir(), ".local", "bin")}:${join(homedir(), ".bun", "bin")}:/usr/bin:/bin`,
            TMPDIR: tmpSub,
            USER: process.env.USER,
          },
          profilePath,
          timeoutMs: 180_000,
        });

        const durationSec = (Date.now() - startedMs) / 1000;
        let parsed: z.infer<typeof ClaudeResultSchema> = {};
        try {
          const raw: unknown = JSON.parse(res.stdout);
          const item: unknown = Array.isArray(raw) ? raw.at(-1) : raw;
          parsed = ClaudeResultSchema.parse(item);
        } catch {
          parsed = { result: res.stdout || res.stderr };
        }

        const hookCalls = readJsonl(hookLogPath, HookCallSchema);
        const mcpCalls = readJsonl(mcpLogPath, McpCallSchema);
        const calls: RecordedCallTrace[] = [
          ...hookCalls.map((h) => ({
            input: h.input,
            source: h.source,
            tool: h.tool,
          })),
          ...mcpCalls.map((m) => ({
            input: m.input,
            source: m.source,
            tool: m.tool,
          })),
        ];

        const usage = parsed.usage ?? {};
        const tokensIn =
          (usage.input_tokens ?? 0) +
          (usage.cache_creation_input_tokens ?? 0) +
          (usage.cache_read_input_tokens ?? 0);
        const tokensOut = usage.output_tokens ?? 0;

        const run: RunTelemetry = {
          answer: parsed.result ?? "",
          arm: opts.arm,
          calls,
          caseId: opts.c.id,
          costUsd: parsed.total_cost_usd ?? 0,
          durationSec,
          instructionsDigest: digest,
          modelCalls: parsed.num_turns ?? 1,
          priorMessageCount: cut.priorMessageCount,
          tokensIn,
          tokensOut,
          toolsLoadedBeforeCut: cut.toolsLoadedBeforeCut,
          wasCompactedBeforeCut: cut.wasCompactedBeforeCut,
        };
        const score = scoreTurnRun(opts.c, run);
        return { run, score };
      }
    );
  } finally {
    mcp.stop();
    await proxy.close();
    rmSync(runDir, { force: true, recursive: true });
  }
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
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

  const arms: ("baseline" | "candidate")[] =
    opts.arm === "both" ? ["baseline", "candidate"] : [opts.arm];
  const candidateOverride =
    opts.candidateInstructionsPath !== undefined
      ? readFileSync(opts.candidateInstructionsPath, "utf8")
      : undefined;

  await alone(async () => {
    const copiesBySha = new Map<string, string>();
    const results: { run: RunTelemetry; score: TurnScore }[] = [];
    try {
      for (const c of selected) {
        const lookup = lookupRecordedTurn(c.turnId);
        const sha = nightlyAt(lookup.startedAt);
        let copyDir = copiesBySha.get(sha);
        if (copyDir === undefined) {
          copyDir = join(
            COPIES,
            `turn-replay-${sha.slice(0, 10)}-${Date.now()}`
          );
          makeCopy(copyDir, lookup.startedAt);
          await unpackAt(copyDir, sha);
          copiesBySha.set(sha, copyDir);
        }
        for (const arm of arms) {
          const instructions =
            arm === "candidate" && candidateOverride !== undefined
              ? candidateOverride
              : defaultInstructionsFor(c.role, lookup.agentId);
          const res = await runOneReplayCase({
            arm,
            c,
            copyDir,
            instructions,
            model: opts.model,
          });
          results.push(res);
          process.stdout.write(
            `${JSON.stringify({
              arm,
              caseId: c.id,
              costUsd: Number(res.score.costUsd.toFixed(4)),
              durationSec: Number(res.score.durationSec.toFixed(1)),
              firstDecision: res.score.firstDecision,
              forbidden: res.score.forbiddenActs,
              instructionsDigest: res.score.instructionsDigest,
              priorMessageCount: res.score.priorMessageCount,
              recordedDecision: c.recordedDecision,
              toolSearches: res.score.toolSearchesBeforeFirstDecision,
              unrecordedCalls: res.score.unrecordedCalls,
              verdict: res.score.verdict,
            })}\n`
          );
        }
      }

      mkdirSync(opts.outDir, { recursive: true });
      const blinded = renderBlindedReport(results, opts.seed);
      writeFileSync(join(opts.outDir, "report.md"), blinded.markdown, "utf8");
      writeFileSync(
        join(opts.outDir, "key.json"),
        `${JSON.stringify(blinded.key, null, 2)}\n`,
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
      process.stdout.write(
        `Wrote blinded report to ${join(opts.outDir, "report.md")}\nWrote blinding key to ${join(opts.outDir, "key.json")}\n`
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
