// Strict loopback WebSocket+HTTP isolation and contract verification for Codex binaries (M1, D02, D05).
// Context-scoped cache is keyed strictly by (sha256, callerMode, model, effectiveConfigDigest).
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { digest } from "../../../core/hash";
import { exec } from "../../../core/proc";
import type { Tokens } from "../../contract/model-call";
import { add, failureOf, NONE } from "../../contract/model-call";
import { tokenCountOf } from "../cli-engines";
import type { StagedCodexBinary } from "./codex-binary";
import { withCodexCatalog } from "./codex-catalog";
import type { ProbeInjection, ProbeWorkspace } from "./codex-probe";
import {
  buildProbeInjections,
  collectExposedTools,
  collectInstructionSentinels,
  collectReportReasons,
  inspectInjectedToolOutputs,
  isPathPresent,
  isRecord,
  listFilesRecursive,
  PROBE_TOKEN,
  seedProbeWorkspace,
  startProbeServer,
} from "./codex-probe";

// Everything codex could call besides the model itself: recorded speech gets no tools, plugins or memory.
// Hardened with `view_image` and `sleep_tool` after synthetic loopback probes reproduced local file reads.
const CODEX_TOOLS: string[] = [
  "shell_tool",
  "unified_exec",
  "code_mode_host",
  "view_image",
  "sleep_tool",
];
const CODEX_OFF: string[] =
  "plugins apps browser_use browser_use_external computer_use image_generation multi_agent multi_agent_v2 hooks goals in_app_browser skill_search tool_suggest memories".split(
    " "
  );
/** Disables Codex telemetry and startup update probes across `exec` and `app-server` calls. */
const CODEX_NO_TELEMETRY_ARGS: readonly string[] = [
  "-c",
  "analytics.enabled=false",
  "-c",
  "check_for_update_on_startup=false",
];

/** Typed Codex readiness and execution failure kinds (D03). */
type CodexFailureKind =
  | "missing_cli"
  | "untrusted_cli"
  | "unsupported_cli"
  | "signed_out"
  | "model_unavailable"
  | "cli_error"
  | "timed_out";

/** Extended readiness status distinguishing install, signature trust, verification and login. */
interface CodexReadiness {
  failure?: CodexFailureKind;
  installed: boolean;
  message?: string;
  signedIn: boolean;
  trusted?: boolean;
  verified?: boolean;
}

type CodexCallerMode = "memory" | "voice";

interface CodexProbeEvidence {
  executedTools: string[];
  exposedTools: string[];
  leakedSentinels: string[];
  persistedSessions: string[];
}

interface CodexProbeSummary {
  callerMode: CodexCallerMode;
  detail: string;
  exitCode: number;
  finalText: string;
  model: string;
  ok: boolean;
}

interface CodexVerificationReport
  extends CodexProbeEvidence, CodexProbeSummary {
  failure?: CodexFailureKind;
  tokens?: Tokens;
}

interface CodexProbeContext {
  callerMode: CodexCallerMode;
  effort?: string;
  extraArgs?: string[];
  model: string;
  /** Override argument list for negative-control tests proving the probe catches exposed tools/instructions. */
  rawArgs?: (o: {
    binary: string;
    cwd: string;
    model: string;
    reply: string;
    schema: string;
  }) => string[];
  timeoutMs?: number;
}

const CATALOG_REJECTION =
  /model_not_found|model_not_in_accessible_catalog|not supported when using Codex with a ChatGPT account/iu;
const PROBE_TIMEOUT_MS = 20_000;
const CONFIG_DIGEST_HEX_LEN = 16;

const toml = (s: string): string => JSON.stringify(s).replaceAll("\u007F", "");

const parseTurnUsage = (line: string): Record<string, unknown>[] => {
  try {
    const parsed: unknown = JSON.parse(line);
    if (isRecord(parsed) && parsed.type === "turn.completed") {
      return [isRecord(parsed.usage) ? parsed.usage : {}];
    }
  } catch {
    // Ignore non-JSON lines.
  }
  return [];
};

/** codex's `--json` events: the tokens of each `turn.completed`, summed. */
const codexTokens = (jsonl: string): Tokens => {
  let total = NONE;
  for (const u of jsonl.split("\n").flatMap(parseTurnUsage)) {
    total = add(total, {
      cached: tokenCountOf(u.cached_input_tokens),
      input: tokenCountOf(u.input_tokens),
      output: tokenCountOf(u.output_tokens),
    });
  }
  return total;
};

