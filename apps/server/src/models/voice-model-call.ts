// The voice server's one model call (who each voice is), run by the Claude Code or Codex
// program on the owner's subscription, or through OpenRouter on the memory's model:
// the one entry of `models/` the voice server may import. The recorded words are data: the program runs in an
// empty folder with no tools, settings or MCP servers, and OpenRouter calls run tool-free with
// `data_collection: "deny"`, and `zdr: true` when the model has a host listed for zero retention.
// It gives back the raw output; the voice server reads it.
// Privacy: the recording's words and the names in it go to the owner's chosen provider (Anthropic, OpenAI, or
// approved OpenRouter hosts). Off: the voice server's AI switch.
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { cliEnv } from "../core/cli-env";
import { checkCodexHome, memoryCodexHome } from "../core/codex-login";
import { isThere } from "../core/files";
import { exec } from "../core/proc";
import { settings } from "../core/settings";
import { fetchMockCompletion, resolveMockLlmUrl } from "./mock-url";
import { OPENROUTER_MODELS, openrouter } from "./providers/api-engines";
import { askRoutes, readRouterKey, ROUTERS } from "./providers/api-routes";
import { claudeEnvOf, readClaudeLoginDir } from "./providers/claude";
import { withCodexCatalog } from "./providers/codex/codex-catalog";
import {
  CODEX_COMPONENT_ROOT,
  resolveManagedCodex,
} from "./providers/codex/codex-component";
import { duringCodexUse, isCodexBusyError } from "./providers/codex/codex-use";
import {
  codexVoiceArgsOf,
  verifyCodexBinary,
} from "./providers/codex/codex-verify";
import { isModelPaused } from "./providers/openrouter-catalog";

export interface VoiceModelCall {
  effort?: string | undefined;
  engine: "claude" | "codex" | "openrouter";
  maxTokens: number;
  model: string;
  prompt: string;
  schema: Record<string, unknown>;
  system: string;
  timeoutMs: number;
}

/**
 * What one run gave: the program's stdout and stderr, Codex's final answer file, its exit status, and whether its time
 * ran out. Or why it could not run; `canRetryLater` when only the owner's sign-in, an install or a Codex update stands in the way.
 */
export type VoiceModelOutput =
  | {
      final?: string | undefined;
      status: number;
      stderr: string;
      stdout: string;
      timedOut: boolean;
    }
  | { canRetryLater: boolean; unrun: string };

const FOLDER = "life-voice-call-";
// The calls running now: each program leads its own process group, so a stopping server has to end it.
const running = new Set<AbortController>();
const waits = (unrun: string): VoiceModelOutput => ({
  canRetryLater: true,
  unrun,
});
const refused = (unrun: string): VoiceModelOutput => ({
  canRetryLater: false,
  unrun,
});

