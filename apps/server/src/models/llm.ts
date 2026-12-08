// What every model step shares: run one headless call, getting back its JSON reply, with no tools, on the owner's
// engine (its provider in `providers/`: `claude -p` or `codex exec` on his subscriptions, or an API router: OpenRouter,
// allmodels); and how full his Codex quota is.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { log } from "../core/log";
import { errorOf, fromModel } from "../core/log-line";
import { CHARS_PER_TOKEN, Engine } from "../core/names";
import { OWNER_DATA_DIR } from "../core/paths";
import { isOwnLife } from "../core/platform";
import { readProgram } from "../core/proc";
import { settings } from "../core/settings";
import {
  type Answer,
  type AskOnceOptions,
  extractJson,
  failureOf,
  type Llm,
  type Provider,
  type Tier,
} from "./model-call";
import { promptNameOf, promptText } from "./prompt-parts";
import {
  allmodels,
  creditsNow,
  OPENROUTER_CHEAP_HOSTS,
  OPENROUTER_FAST_HOSTS,
  OPENROUTER_MODELS,
  openrouter,
} from "./providers/api-engines";
import { claude, readClaudeAuthStatus } from "./providers/claude";
import { codex } from "./providers/codex";
import type { Quota } from "./quota";
import { MAX_TOKENS, routesOf } from "./routers";

/**
 * The engine he chose at `init`; a Life set up before `init --engine` keeps the old default, claude (a test run's
 * settings name claude, so no test reaches Codex).
 */
export const readEngine = ({ engine } = settings()): Engine =>
  engine ?? "claude";

/**
 * `LIFE_LLM=engine/model[/effort]`: one process's model for every tier, set by the bench for a candidate and for its
 * judge (`scripts/bench.ts`), never by launchd. Refused on his own data: what is written there comes from his engine.
 */
export function llmOverride(
  set = process.env.LIFE_LLM,
  data = OWNER_DATA_DIR
): Llm | undefined {
  if (!set) {
    return;
  }
  if (isOwnLife(data)) {
    throw new Error(
      "LIFE_LLM is for a copy of the data (LIFE_OWNER_DATA_DIR), never his own"
    );
  }
  const [engine = "", ...rest] = set.split("/");
  const effort = EFFORTS.includes(rest.at(-1) ?? "") ? rest.pop() : undefined;
  if (rest.length === 0) {
    throw new Error(`LIFE_LLM is engine/model[/effort], not ${set}`);
  }
  return { effort, engine: Engine.parse(engine), model: rest.join("/") };
}

/** An `Llm` as `LIFE_LLM` names it, `engine/model[/effort]`: for `LIFE_LLM`, the log and the nightly email. */
export const llmSpec = (l: Llm) =>
  [l.engine, l.model, l.effort].filter(Boolean).join("/");

const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/** OpenRouter routing speed for pi sessions: `fast` (interactive and its follow-throughs) or `cheap` (background). */
export type RouteSpeed = "cheap" | "fast";

/**
 * What a turn that answers him thinks at on the agents' one model (the main session's ask; the delivery gate's call):
 * lower than a background turn's (`piRouteOf().effort`), so his answer comes fast (the v4 plan, bundle C).
 */
export const ASK_EFFORT = "low";

/**
 * The context a desk agent's session holds before it compacts, on every runtime (the owner's word of 4 Dec 2026: 300k,
 * not 200k). What derives from an agent's window (pi's compaction, a tool result kept out, a move's delta) reads it.
 */
export const AGENT_CONTEXT_TOKENS = 300_000;

/** An agent's window on a model of `modelWindow` tokens: `AGENT_CONTEXT_TOKENS`, or the model's own when smaller. */
export const agentWindowOf = (modelWindow: number) =>
  Math.min(modelWindow, AGENT_CONTEXT_TOKENS);

/**
 * What the desk's pi agents run on (the owner's decisions of 22 Nov 2026, `docs/plans/pi-runtime.md`, and #1931): the
 * memory's main-tier OpenRouter model and effort, on its zero-retention hosts — `fast` (priority hosts, falling back
 * to cheap) for interactive sessions and their follow-throughs, `cheap` for background sessions.
 */
