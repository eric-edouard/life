// The claude engine: `claude -p` on his Claude subscription, with no tools; and who the Claude Code program is signed in as.
import { existsSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { cliEnv } from "../../core/cli-env";
import { clock, DAY } from "../../core/clock";
import { HOME, MACHINE_DIR, WINDOWS } from "../../core/platform";
import { exec, readProgram } from "../../core/proc";
import { settings } from "../../core/settings";
import type {
  ModelCall,
  Provider,
  Quota,
  Tier,
  Tokens,
} from "../contract/model-call";
import { AI_VALUE, imageBlock, leftMs } from "../contract/model-call";
import { CLI_CALLS_AT_ONCE, runModelCli, tokenCountOf } from "./cli-engines";

const QUOTA_LINE =
  /^Current (?:session|week \(all models\)): ([\d.]+)% used(?: · day \d+ of \d+)? · resets (\w+ \d+) at (\d+)(?::(\d+))?(am|pm) \(UTC\)$/gm;
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** Subscription limits read by Claude Code itself, never an OAuth token read by Life. */
export function claudeQuotaOf(text: string, now = clock()): Quota | undefined {
  let reply: unknown;
  try {
    reply = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = z
    .object({
      local_command: z.literal("usage"),
      num_turns: z.literal(0),
      result: z.string(),
      total_cost_usd: z.literal(0),
    })
    .safeParse(reply);
  if (!parsed.success) {
    return undefined;
  }
  let fullest: Quota | undefined;
  for (const match of parsed.data.result.matchAll(QUOTA_LINE)) {
    const [, percent, date = "", hours = "", minutes = "0", meridian] = match;
    const used = Number(percent);
    const [month, day] = date.split(" ");
    const monthIndex = MONTHS.indexOf(month ?? "");
    const hour = Number(hours);
    const reset = new Date(
      Date.UTC(
        now.getUTCFullYear(),
        monthIndex,
        Number(day),
        (hour % 12) + (meridian === "pm" ? 12 : 0),
        Number(minutes)
      )
    );
    if (
      !Number.isFinite(used) ||
      used < 0 ||
      monthIndex === -1 ||
      hour < 1 ||
      hour > 12 ||
      Number(minutes) > 59 ||
      reset.getUTCMonth() !== monthIndex ||
      reset.getUTCDate() !== Number(day)
    ) {
      continue;
    }
    // Normalize the year around New Year; an expired December window stays expired in January.
    const away = reset.getTime() - now.getTime();
    if (Math.abs(away) > 183 * DAY) {
      reset.setUTCFullYear(reset.getUTCFullYear() + (away < 0 ? 1 : -1));
    }
    if (reset.getTime() > now.getTime() && (!fullest || used > fullest.used)) {
      fullest = { resetsAt: reset.toISOString(), used };
    }
  }
  return fullest;
}

/** The native installation made by Anthropic’s Windows installer. Never select an unrelated PATH shim. */
export const claudeProgram = () =>
  WINDOWS ? join(HOME, ".local", "bin", "claude.exe") : readProgram("claude");

export const claudeInstalled = (program: string) =>
  WINDOWS ? existsSync(program) : program !== "claude";

/** `cliEnv()` on the Claude Code login under `configDir` (none: its default login). */
export const claudeEnvOf = (configDir?: string): Record<string, string> => ({
  ...cliEnv(),
  ...(WINDOWS
    ? {
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        ENABLE_CLAUDEAI_MCP_SERVERS: "false",
        CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
      }
    : {}),
  ...(configDir === undefined ? {} : { CLAUDE_CONFIG_DIR: configDir }),
});

/** The login Life's own claude calls run on: the agent service's (`agentService.claudeLogin`), else Claude Code's default. */
export const readClaudeLoginDir = (): string | undefined =>
  WINDOWS
    ? join(MACHINE_DIR, "claude")
    : settings().agentService?.claudeLogin?.configDir;

/** Privacy: Claude Code asks Anthropic for usage only, with its own login; no memory text/token enters Life. Off: choose another engine. */
async function readClaudeQuota() {
  const text = await runModelCli(
    "claude",
    () => [
      claudeProgram(),
      "-p",
      "--safe-mode",
      "--no-session-persistence",
      "--tools",
      "",
      "--strict-mcp-config",
      "--setting-sources",
      "",
      "--output-format",
      "json",
      "/usage",
    ],
    {
      env: { ...claudeEnvOf(readClaudeLoginDir()), LC_ALL: "C", TZ: "UTC" },
      stdin: "",
      // It counts every local session first: 37 s on a busy Mac.
      timeoutMs: 90_000,
    }
  );
  return claudeQuotaOf(text);
}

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
  const { dir, images, input, llm, system } = call;
  const stdout = await runModelCli(
    "claude",
    () => [
      ...[claudeProgram(), "-p", "--model", llm.model, "--verbose"],
      ...(typeof llm.effort === "string" && llm.effort !== ""
        ? ["--effort", llm.effort]
        : []),
      ...["--input-format", "stream-json", "--output-format", "stream-json"],
      ...["--tools", "", "--strict-mcp-config", "--setting-sources", ""],
      ...["--no-session-persistence", "--system-prompt", system],
    ],
    {
      env: claudeEnvOf(readClaudeLoginDir()),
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
      timeoutMs: leftMs(call),
    }
  );
  if (dir !== undefined) {
    await Bun.write(join(dir, "claude.jsonl"), stdout);
  }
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

/** A model CLI's own `--version` line (Claude Code or Codex): a version probe, never a model call. */
export const readModelCliVersion = (program: string) =>
  exec([program, "--version"], { timeout: 30_000 });

/**
 * Who the Claude Code program `program` is signed in as, by its own `auth status` under `configDir` (none: its default
 * login). One that didn't answer (its timeout, a crash) is not signed in, and `isUnread`: it never said he is out.
 */
export async function readClaudeAuthStatus(
  program: string,
  configDir?: string
): Promise<{ email?: string; isUnread?: true; loggedIn: boolean }> {
  try {
    const { code, stdout } = await exec([program, "auth", "status", "--json"], {
      env: claudeEnvOf(configDir),
      timeout: 5000,
    });
    const { email, loggedIn, authMethod } = JSON.parse(stdout);
    if (typeof loggedIn !== "boolean" || (loggedIn && code !== 0)) {
      return { isUnread: true, loggedIn: false };
    }
    return {
      email: typeof email === "string" ? email : undefined,
      loggedIn: loggedIn && (!WINDOWS || authMethod === "claude.ai"),
    };
  } catch {
    return { isUnread: true, loggedIn: false };
  }
}

/** T3 names API keys, Bedrock and custom endpoints itself (other clouds have no type), then passes on whatever Claude calls
 * the plan ("max", "Claude Ultra"). So refuse what is not a personal paid plan: a list of accepted names locks out the next one. */
const isClaudeSubscription = (type: unknown) =>
  typeof type === "string" &&
  type !== "" &&
  !/api|bedrock|customendpoint|enterprise|free|team/u.test(
    type.toLowerCase().replaceAll(/[\s_-]+/gu, "")
  );

// Claude Code's models hold 200k tokens (as listed 9 Nov 2026).
export const claude: Provider = {
  ask: askClaude,
  basis: "estimatedListPriceCost",
  callsAtOnce: CLI_CALLS_AT_ONCE,
  // readProgram gives a bare name back when `Bun.which` finds nothing.
  check: async () => {
    const program = claudeProgram();
    if (!claudeInstalled(program)) {
      return { installed: false, signedIn: false };
    }
    const { isUnread, loggedIn } = await readClaudeAuthStatus(
      program,
      readClaudeLoginDir()
    );
    return {
      installed: true,
      signedIn: loggedIn,
      ...(isUnread === true && { isUnread: true as const }),
    };
  },
  contextTokens: 200_000,
  hasSubscriptionTier: true,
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
  isSetupSubscription: isClaudeSubscription,
  keys: [],
  label: "Claude",
  loginFile: () =>
    join(readClaudeLoginDir() ?? join(HOME, ".claude"), ".credentials.json"),
  models: CLAUDE_MODELS,
  programLabel: "Claude Code",
  quota: readClaudeQuota,
  setupInstanceId: "claudeAgent",
  subscriptionLabel: "Claude Pro or Max",
};