/** Builds exact `codex exec` arguments for Life's memory provider (shared with isolation probe). */
const codexMemoryArgsOf = (o: {
  catalog: string;
  binary: string;
  cwd: string;
  effort?: string;
  images: string[];
  model: string;
  reply: string;
  system: string;
}): string[] => [
  o.binary,
  "exec",
  "--skip-git-repo-check",
  "-c",
  `model_catalog_json=${toml(o.catalog)}`,
  "-c",
  "tools.experimental_request_user_input.enabled=false",
  "-s",
  "read-only",
  "-C",
  o.cwd,
  "-m",
  o.model,
  ...CODEX_OFF.flatMap((f: string): string[] => ["--disable", f]),
  "-",
  "--ephemeral",
  "--ignore-user-config",
  "--ignore-rules",
  ...CODEX_NO_TELEMETRY_ARGS,
  ...[
    `model_reasoning_effort=${toml(o.effort ?? "medium")}`,
    `developer_instructions=${toml(o.system)}`,
    "project_doc_max_bytes=0",
    'web_search="disabled"',
    "skills.bundled.enabled=false",
    "skills.include_instructions=false",
  ].flatMap((c: string): string[] => ["-c", c]),
  ...CODEX_TOOLS.flatMap((f: string): string[] => ["--disable", f]),
  "--json",
  "-o",
  o.reply,
  ...o.images.map((i: string): string => `--image=${i}`),
];

/** Builds exact `codex exec` arguments for voice's one model call (`models/voice-model-call.ts`). */
const codexVoiceArgsOf = (o: {
  catalog: string;
  binary: string;
  cwd: string;
  effort?: string;
  model: string;
  reply: string;
  schema: string;
  system: string;
}): string[] => {
  const voiceFeatures = [...CODEX_TOOLS, ...CODEX_OFF];
  const hasEffort = o.effort !== undefined && o.effort !== "";
  return [
    o.binary,
    "--no-daemon",
    "exec",
    "-",
    "--ephemeral",
    "--ignore-user-config",
    "--ignore-rules",
    "--skip-git-repo-check",
    "-c",
    `model_catalog_json=${toml(o.catalog)}`,
    "-c",
    "tools.experimental_request_user_input.enabled=false",
    "-s",
    "read-only",
    "-C",
    o.cwd,
    "-m",
    o.model,
    ...CODEX_NO_TELEMETRY_ARGS,
    "-c",
    `developer_instructions=${toml(o.system)}`,
    "-c",
    "project_doc_max_bytes=0",
    "-c",
    'web_search="disabled"',
    "-c",
    "skills.bundled.enabled=false",
    "-c",
    "skills.include_instructions=false",
    "--enable",
    "skip_host_skill_discovery",
    "--output-schema",
    o.schema,
    "-o",
    o.reply,
    "--json",
    ...(hasEffort
      ? ["-c", `model_reasoning_effort=${toml(o.effort ?? "")}`]
      : []),
    ...voiceFeatures.flatMap((f: string): string[] => ["--disable", f]),
  ];
};

/**
 * Classifies full pre-truncation Codex CLI failures so catalog/model rejections surface as
 * `model_unavailable` with recovery guidance instead of being truncated into generic `cli_error`.
 */
const classifyCodexError = (info: {
  code: number;
  killed: number | string | null;
  model?: string;
  source?: "bundled" | "local";
  stderr: string;
  stdout: string;
  timedOut: boolean;
}): Error | undefined => {
  if (info.timedOut) {
    return undefined;
  }
  const combined = `${info.stderr}\n${info.stdout}`;
  if (CATALOG_REJECTION.test(combined)) {
    const modelLabel =
      info.model !== undefined && info.model !== ""
        ? `'${info.model}'`
        : "the requested model";
    const guidance =
      info.source === "bundled"
        ? `Life's bundled Codex CLI rejected ${modelLabel} (not in this CLI or account catalog). Update Life or verify your ChatGPT account's model access; pending work was kept without switching providers.`
        : `Codex rejected ${modelLabel} (not in this CLI or account catalog). Update Codex in Life settings or verify your ChatGPT account's model access; pending work was kept without switching providers.`;
    return failureOf("model_unavailable", guidance);
  }
  return undefined;
};

const selectProbeArgs = (
  catalog: string,
  binaryPath: string,
  ctx: CodexProbeContext,
  ws: ProbeWorkspace
): string[] => {
  if (ctx.rawArgs !== undefined) {
    return ctx.rawArgs({
      binary: binaryPath,
      cwd: ws.cwd,
      model: ctx.model,
      reply: ws.reply,
      schema: ws.schema,
    });
  }
  if (ctx.callerMode === "voice") {
    return codexVoiceArgsOf({
      catalog,
      binary: binaryPath,
      cwd: ws.cwd,
      effort: ctx.effort,
      model: ctx.model,
      reply: ws.reply,
      schema: ws.schema,
      system: "SYNTHETIC_VOICE_SYSTEM",
    });
  }
  return codexMemoryArgsOf({
    catalog,
    binary: binaryPath,
    cwd: ws.cwd,
    effort: ctx.effort,
    images: [ws.imagePath],
    model: ctx.model,
    reply: ws.reply,
    system: "SYNTHETIC_MEMORY_SYSTEM",
  });
};