export function piRouteOf(speed: RouteSpeed = "cheap") {
  const [base] = routesOf(OPENROUTER_MODELS.main, "openrouter").filter(
    (r) => r.router === "openrouter"
  );
  if (!base) {
    throw new Error("the OpenRouter engine names no OpenRouter host");
  }
  const hosts = (
    speed === "fast" ? OPENROUTER_FAST_HOSTS : OPENROUTER_CHEAP_HOSTS
  ).split(",");
  return {
    contextTokens: agentWindowOf(PROVIDERS.openrouter.contextTokens),
    effort: base.effort,
    hosts,
    model: base.model,
  };
}

/** Read once at the start of a run, so the engine cannot change halfway through it. */
export function llmFor(tier: Tier, engine = readEngine()): Llm {
  const p = PROVIDERS[engine];
  return (
    llmOverride() ?? { effort: p.effort?.[tier], engine, model: p.models[tier] }
  );
}

/** Recorded on everything a model made; the engine stays out of the cache key, so switching engines re-runs nothing. */
export const stamp = (
  llm: Llm,
  prompt: string,
  run: string,
  on: readonly string[] = []
) => ({
  engine: llm.engine,
  model: llm.model,
  prompt: promptNameOf(prompt, on),
  run,
});

/** Every model provider, one entry each. */
const PROVIDERS: Record<Engine, Provider> = {
  allmodels,
  claude,
  codex,
  openrouter,
};

/**
 * His Codex plan's usage, read from Codex's app-server (no model call, no quota spent) and logged, unread too, so the
 * last line is the last reading: undefined when this process's calls (on `engine`, his setting unless a bench says) don't go to Codex, Codex doesn't answer, or the
 * engine setting is corrupt (the night's own calls fail on it, loudly). Never throws.
 */
export async function quota(engine?: Engine) {
  if (!hasQuota(engine)) {
    return;
  }
  let q: Quota | undefined;
  try {
    q = await PROVIDERS[llmFor("main", engine).engine].quota?.();
  } catch {
    // Unread.
  }
  log("quota.read", { ...q });
  return q;
}

/** How many calls of `llm`'s engine run at once. */
export const callsAtOnceOf = (llm: Llm) => PROVIDERS[llm.engine].callsAtOnce;

/** An engine's label and its terms as an integration, for the integration read. */
export const providerOf = (engine: Engine) => {
  const { integration, label } = PROVIDERS[engine];
  return { integration, label };
};

/**
 * Characters of input one call of `llm` can take: its context less room for the answer (the API engines' cap, taken
 * for the CLI engines too), at `CHARS_PER_TOKEN` (a margin that covers the prompt). What a step reads whole is held
 * to it, never to a number of its own.
 */
export const callCharsOf = (llm: Llm) =>
  (PROVIDERS[llm.engine].contextTokens - MAX_TOKENS) * CHARS_PER_TOKEN;

/**
 * Whether Life is online: `engine`'s provider (his main engine's, unless said) answers at all (any HTTP status) within
 * 5 s. Offline (travelling, a VPN down) nothing Life schedules can work. The request carries no key and no text.
 */
export const isOnline = (engine = llmFor("main").engine) =>
  fetch(`https://${PROVIDERS[engine].host}`, {
    method: "HEAD",
    signal: AbortSignal.timeout(5000),
  }).then(
    () => true,
    () => false
  );

/**
 * What the AI integration's requirements read, once for the integration read. It checks that the Claude Code program is
 * on this Mac and signed in (only when `engine`'s terms ask for them), that each key it takes is set, that the OpenRouter
 * balance is above zero (only when its terms ask for it) and that its host answers. The credits call carries only the
 * key, to the provider already in use.
 */
