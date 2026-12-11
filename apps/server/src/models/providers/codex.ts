// The codex engine: `codex exec` on his ChatGPT subscription, with no tools, from a home of Life's own; and how full
// his Codex plan is.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { cliEnv } from "../../core/cli-env";
import { LIFE_CODE_DIR } from "../../core/paths";
import { CODEX, MACHINE_DIR } from "../../core/platform";
import { firstLine } from "../../core/proc";
import type { Quota } from "../model-call";
import type { ModelCall, Provider, Tier, Tokens } from "../model-call";
import { AI_VALUE, add, failureOf, NONE } from "../model-call";
import { CLI_CALLS_AT_ONCE, runModelCli, tokenCountOf } from "./cli-engines";

// Same model as the voice server. Older codex clients reject it, and this Mac has several (an
// nvm global, a broken /usr/local one, the app's bundled one), so Life runs the version pinned in package.json, natively
// (launchd has no node).
const SOL: Record<Tier, string> = {
  deep: "gpt-6.1-sol",
  fast: "gpt-6.1-sol",
  instant: "gpt-6.1-sol",
  judge: "gpt-6.1-sol",
  main: "gpt-6.1-sol",
};
const CODEX_BIN = join(LIFE_CODE_DIR, CODEX);
// Codex always loads AGENTS.md from its home, and no flag turns that off, so Life has its own home with a login of
// its own (`CODEX_HOME=<this> codex login --device-auth`, once) and no instruction files. The repo's own AGENTS.md is
// kept out by running in an empty temp folder and `project_doc_max_bytes=0`; `skills.include_instructions=false` drops
// the skills catalog.
export const CODEX_HOME = join(MACHINE_DIR, "codex");
/** Codex's reasoning effort by tier. */
const CODEX_EFFORT: Record<Tier, string> = {
  deep: "high",
  fast: "low",
  instant: "low",
  judge: "medium",
  main: "medium",
};
// Everything codex could call besides the model itself: recorded speech gets no tools, plugins or memory.
const CODEX_TOOLS = ["shell_tool", "unified_exec", "code_mode_host"];
// A second Life's Codex agents keep code mode for their connector, but no shell or sleep tool.
export const CODEX_AGENT_OFF = ["shell_tool", "unified_exec", "sleep_tool"];
export const CODEX_OFF =
  "plugins apps browser_use browser_use_external computer_use image_generation multi_agent hooks goals in_app_browser skill_search tool_suggest memories".split(
    " "
  );

/** codex's `--json` events: the tokens of each `turn.completed`, summed. */
export function codexTokens(jsonl: string): Tokens {
  return jsonl
    .split("\n")
    .flatMap((l) => {
      try {
        const e = JSON.parse(l);
        return e?.type === "turn.completed" ? [e.usage ?? {}] : [];
      } catch {
        return [];
      }
    })
    .reduce(
      (t, u) =>
        add(t, {
          cached: tokenCountOf(u.cached_input_tokens),
          input: tokenCountOf(u.input_tokens),
          output: tokenCountOf(u.output_tokens),
        }),
      NONE
    );
}

// A TOML basic string for `-c key=value`; JSON's escapes are TOML's, bar a raw DEL.
const toml = (s: string) => JSON.stringify(s).replaceAll("\u007f", "");

async function askCodex(call: ModelCall) {
  const { dir, images, input, llm, system, timeoutMs } = call;
  if (!(await Bun.file(join(CODEX_HOME, "auth.json")).exists())) {
    // codex refuses a CODEX_HOME that doesn't exist, even to log in.
    await mkdir(CODEX_HOME, { recursive: true });
    throw failureOf(
      "no_key",
      `codex has no login in ${CODEX_HOME}: run CODEX_HOME="${CODEX_HOME}" codex login --device-auth`
    );
  }
  const reply = join(dir, "codex.txt");
  const events = await runModelCli(
    "codex",
    (cwd) => [
      // The pinned binary, read-only, and none of the extras (CODEX_OFF).
      ...[CODEX_BIN, "exec", "--skip-git-repo-check", "-s", "read-only"],
      ...["-C", cwd, "-m", llm.model],
      ...CODEX_OFF.flatMap((f) => ["--disable", f]),
      ...["-", "--ephemeral", "--ignore-user-config", "--ignore-rules"],
      ...[
        `model_reasoning_effort=${toml(llm.effort ?? "medium")}`,
        `developer_instructions=${toml(system)}`,
        "project_doc_max_bytes=0",
        'web_search="disabled"',
        "skills.bundled.enabled=false",
        "skills.include_instructions=false",
      ].flatMap((c) => ["-c", c]),
      ...CODEX_TOOLS.flatMap((f) => ["--disable", f]),
      ...["--json", "-o", reply],
      ...images.map((i) => `--image=${i}`),
    ],
    {
      env: { ...cliEnv(), CODEX_HOME },
      stdin: JSON.stringify(input),
      timeoutMs,
    }
  );
  return {
    fields: {
      tokens: events.includes('"turn.completed"')
        ? codexTokens(events)
        : undefined,
    },
    text: await Bun.file(reply).text(),
  };
}

const RateWindow = z.object({
  resetsAt: z.number().nullish(),
  usedPercent: z.number(),
});
const RateLimits = z.object({
  result: z.object({
    rateLimits: z.object({
      primary: RateWindow.nullish(),
      secondary: RateWindow.nullish(),
    }),
  }),
});
// The app-server's JSON-RPC (`codex app-server generate-json-schema`): initialized first, then the one read.
const READ_LIMITS = `{"id":1,"method":"initialize","params":{"clientInfo":{"name":"life","version":"1"}}}
{"method":"initialized"}
{"id":2,"method":"account/rateLimits/read"}
`;

/** The quota in the app-server's answer to `account/rateLimits/read`; undefined for no window or no answer. */
export function quotaOf(reply = ""): Quota | undefined {
  try {
    const { primary, secondary } = RateLimits.parse(JSON.parse(reply)).result
      .rateLimits;
    const [w] = [primary, secondary]
      .flatMap((x) => (x ? [x] : []))
      .sort((a, b) => b.usedPercent - a.usedPercent);
    return (
      w && {
        resetsAt: w.resetsAt ? new Date(w.resetsAt * 1000).toISOString() : null,
        used: w.usedPercent,
      }
    );
  } catch {
    // No answer, or not this one: unread.
  }
  return undefined;
}

/** His Codex plan's usage, from Codex's app-server. */
const codexQuota = async () =>
  quotaOf(
    await firstLine(
      [CODEX_BIN, "app-server"],
      READ_LIMITS,
      (l) => JSON.parse(l).id === 2,
      { env: { ...cliEnv(), CODEX_HOME }, timeout: 15_000 }
    )
  );

// ponytail: Sol's 272k context is a guess, read it if codex runs Life.
export const codex: Provider = {
  ask: askCodex,
  basis: "equivalent",
  callsAtOnce: CLI_CALLS_AT_ONCE,
  contextTokens: 272_000,
  effort: CODEX_EFFORT,
  host: "chatgpt.com",
  integration: {
    privacy:
      "What Life reads goes to OpenAI through your ChatGPT subscription, by the Codex app on this computer.",
    requirements: [],
    value: AI_VALUE,
  },
  keys: [],
  label: "Codex",
  models: SOL,
  quota: codexQuota,
  runtime: "codex",
};
