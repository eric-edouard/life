// The claude engine: `claude -p` on his Claude subscription, with no tools; and who the Claude Code program is signed in as.
import { join } from "node:path";
import { z } from "zod";
import { cliEnv } from "../../core/platform";
import { exec, readProgram } from "../../core/proc";
import {
  AI_VALUE,
  imageBlock,
  type ModelCall,
  type Provider,
  type Tier,
  type Tokens,
} from "../model-call";
import {
  CLI_CALLS_AT_ONCE,
  modelEnv,
  runModelCli,
  tokenCountOf,
} from "./cli-engines";

const CLAUDE_MODELS: Record<Tier, string> = {
  deep: "opus",
  fast: "haiku",
  instant: "haiku",
  judge: "sonnet",
  main: "sonnet",
};

const ClaudeResult = z.object({
  is_error: z.boolean(),
  num_turns: z.number().optional(),
  result: z.string().default(""),
  usage: z.record(z.string(), z.unknown()).optional(),
});

/** claude's usage: input counts cache reads and writes too, as codex's does. */
export const claudeTokens = (u: Record<string, unknown> = {}): Tokens => ({
  cached: tokenCountOf(u.cache_read_input_tokens),
  input:
    tokenCountOf(u.input_tokens) +
    tokenCountOf(u.cache_read_input_tokens) +
    tokenCountOf(u.cache_creation_input_tokens),
  output: tokenCountOf(u.output_tokens),
});

async function askClaude(call: ModelCall) {
  const { dir, images, input, llm, system, timeoutMs } = call;
  const stdout = await runModelCli(
    "claude",
    () => [
      ...["claude", "-p", "--model", llm.model, "--verbose"],
      ...(llm.effort ? ["--effort", llm.effort] : []),
      ...["--input-format", "stream-json", "--output-format", "stream-json"],
      ...["--tools", "", "--strict-mcp-config", "--setting-sources", ""],
      ...["--no-session-persistence", "--system-prompt", system],
    ],
    {
      env: modelEnv(),
      stdin: JSON.stringify({
        message: {
          content: [
            { text: JSON.stringify(input), type: "text" },
            ...(await Promise.all(images.map(imageBlock))),
          ],
          role: "user",
        },
        type: "user",
      }),
      timeoutMs,
    }
  );
  await Bun.write(join(dir, "claude.jsonl"), stdout);
  // A stream of events, the result last.
  const res = ClaudeResult.parse(
    JSON.parse(stdout.trim().split("\n").at(-1) ?? "")
  );
  const fields = {
    // No usage, no tokens: a spend without them is not reported, never zero.
    tokens: res.usage ? claudeTokens(res.usage) : undefined,
    turns: res.num_turns,
    usage: res.usage,
  };
  return {
    fields,
    ...(res.is_error && {
      failure: "cli_error",
      refusal: `claude reported an error: ${res.result.slice(-300)}`,
    }),
    text: res.result,
  };
}

/**
 * Who the Claude Code program `program` is signed in as, by its own `auth status` under `configDir` (none: its default
 * login); any failure is signed out.
 */
export async function readClaudeAuthStatus(
  program: string,
  configDir?: string
): Promise<{ email?: string; loggedIn: boolean }> {
  try {
    const { stdout } = await exec([program, "auth", "status", "--json"], {
      env: {
        ...cliEnv(),
        ...(configDir ? { CLAUDE_CONFIG_DIR: configDir } : {}),
      },
      timeout: 5000,
    });
    const { email, loggedIn } = JSON.parse(stdout);
    return {
      email: typeof email === "string" ? email : undefined,
      loggedIn: loggedIn === true,
    };
  } catch {
    return { loggedIn: false };
  }
}

// Claude Code's models hold 200k tokens (as listed 9 Nov 2026).
export const claude: Provider = {
  ask: askClaude,
  callsAtOnce: CLI_CALLS_AT_ONCE,
  // readProgram gives a bare name back when `Bun.which` finds nothing.
  check: async () => {
    const program = readProgram("claude");
    return {
      claudeFound: program !== "claude",
      claudeSignedIn: (await readClaudeAuthStatus(program)).loggedIn,
    };
  },
  contextTokens: 200_000,
  host: "api.anthropic.com",
  integration: {
    privacy:
      "What Life reads goes to Anthropic through your Claude subscription, by the Claude Code app on this computer.",
    requirements: [
      { kind: "install", what: "claude_code" },
      { kind: "sign_in", with: "claude" },
    ],
    value: AI_VALUE,
  },
  keys: [],
  label: "Claude",
  models: CLAUDE_MODELS,
};