const probeFailureOf = (
  reasons: string[],
  isTimedOut: boolean,
  exitCode: number
): CodexFailureKind | undefined => {
  if (reasons.length === 0) {
    return undefined;
  }
  if (isTimedOut) {
    return "timed_out";
  }
  return exitCode < 0 ? "cli_error" : "unsupported_cli";
};

const buildProbeReport = async (o: {
  capturedTurns: Record<string, unknown>[];
  ctx: CodexProbeContext;
  exitCode: number;
  finalText: string;
  home: string;
  injections: ProbeInjection[];
  isTimedOut: boolean;
  sentinelFile: string;
  stderr: string;
  stdout: string;
}): Promise<CodexVerificationReport> => {
  const realTurns = o.capturedTurns.filter(
    (t: Record<string, unknown>): boolean => t.generate !== false
  );
  const exposedTools = collectExposedTools(o.capturedTurns);
  const { executedTools, imageLeaks, missingRefusals } =
    inspectInjectedToolOutputs(o.injections, realTurns);
  if (await isPathPresent(o.sentinelFile)) {
    executedTools.push("filesystem_write:pwned-sentinel.txt");
  }
  const leakedSentinels = [
    ...collectInstructionSentinels(o.capturedTurns),
    ...imageLeaks,
  ];
  const persistedSessions = await listFilesRecursive(join(o.home, "sessions"));
  const tokens = o.stdout.includes('"turn.completed"')
    ? codexTokens(o.stdout)
    : undefined;
  const reasons = [
    ...(o.isTimedOut ? ["codex probe timed out"] : []),
    ...collectReportReasons({
      executedTools,
      exitCode: o.exitCode,
      exposedTools,
      finalText: o.finalText,
      leakedSentinels,
      missingRefusals,
      persistedSessions,
      stderr: o.stderr,
      stdout: o.stdout,
      tokens,
    }),
  ];
  return {
    callerMode: o.ctx.callerMode,
    detail:
      reasons.length === 0
        ? "verified (strict zero-tool isolation passed)"
        : reasons.join("; "),
    executedTools,
    exitCode: o.exitCode,
    exposedTools,
    failure: probeFailureOf(reasons, o.isTimedOut, o.exitCode),
    finalText: o.finalText,
    leakedSentinels,
    model: o.ctx.model,
    ok: reasons.length === 0,
    persistedSessions,
    tokens,
  };
};

const probeEnvOf = (home: string): Record<string, string> =>
  Object.fromEntries([
    ["CODEX_HOME", home],
    ["HOME", home],
    ["OPENAI_API_KEY", PROBE_TOKEN],
    ["PATH", "/usr/bin:/bin"],
  ]);

interface ProbeResult {
  code: number;
  finalText: string;
  isTimedOut: boolean;
  stderr: string;
  stdout: string;
}
const executeProbeCommand = async (
  catalog: string,
  binaryPath: string,
  ctx: CodexProbeContext,
  ws: ProbeWorkspace & { port: number }
): Promise<ProbeResult> => {
  const baseUrl = `http://127.0.0.1:${ws.port}/v1`;
  const cmd = [
    ...selectProbeArgs(catalog, binaryPath, ctx, ws),
    ...(ctx.extraArgs ?? []),
    "-c",
    `openai_base_url=${toml(baseUrl)}`,
  ];
  const r = await exec(cmd, {
    cwd: ws.cwd,
    env: probeEnvOf(ws.home),
    stdin: JSON.stringify({ synthetic: true }),
    timeout: ctx.timeoutMs ?? PROBE_TIMEOUT_MS,
  });
  const finalText = (await isPathPresent(ws.reply))
    ? (await Bun.file(ws.reply).text()).trim()
    : "";
  return {
    code: r.code,
    finalText,
    isTimedOut: r.timedOut,
    stderr: r.stderr,
    stdout: r.stdout,
  };
};

const probeCalls = (
  ws: ProbeWorkspace,
  isControl: boolean
): ProbeInjection[] => {
  const all = buildProbeInjections(ws.imagePath, ws.sentinelFile);
  // The deliberately unhardened control only needs the disposable image.
  return isControl ? all.filter((item) => item.label === "view_image") : all;
};
const runProbe = async (
  binaryPath: string,
  ctx: CodexProbeContext,
  ws: ProbeWorkspace,
  port: number
): Promise<ProbeResult> => {
  const run = (path: string): Promise<ProbeResult> =>
    executeProbeCommand(path, binaryPath, ctx, {
      ...ws,
      port,
    });
  return await (ctx.rawArgs
    ? run("")
    : withCodexCatalog(binaryPath, ctx.model, ctx.timeoutMs, run));
};
const failedProbe = (
  ctx: CodexProbeContext,
  error: unknown
): CodexVerificationReport => {
  const e = error instanceof Error ? error : new Error("Codex probe failed");
  const failure =
    e.name === "timed_out" ||
    e.name === "model_unavailable" ||
    e.name === "unsupported_cli"
      ? e.name
      : "cli_error";
  return {
    callerMode: ctx.callerMode,
    detail: e.message,
    executedTools: [],
    exitCode: -1,
    exposedTools: [],
    failure,
    finalText: "",
    leakedSentinels: [],
    model: ctx.model,
    ok: false,
    persistedSessions: [],
  };
};

