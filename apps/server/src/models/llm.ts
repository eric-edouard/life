// What every model step shares: run one headless call, getting back its JSON reply, with no tools, on the owner's
// engine (its provider in `providers/`: `claude -p` or `codex exec` on his subscriptions, or OpenRouter); and how full his Codex quota is.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import { clock, DAY, MIN } from "../core/clock";
import type { BuiltinEngine } from "../core/engine";
import { BUILTIN_ENGINES, CHARS_PER_TOKEN, Engine } from "../core/engine";
import { readFileStamp } from "../core/file-stamp";
import { readJson, writeJson } from "../core/files";
import { digest } from "../core/hash";
import { log, timedLocalModel } from "../core/log";
import { errorOf, fromModel } from "../core/log-line";
import { MEMORY_QUOTA_STATE, OWNER_DATA_DIR } from "../core/paths";
import { isOwnLife } from "../core/platform";
import { readProgram } from "../core/proc";
import { settings } from "../core/settings";
import type {
  Answer,
  AskOnceOptions,
  Llm,
  Provider,
  ProviderCheck,
  Quota,
  Tier,
} from "./contract/model-call";
import {
  AI_VALUE,
  extractJson,
  failureOf,
  leftMs,
} from "./contract/model-call";
import { fetchMockCompletion, resolveMockLlmUrl } from "./mock-url";
import { promptNameOf, promptText } from "./prompt-parts";
import { openrouter } from "./providers/api-engines";
import { MAX_TOKENS, readRouterKey, routesOf } from "./providers/api-routes";
import { claude, claudeInstalled, claudeProgram } from "./providers/claude";
import { codex } from "./providers/codex/codex";
import type { LocalPhotoCall } from "./providers/local-photo";
import { askLocalPhoto } from "./providers/local-photo";
import { openRouterLimits } from "./providers/openrouter-catalog";
/**
 * The engine he chose at `init`; a Life set up before `init --engine` keeps the old default, claude (a test run's
 * settings name claude, so no test reaches Codex).
 */
export const readEngine = (
  { engine }: { engine?: Engine } = settings()
): Engine => engine ?? "claude";

/**
 * `LIFE_LLM=engine/model[/effort]`: one process's model for every tier, set by the bench for a candidate and for its
 * judge (`scripts/bench/bench.ts`), never by launchd. Refused on his own data: what is written there comes from his engine.
 */
export function llmOverride(
  set = process.env.LIFE_LLM,
  data = OWNER_DATA_DIR
): Llm | undefined {
  if (typeof set !== "string" || set === "") {
    return undefined;
  }
  if (isOwnLife(data)) {
    throw new Error(
      "LIFE_LLM is for a copy of the data (LIFE_OWNER_DATA_DIR), never his own"
    );
  }
  const [engine = "", ...rest] = set.split("/");
  const effort = EFFORTS.has(rest.at(-1) ?? "") ? rest.pop() : undefined;
  if (rest.length === 0) {
    throw new Error(`LIFE_LLM is engine/model[/effort], not ${set}`);
  }
  const parsedEngine = Engine.parse(engine);
  requireProvider(parsedEngine);
  return { effort, engine: parsedEngine, model: rest.join("/") };
}

/** An `Llm` as `LIFE_LLM` names it, `engine/model[/effort]`: for `LIFE_LLM`, the log and the nightly email. */
export const llmSpec = (l: Llm) =>
  [l.engine, l.model, l.effort].filter(Boolean).join("/");

