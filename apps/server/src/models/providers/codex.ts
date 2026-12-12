// The codex engine: `codex exec` on his ChatGPT subscription, with no tools, from a home of Life's own; and how full
// his Codex plan is.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { cliEnv } from "../../core/cli-env";
import { LIFE_CODE_DIR } from "../../core/paths";
import { CODEX, isOwnLife, MACHINE_DIR } from "../../core/platform";
import { exec, firstLine, readProgram } from "../../core/proc";
import type { ModelCall, Provider, Quota, Tier, Tokens } from "../model-call";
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

/** His CLI uses its own login. A second Life and the bundled memory engine share Life's private home. */
type LoginEnv = Record<string, string>;
export const codexLoginEnvOf: (isOwn: boolean, env?: LoginEnv) => LoginEnv = (
  isOwn,
  env = cliEnv()
): LoginEnv => (isOwn ? env : { ...env, CODEX_HOME });

const LOGIN_ERROR_CHARS = 200;

/**
 * Codex's `Runtime.block`: why `<program> login status` fails in the home its sessions run on (his, or Life's own for a
 * second Life), none once signed in. A probe that times out (a loaded Mac) is no sign-out: none, and a Codex that really
 * hangs fails its launch with its own reason.
 */
export async function readCodexBlock(
  program: string,
  isOwn: boolean,
  timeout = 5000
) {
  const r = await exec([program, "login", "status"], {
    env: codexLoginEnvOf(isOwn),
    timeout,
  });
  return r.code === 0 || r.timedOut
    ? undefined
    : `codex login status: ${(r.stdout + r.stderr).trim().slice(-LOGIN_ERROR_CHARS) || r.code}`;
}

/** Setup checks each distinct login. Codex opens the browser itself. No login output is forwarded. */
export const signInCodex: () => Promise<0 | 1> = async (): Promise<0 | 1> => {
  const program = readProgram("codex");
  if (program === "codex") {
    return 1;
  }
  await mkdir(CODEX_HOME, { recursive: true, mode: 0o700 });
  const isSignedIn = async (cli: string, isOwn: boolean): Promise<boolean> => {
    const env = codexLoginEnvOf(isOwn);
    const status = await exec([cli, "login", "status"], {
      env,
      timeout: 15_000,
    });
    if (status.timedOut) {
      return false;
    }
    return (
      status.code === 0 ||
      (await exec([cli, "login"], { env, timeout: 600_000 })).code === 0
    );
  };
  return (await isSignedIn(program, isOwnLife())) &&
    (await isSignedIn(CODEX_BIN, false))
    ? 0
    : 1;
};

// ponytail: Sol's 272k context is a guess, read it if codex runs Life.
export const codex: Provider = {
  ask: askCodex,
  check: async () => ({
    installed: await Bun.file(CODEX_BIN).exists(),
    signedIn: (await readCodexBlock(CODEX_BIN, false)) === undefined,
  }),
  basis: "equivalent",
  callsAtOnce: CLI_CALLS_AT_ONCE,
  contextTokens: 272_000,
  effort: CODEX_EFFORT,
  host: "chatgpt.com",
  integration: {
    privacy:
      "What Life reads goes to OpenAI through your ChatGPT subscription, by the Codex app on this computer.",
    requirements: [
      { kind: "install", what: "codex" },
      { kind: "sign_in", with: "codex" },
    ],
    value: AI_VALUE,
  },
  keys: [],
  label: "Codex",
  models: SOL,
  quota: codexQuota,
  runtime: "codex",
};