export async function readEngineCheck(engine = readEngine()) {
  const { integration, host } = PROVIDERS[engine];
  const isClaude = integration.requirements.some(
    (r) =>
      (r.kind === "install" && r.what === "claude_code") ||
      (r.kind === "sign_in" && r.with === "claude")
  );
  const wantsCredits = integration.requirements.some(
    (r) => r.kind === "credits"
  );
  // readProgram gives a bare name back when `Bun.which` finds nothing.
  const program = isClaude ? readProgram("claude") : "claude";
  return {
    claudeFound: !isClaude || program !== "claude",
    claudeSignedIn: !isClaude || (await readClaudeAuthStatus(program)).loggedIn,
    credits: wantsCredits ? await creditsNow() : null,
    host,
    // Each key it takes, the page where it is made, and whether it is set.
    keys: PROVIDERS[engine].keys.map((k) => ({
      ...k,
      set: Boolean(process.env[k.name]),
    })),
    online: await isOnline(engine),
  };
}

/** The keys each engine takes, by engine: the engine check lists them, and `life sign-in` names OpenRouter's. */
export const engineKeys = () =>
  Object.fromEntries(
    Object.entries(PROVIDERS).map(([e, p]) => [e, p.keys.map((k) => k.name)])
  );

/**
 * Whether this process's calls (on `engine`, his setting unless a bench says) go to an engine with a quota to read (his
 * Codex plan); `quota` and `metered` read one only then. The others count only tokens.
 */
export const hasQuota = (engine?: Engine) =>
  PROVIDERS[llmFor("main", engine).engine].quota !== undefined;

/**
 * One shot with no tools, no MCP servers and no CLAUDE.md: `prompts/<prompt>.md` is the whole system prompt and
 * `input` (as JSON) the whole user message. Code assembles everything the model sees, so the call stays small.
 * `context` (as JSON) is appended to the system prompt: the same for every call of a run, so it is cached.
 * The input and the reply are kept in `dir`, so anything made from a call can be checked against exactly what the
 * model read. `images` (JPEG or PNG paths) follow the input, in order. Returns the reply's JSON; every call, failed or
 * not, is one `model.run` line, with what it read (`reads`, by source: a call that names none is refused before it is
 * made) and, through a router, what each router it tried took (`spentByRouter`: dollars, tokens, whether every try was priced).
 */
export async function askOnce(
  opts: AskOnceOptions,
  retried = false
): Promise<unknown> {
  const { dir, llm, reads } = opts;
  if (!Object.values(reads).some((n) => (n ?? 0) > 0)) {
    throw new Error(
      `a model call names what it reads: ${opts.prompt} named nothing`
    );
  }
  const context =
    opts.context === undefined
      ? ""
      : `\n\n<context>\n${JSON.stringify(opts.context)}\n</context>\n`;
  const system = `${promptText(opts.prompt, opts.callParts)}${context}`;
  const made = {
    ...stamp(llm, opts.prompt, opts.run, opts.callParts),
    effort: llm.effort,
    reads,
  };
  await mkdir(dir, { recursive: true });
  await Bun.write(join(dir, "input.json"), JSON.stringify(opts.input, null, 1));
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  let fields: Answer["fields"];
  try {
    const answer = await PROVIDERS[llm.engine].ask({
      dir,
      images: opts.images ?? [],
      input: opts.input,
      llm,
      system,
      timeoutMs: opts.timeoutMs,
    });
    ({ fields } = answer);
    if (answer.refusal) {
      throw failureOf(answer.failure ?? "refused", answer.refusal);
    }
    const json = extractJson(answer.text);
    log("model.run", { ...made, ...fields, ms: ms(), ok: true });
    return json;
  } catch (e) {
    // What failed here is the model's or its provider's: its words can echo the call, so every log keeps its type only.
    log("model.run", {
      ...made,
      ...fields,
      ...errorOf(fromModel(e)),
      ms: ms(),
      ok: false,
    });
    // Marked, so every catch above logs it by its type too (a thrown string becomes such an error).
    if (
      opts.timeoutMs &&
      e instanceof Error &&
      e.name === "timed_out" &&
      !retried
    ) {
      return askOnce(opts, true);
    }
    throw fromModel(e);
  }
}