const EFFORTS = new Set([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

/** The engine a person's portrait is drawn on (`portraitEngine`), else his main one. */
export const readPortraitEngine = (from = settings()): Engine =>
  from.portraitEngine ?? readEngine(from);

/**
 * Read once at the start of a run, so the engine cannot change halfway through it. `isTierPinned`: a step that is worth
 * nothing below its tier keeps it, whatever `memoryTier` says of the others.
 */
export function llmFor(
  tier: Tier,
  engine = readEngine(),
  { isTierPinned = false }: { isTierPinned?: boolean } = {}
): Llm {
  const p = requireProvider(engine);
  let resolvedTier = tier;
  if (
    !isTierPinned &&
    p.hasSubscriptionTier === true &&
    tier !== "judge" &&
    tier !== "instant"
  ) {
    // The cheapest by default (the owner, 21 Dec 2026); a dearer level is the user's own pick.
    resolvedTier = settings().memoryTier ?? "fast";
  }
  const model = p.modelFor ? p.modelFor(resolvedTier) : p.models[resolvedTier];
  return (
    llmOverride() ?? {
      effort: p.effort?.[resolvedTier],
      engine,
      model,
    }
  );
}

/**
 * The main session's own model for a single call outside it, so what he reads at once (a chat's translation) is as good as
 * Ask Life without being a turn of it (his ask of 23 Dec 2026). A main session on a provider Life can't call by itself
 * leaves his engine's judge, its strongest one.
 */
export function mainSessionLlm(service = settings().agentService): Llm {
  const picked = service?.roleSelections?.main ?? service?.defaultSelection;
  const engine = ENGINE_OF_INSTANCE.get(picked?.instanceId ?? "");
  const model =
    picked?.model ??
    service?.instanceDefaults?.[picked?.instanceId ?? ""]?.model;
  const judge = llmFor("judge", engine);
  // API engines require routed model specs (`router:model@hosts=effort`), not bare Pi catalog slugs.
  return engine !== undefined &&
    engine !== "openrouter" &&
    model !== undefined &&
    !llmOverride()
    ? { ...judge, model }
    : judge;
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
export const PROVIDERS: Record<BuiltinEngine, Provider> = {
  claude,
  codex,
  openrouter,
};

const providerFor = (engine: string): Provider | undefined =>
  Object.hasOwn(PROVIDERS, engine)
    ? (PROVIDERS as Record<string, Provider>)[engine]
    : undefined;

export const hasModelProvider = (engine = readEngine()) =>
  providerFor(engine) !== undefined;

const requireProvider = (engine: Engine): Provider => {
  const p = providerFor(engine);
  if (!p) {
    throw new Error(`unknown engine: ${engine}`);
  }
  return p;
};

/** The T3 instances whose provider Life can also call by itself, and the engine that does. */
const ENGINE_OF_INSTANCE = new Map<string, Engine>(
  BUILTIN_ENGINES.flatMap((engine) => {
    const id = PROVIDERS[engine].setupInstanceId;
    return id !== undefined ? [[id, engine] as const] : [];
  })
);

/** The model provider corresponding to a T3 setup instance id, if any. */
export const providerBySetupInstance = (
  instanceId: string | undefined
):
  | (Provider & { setupInstanceId: "claudeAgent" | "codex" | "pi" })
  | undefined =>
  instanceId === undefined
    ? undefined
    : Object.values(PROVIDERS).find(
        (
          p
        ): p is Provider & {
          setupInstanceId: "claudeAgent" | "codex" | "pi";
        } => p.setupInstanceId === instanceId
      );

/** Fast synchronous check of whether the external CLI binary required by a T3 agent instance is installed. */
export const isAgentCliInstalled = (
  instanceId: string | undefined
): boolean => {
  if (instanceId === undefined || instanceId === "") {
    return true;
  }
  if (instanceId === "claudeAgent" || instanceId.startsWith("claudeAgent:")) {
    return claudeInstalled(claudeProgram());
  }
  if (instanceId === "codex" || instanceId.startsWith("codex:")) {
    return readProgram("codex") !== "codex";
  }
  return true;
};

/** Whether all required API keys for `engine` are configured (without making any network call). */
export const hasRequiredKeys = (engine: Engine) =>
  requireProvider(engine)
    .keys.filter((k) => k.optional !== true)
    .every((k) => readRouterKey(k.name) !== undefined);

// Detect changes of login directory or credential file without reading credentials. Only fresh probes admit work.
export function readMemoryLoginStamp(engine: Engine) {
  if (!hasQuota(engine)) return undefined;
  const file = requireProvider(engine).loginFile?.();
  if (file === undefined) return undefined;
  return digest("sha256", JSON.stringify([file, readFileStamp(file)]), 32);
}

const StoredMemoryQuota = z.object({
  login: z.string(),
  at: z.iso.datetime(),
  engine: Engine,
  quota: z
    .object({
      resetsAt: z.string().nullable(),
      used: z.number().finite(),
    })
    .nullable(),
});

/**
 * Latest subscription quota reading recorded by `quota()` for `engine`, from `MEMORY_QUOTA_STATE` (O(1), no log scan,
 * no subprocess). Unread measurements overwrite prior readings with `null`; expired resets and other engines return
 * undefined.
 */
export function readLatestMemoryQuota(
  engine: Engine,
  now = clock(),
  path = MEMORY_QUOTA_STATE
): Quota | undefined {
  if (!hasQuota(engine)) {
    return undefined;
  }
  const parsed = StoredMemoryQuota.safeParse(readJson(path));
  if (
    !parsed.success ||
    parsed.data.engine !== engine ||
    parsed.data.login !== readMemoryLoginStamp(engine)
  ) {
    return undefined;
  }
  const { at, quota: stored } = parsed.data;
  if (stored === null || Date.parse(at) + DAY <= now.getTime()) {
    return undefined;
  }
  if (stored.resetsAt !== null) {
    const resetMs = Date.parse(stored.resetsAt);
    return Number.isFinite(resetMs) && resetMs > now.getTime()
      ? stored
      : undefined;
  }
  return stored;
}

/**
 * His selected subscription plan's usage, read by its provider (no model call, no quota spent) and logged, unread too, so the
 * last line is the last reading: undefined when this process's calls (on `engine`, his setting unless a bench says) have no subscription quota reader, its program does not answer, or the
 * engine setting is corrupt (the night's own calls fail on it, loudly). Never throws.
 */
export async function quota(engine?: Engine) {
  if (!hasQuota(engine)) {
    return undefined;
  }
  const resolved = llmFor("main", engine).engine;
  const login = readMemoryLoginStamp(resolved);
  let q: Quota | undefined;
  try {
    q = await requireProvider(resolved).quota?.();
  } catch {
    // Unread.
  }
  if (login !== readMemoryLoginStamp(resolved)) q = undefined;
  log("quota.read", { engine: resolved, ...q });
  try {
    writeJson(MEMORY_QUOTA_STATE, {
      at: clock().toISOString(),
      engine: resolved,
      login,
      quota: q ?? null,
    });
  } catch {
    // Best-effort cache for overview reads; never break callers.
  }
  return q;
}

/** How many calls of `llm`'s engine run at once. */
export const callsAtOnceOf = (llm: Llm) =>
  requireProvider(llm.engine).callsAtOnce;

/** An engine's label and its terms as an integration, for the integration read. */
export const providerOf = (engine: Engine) => {
  const {
    accountLabel,
    defaultMemoryStatus,
    defaultMonthlyBudgetUsd,
    hasSpeedRouting,
    hasSubscriptionTier,
    integration,
    isPrepaid,
    label,
    pricedAs,
  } = requireProvider(engine);
  return {
    accountLabel,
    defaultMemoryStatus,
    defaultMonthlyBudgetUsd,
    hasSpeedRouting,
    hasSubscriptionTier,
    integration,
    isPrepaid,
    label,
    pricedAs,
  };
};

/** Saved choices can outlive a provider. Settings must still open so the owner can replace it. */
export function providerStatusOf(
  engine: Engine
): Partial<ReturnType<typeof providerOf>> &
  Pick<Provider, "label" | "integration"> {
  if (providerFor(engine)) return providerOf(engine);
  return {
    label: "Unavailable",
    defaultMemoryStatus: "Choose an AI account",
    integration: {
      privacy: "This account is unavailable. Choose an AI account in Settings.",
      requirements: [],
      value: AI_VALUE,
    },
  };
}

/** A model engine's billing basis; an unknown log provider is not a model engine. */
export const billingBasisOf = (name: string) => providerFor(name)?.basis;

/**
 * Characters of input one call of `llm` can take: its context less room for the answer (the API engines' cap, taken
 * for the CLI engines too), at `CHARS_PER_TOKEN` (a margin that covers the prompt). What a step reads whole is held
 * to it, never to a number of its own.
 */
export function callCharsOf(llm: Llm) {
  const route =
    llm.engine === "openrouter"
      ? routesOf(llm.model, llm.engine)[0]
      : undefined;
  if (route) {
    const { context, output } = openRouterLimits(route.model);
    return (context - output) * CHARS_PER_TOKEN;
  }
  return (
    (requireProvider(llm.engine).contextTokens - MAX_TOKENS) * CHARS_PER_TOKEN
  );
}

/**
 * Whether Life is online: `engine`'s provider (his main engine's, unless said) answers at all (any HTTP status) within
 * 5 s. Offline (travelling, a VPN down) nothing Life schedules can work. The request carries no key and no text.
 */
export const isModelProviderReachable = (engine?: Engine) =>
  settings().aiDeferred || (engine === undefined && !hasModelProvider())
    ? Promise.resolve(false)
    : fetch(
        `https://${requireProvider(engine ?? llmFor("main").engine).host}`,
        {
          method: "HEAD",
          signal: AbortSignal.timeout(5000),
        }
      ).then(
        () => true,
        () => false
      );

/**
 * What the AI integration's requirements read, once for the integration read. It checks that the Claude Code program is
 * on this Mac and signed in (only when `engine`'s terms ask for them), that each key it takes is set, that the OpenRouter
 * balance is above zero (only when its terms ask for it) and that its host answers. The credits call carries only the
 * key, to the provider already in use.
 */
export async function readEngineCheck(engine = readEngine()): Promise<
  ProviderCheck & {
    host: string;
    keys: (Provider["keys"][number] & { set: boolean })[];
    online: boolean;
    isUnavailable?: true;
  }
> {
  const p = providerFor(engine);
  if (!p)
    return {
      credits: null,
      host: engine,
      installed: false,
      signedIn: false,
      keys: [],
      online: false,
      isUnavailable: true as const,
    };
  const { check, host } = p;
  const met: Awaited<ReturnType<NonNullable<typeof check>>> | undefined =
    settings().aiDeferred
      ? { installed: false, signedIn: false }
      : await check?.();
  return {
    credits: met?.credits ?? null,
    host,
    installed: met?.installed ?? true,
    ...(met?.isKeyRefused === true && { isKeyRefused: true as const }),
    ...(met?.isUnread === true && { isUnread: true as const }),
    // Each key it takes, the page where it is made, and whether it is set.
    keys: p.keys.map((k) => ({
      ...k,
      set: readRouterKey(k.name) !== undefined,
    })),
    online: await isModelProviderReachable(engine),
    signedIn: met?.signedIn ?? true,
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
  !settings().aiDeferred &&
  hasModelProvider(engine) &&
  requireProvider(llmFor("main", engine).engine).quota !== undefined;

/**
 * Local photo calls use the fixed on-Mac vision provider and return its words with local timing, without remote dispatch.
 * Other calls: one shot with no tools, no MCP servers and no CLAUDE.md: `prompts/<prompt>.md` is the whole system prompt and
 * `input` (as JSON) the whole user message. Code assembles everything the model sees, so the call stays small.
 * `context` (as JSON) is appended to the system prompt: the same for every call of a run, so it is cached.
 * The input and the reply are kept in `dir`, so anything made from a call can be checked against exactly what the
 * model read (an `ephemeral` call keeps neither, whoever answers it). `images` (JPEG or PNG paths) follow the input, in order. Returns the reply's JSON; every call, failed or
 * not, is one `model.run` line, with what it read (`reads`, by source: a call that names none is refused before it is
 * made) and, through a router, what each router it tried took (`spentByRouter`: dollars, tokens, whether every try was priced).
 */
async function askMockPhoto(
  mockUrl: string,
  { input: image, kind, prompt }: LocalPhotoCall
): Promise<string> {
  const result = await fetchMockCompletion(
    mockUrl,
    {
      messages: [{ content: prompt, role: "user" }],
      meta: { imageBytes: image.byteLength, imagesCount: 1, prompt },
      metadata: { promptName: prompt },
      model: kind,
    },
    AbortSignal.timeout(5 * MIN)
  );
  if (!result.ok) {
    throw new Error(result.detail);
  }
  const text = result.text.trim();
  if (!text) {
    throw new Error("the describer gave no words");
  }
  return text;
}

async function askMockLlm(
  mockUrl: string,
  {
    deadline,
    images,
    input,
    llm,
    prompt,
    system,
  }: {
    deadline?: number;
    images: string[];
    input: unknown;
    llm: Llm;
    prompt: string;
    system: string;
  }
): Promise<Answer> {
  const signal = AbortSignal.timeout(leftMs({ deadline }));
  let result: Awaited<ReturnType<typeof fetchMockCompletion>>;
  try {
    result = await fetchMockCompletion(
      mockUrl,
      {
        messages: [
          { content: system, role: "system" },
          {
            content: typeof input === "string" ? input : JSON.stringify(input),
            role: "user",
          },
        ],
        meta: { imagesCount: images.length, prompt },
        metadata: { promptName: prompt },
        model: llm.model,
      },
      signal
    );
  } catch (error) {
    if (signal.aborted) {
      return {
        failure: "timed_out",
        refusal: "mock LLM timed out",
        text: "",
      };
    }
    throw error;
  }
  if (!result.ok) {
    return {
      failure: `http_${result.status}`,
      refusal: result.detail,
      text: "",
    };
  }
  return { text: result.text };
}

export function askOnce(opts: LocalPhotoCall): Promise<string>;
export function askOnce(
  opts: AskOnceOptions,
  retried?: boolean
): Promise<unknown>;
export async function askOnce(
  opts: AskOnceOptions | LocalPhotoCall,
  retried = false
): Promise<unknown> {
  const mockUrl = resolveMockLlmUrl();
  if ("kind" in opts) {
    return await timedLocalModel("describer", 1, () =>
      mockUrl === null ? askLocalPhoto(opts) : askMockPhoto(mockUrl, opts)
    );
  }
  if (settings().aiDeferred)
    throw new Error("Choose an AI account in Life first.");
  const { llm, reads } = opts;
  const dir = opts.ephemeral === true ? undefined : opts.dir;
  if (!Object.values(reads).some((n) => (n ?? 0) > 0)) {
    throw new Error(
      `a model call names what it reads: ${opts.prompt} named nothing`
    );
  }
  const context =
    opts.context === undefined
      ? ""
      : `\n\n<context>\n${JSON.stringify(opts.context)}\n</context>\n`;
  if (opts.system !== undefined && isOwnLife(OWNER_DATA_DIR)) {
    throw new Error(
      "composed evaluation instructions are for a copy, never his own data"
    );
  }
  const system = `${opts.system ?? promptText(opts.prompt, opts.callParts)}${context}`;
  const made = {
    ...stamp(llm, opts.prompt, opts.run, opts.callParts),
    effort: llm.effort,
    reads,
  };
  if (dir !== undefined) {
    await mkdir(dir, { recursive: true });
    await Bun.write(
      join(dir, "input.json"),
      JSON.stringify(opts.input, null, 1)
    );
  }
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  let fields: Answer["fields"];
  try {
    const answer = await (mockUrl === null
      ? requireProvider(llm.engine).ask({
          deadline:
            opts.timeoutMs === undefined ? undefined : started + opts.timeoutMs,
          dir,
          images: opts.images ?? [],
          input: opts.input,
          llm,
          system,
        })
      : askMockLlm(mockUrl, {
          deadline:
            opts.timeoutMs === undefined ? undefined : started + opts.timeoutMs,
          images: opts.images ?? [],
          input: opts.input,
          llm,
          prompt: opts.prompt,
          system,
        }));
    ({ fields } = answer);
    if (typeof answer.refusal === "string" && answer.refusal !== "") {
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
      opts.timeoutMs !== undefined &&
      opts.timeoutMs !== 0 &&
      opts.ephemeral !== true &&
      e instanceof Error &&
      e.name === "timed_out" &&
      !retried
    ) {
      return await askOnce(opts, true);
    }
    throw fromModel(e);
  }
}