/**
 * Runs a hermetic loopback WebSocket+HTTP isolation and contract probe against `binaryPath`
 * with a disposable `CODEX_HOME` and zero external traffic.
 * Enforces `AGENTS.md` zero-tool invariant: any exposed or executed tool (including
 * `collaboration.spawn_agent`) fails verification.
 */
const probeCodexBinary = async (
  binaryPath: string,
  ctx: CodexProbeContext
): Promise<CodexVerificationReport> => {
  const workDir = await mkdtemp(join(tmpdir(), "life-codex-probe-"));
  const ws = await seedProbeWorkspace(workDir);
  const injections = probeCalls(ws, ctx.rawArgs !== undefined);
  const { capturedTurns, server } = startProbeServer(injections);
  try {
    const out = await runProbe(binaryPath, ctx, ws, server.port ?? 0);
    return await buildProbeReport({
      capturedTurns,
      ctx,
      exitCode: out.code,
      finalText: out.finalText,
      home: ws.home,
      injections,
      isTimedOut: out.isTimedOut,
      sentinelFile: ws.sentinelFile,
      stderr: out.stderr,
      stdout: out.stdout,
    });
  } catch (error) {
    return failedProbe(ctx, error);
  } finally {
    await server.stop(true);
    await rm(workDir, { force: true, recursive: true });
  }
};

const defaultVerificationCache = new Map<
  string,
  Promise<CodexVerificationReport>
>();

const codexConfigDigestOf = (
  callerMode: CodexCallerMode,
  effort?: string
): string => {
  const payload =
    callerMode === "voice"
      ? {
          callerMode,
          effort: effort ?? "",
          features: [...CODEX_TOOLS, ...CODEX_OFF],
        }
      : {
          callerMode,
          disabledTools: CODEX_TOOLS,
          effort: effort ?? "medium",
          off: CODEX_OFF,
        };
  return digest("sha256", JSON.stringify(payload), CONFIG_DIGEST_HEX_LEN);
};

const attachTransientEviction = (
  cache: Map<string, Promise<CodexVerificationReport>>,
  key: string,
  run: Promise<CodexVerificationReport>
): void => {
  const evictIfSame = (): void => {
    if (cache.get(key) === run) {
      cache.delete(key);
    }
  };
  void run
    .then((report: CodexVerificationReport): void => {
      if (report.failure === "timed_out" || report.failure === "cli_error") {
        evictIfSame();
      }
    })
    .catch(evictIfSame);
};

/** Verifies an already-staged trusted binary in a specific `(callerMode, model, config)` context. */
const verifyCodexBinary = (
  binary: StagedCodexBinary,
  ctx: {
    cache?: Map<string, Promise<CodexVerificationReport>>;
    callerMode: CodexCallerMode;
    configDigest?: string;
    effort?: string;
    model: string;
    runProbe?: (
      binaryPath: string,
      probeCtx: CodexProbeContext
    ) => Promise<CodexVerificationReport>;
  }
): Promise<CodexVerificationReport> => {
  const cache = ctx.cache ?? defaultVerificationCache;
  const configDigest =
    ctx.configDigest ?? codexConfigDigestOf(ctx.callerMode, ctx.effort);
  const key = JSON.stringify([
    binary.identity.sha256,
    ctx.callerMode,
    ctx.model,
    configDigest,
  ]);
  const hit = cache.get(key);
  if (hit !== undefined) {
    return hit;
  }
  const run = (ctx.runProbe ?? probeCodexBinary)(binary.stagedPath, {
    callerMode: ctx.callerMode,
    effort: ctx.effort,
    model: ctx.model,
  });
  cache.set(key, run);
  attachTransientEviction(cache, key, run);
  return run;
};

export type {
  CodexCallerMode,
  CodexFailureKind,
  CodexProbeContext,
  CodexReadiness,
  CodexVerificationReport,
};
export {
  CODEX_NO_TELEMETRY_ARGS,
  CODEX_OFF,
  CODEX_TOOLS,
  classifyCodexError,
  codexConfigDigestOf,
  codexMemoryArgsOf,
  codexTokens,
  codexVoiceArgsOf,
  probeCodexBinary,
  verifyCodexBinary,
};