/** Claude Code where its installers put it: a launchd job's PATH names none of these. */
export const claudeForVoice = (
  places = [
    join(homedir(), ".local", "bin", "claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
  ]
) => places.find(isThere) ?? null;

async function run(
  args: string[],
  env: Record<string, string>,
  cwd: string,
  { prompt, timeoutMs }: VoiceModelCall
) {
  const stop = new AbortController();
  running.add(stop);
  try {
    const { code, stderr, stdout, timedOut } = await exec(args, {
      cwd,
      env,
      group: true,
      signal: stop.signal,
      stdin: prompt,
      timeout: timeoutMs,
    });
    return { status: code, stderr, stdout, timedOut };
  } finally {
    running.delete(stop);
  }
}

async function runClaude(
  call: VoiceModelCall,
  cwd: string,
  program: string | null
): Promise<VoiceModelOutput> {
  if (program === null) {
    return waits("Claude Code isn't installed.");
  }
  return await run(
    [
      program,
      "-p",
      "--model",
      call.model,
      "--system-prompt",
      call.system,
      "--tools",
      "",
      "--strict-mcp-config",
      "--setting-sources",
      "",
      "--no-session-persistence",
      "--output-format",
      "json",
      "--json-schema",
      JSON.stringify(call.schema),
    ],
    {
      ...claudeEnvOf(readClaudeLoginDir()),
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(call.maxTokens),
    },
    cwd,
    call
  );
}

interface CodexParts {
  codexHome: string;
  resolve: typeof resolveManagedCodex;
  root: string;
  verify: typeof verifyCodexBinary;
}

async function runCodex(
  call: VoiceModelCall,
  folder: string,
  cwd: string,
  { codexHome, resolve, root, verify }: CodexParts
): Promise<VoiceModelOutput> {
  if (!isThere(join(codexHome, "auth.json"))) {
    return waits("ChatGPT isn't signed in for voice.");
  }
  checkCodexHome(codexHome);
  return await duringCodexUse(root, async () => {
    const found = await resolve();
    if (!found.ok) {
      return found.kind === "missing_cli"
        ? waits(found.message)
        : refused(found.message);
    }
    const report = await verify(found.binary, {
      callerMode: "voice",
      model: call.model,
      ...(call.effort === undefined ? {} : { effort: call.effort }),
    });
    if (!report.ok) {
      return refused(`Codex failed its isolation check: ${report.detail}`);
    }
    const binary = found.binary.stagedPath;
    const reply = join(folder, "answer.txt");
    const schema = join(folder, "schema.json");
    await writeFile(schema, JSON.stringify(call.schema), { mode: 0o600 });
    const output = await withCodexCatalog(
      binary,
      call.model,
      call.timeoutMs,
      (catalog) =>
        run(
          codexVoiceArgsOf({
            binary,
            catalog,
            cwd,
            model: call.model,
            reply,
            schema,
            system: call.system,
            ...(call.effort === undefined ? {} : { effort: call.effort }),
          }),
          { ...cliEnv(), CODEX_HOME: codexHome },
          cwd,
          call
        )
    );
    const final = Bun.file(reply);
    return {
      ...output,
      final: (await final.exists()) ? await final.text() : undefined,
    };
  });
}

async function runOpenRouter(call: VoiceModelCall): Promise<VoiceModelOutput> {
  const routerKey = readRouterKey(ROUTERS.openrouter.key);
  if (routerKey === undefined || routerKey === "") {
    return waits("OpenRouter API key is not set.");
  }
  const model = openrouter.modelFor?.("main") ?? OPENROUTER_MODELS.main;
  const answer = await askRoutes({
    deadline: performance.now() + call.timeoutMs,
    images: [],
    input: call.prompt,
    llm: { effort: call.effort, engine: "openrouter", model },
    schema: call.schema,
    system: call.system,
  });
  if (answer.refusal !== undefined && answer.refusal !== "") {
    if (answer.failure === "timed_out") {
      return { status: 1, stderr: answer.refusal, stdout: "", timedOut: true };
    }
    const status =
      answer.failure?.startsWith("http_") === true
        ? Number(answer.failure.slice(5))
        : undefined;
    if (
      answer.failure === "no_key" ||
      status === 401 ||
      status === 402 ||
      status === 403
    ) {
      return waits(answer.refusal);
    }
    return {
      status: status ?? 1,
      stderr: answer.refusal,
      stdout: "",
      timedOut: false,
    };
  }
  const parsed = OpenRouterVoiceFields.safeParse(answer.fields).data;
  const costUsd =
    parsed?.spentByRouter?.openrouter?.isPriced === true
      ? parsed.spentByRouter.openrouter.costUsd
      : undefined;
  return {
    status: 0,
    stderr: "",
    stdout: JSON.stringify({
      ...(costUsd === undefined ? {} : { costUsd }),
      inputTokens: parsed?.tokens?.input ?? 0,
      outputTokens: parsed?.tokens?.output ?? 0,
      text: answer.text,
    }),
    timedOut: false,
  };
}

const OpenRouterVoiceFields = z.object({
  spentByRouter: z
    .object({
      openrouter: z
        .object({
          costUsd: z.number().optional(),
          isPriced: z.boolean().optional(),
        })
        .optional(),
    })
    .optional(),
  tokens: z
    .object({
      input: z.number().optional(),
      output: z.number().optional(),
    })
    .optional(),
});

async function runMockVoiceCall(
  mockUrl: string,
  call: VoiceModelCall
): Promise<VoiceModelOutput> {
  const stop = new AbortController();
  const timeout = AbortSignal.timeout(call.timeoutMs);
  running.add(stop);
  try {
    const result = await fetchMockCompletion(
      mockUrl,
      {
        max_tokens: call.maxTokens,
        messages: [
          { content: call.system, role: "system" },
          { content: call.prompt, role: "user" },
        ],
        meta: { engine: call.engine, schema: call.schema },
        model: call.model,
      },
      AbortSignal.any([stop.signal, timeout])
    );
    if (!result.ok) {
      return {
        status: result.status,
        stderr: result.detail,
        stdout: "",
        timedOut: false,
      };
    }
    const { inputTokens, outputTokens, text } = result;
    if (call.engine === "openrouter") {
      return {
        status: 0,
        stderr: "",
        stdout: JSON.stringify({ inputTokens, outputTokens, text }),
        timedOut: false,
      };
    }
    if (call.engine === "codex") {
      return {
        final: text,
        status: 0,
        stderr: "",
        stdout: JSON.stringify({
          type: "turn.completed",
          usage: {
            input_tokens: inputTokens,
            output_tokens: outputTokens,
          },
        }),
        timedOut: false,
      };
    }
    return {
      status: 0,
      stderr: "",
      stdout: JSON.stringify({
        is_error: false,
        result: text,
        usage: {
          input_tokens: inputTokens,
          output_tokens: outputTokens,
        },
      }),
      timedOut: false,
    };
  } catch (error) {
    if (timeout.aborted) {
      return {
        status: 1,
        stderr: "mock LLM timed out",
        stdout: "",
        timedOut: true,
      };
    }
    if (stop.signal.aborted) {
      return { status: 1, stderr: "stopped", stdout: "", timedOut: false };
    }
    const why = error instanceof Error ? error.message : String(error);
    return refused(why);
  } finally {
    running.delete(stop);
  }
}

/** Runs one call to its end. Never throws: a run that could not start says why. Nothing of it stays on disk. */
export async function runVoiceModelCall(
  call: VoiceModelCall,
  {
    claude = claudeForVoice(),
    codexHome = memoryCodexHome,
    resolve = resolveManagedCodex,
    root = CODEX_COMPONENT_ROOT,
    verify = verifyCodexBinary,
  }: Partial<CodexParts> & { claude?: string | null } = {}
): Promise<VoiceModelOutput> {
  let mockUrl: string | null;
  try {
    if (settings().aiDeferred)
      return refused("Choose an AI account in Life first.");
    mockUrl = resolveMockLlmUrl();
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return refused(why);
  }
  if (mockUrl !== null) {
    return await runMockVoiceCall(mockUrl, call);
  }
  if (call.engine === "openrouter") {
    try {
      return await runOpenRouter(call);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      return isModelPaused(error)
        ? waits("Life is waiting for your memory model.")
        : refused(why);
    }
  }
  let folder: string | undefined;
  try {
    folder = await mkdtemp(join(tmpdir(), FOLDER));
    const cwd = join(folder, "empty");
    await mkdir(cwd);
    return call.engine === "claude"
      ? await runClaude(call, cwd, claude)
      : await runCodex(call, folder, cwd, { codexHome, resolve, root, verify });
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return isCodexBusyError(error) ? waits(why) : refused(why);
  } finally {
    if (folder !== undefined) {
      await rm(folder, { force: true, recursive: true });
    }
  }
}

/** Ends every call running now, before the server exits: its run is asked again at the next start. */
export function stopVoiceModelCalls() {
  for (const call of running) {
    call.abort();
  }
}

/** Removes the folders of calls a stopped server left behind. Only at start, before the first call. */
export async function clearVoiceModelCalls(parent = tmpdir()) {
  const left = (await readdir(parent)).filter((n) => n.startsWith(FOLDER));
  await Promise.all(
    left.map((n) => rm(join(parent, n), { force: true, recursive: true }))
  );
}
