// What every model runner shares: the call it gets, the answer it gives, the tokens it spent, the JSON in its reply,
// and the shape of a provider's entry.
import type { AgentDriverId } from "../../core/agent-providers";
import { MIN } from "../../core/clock";
import type { Engine } from "../../core/engine";
import type { SourceName } from "../../core/source-name";
import type { IntegrationTerms } from "../../wire/integration";

/** The fullest unexpired subscription window, expressed by its own provider. */
export interface Quota {
  resetsAt: string | null;
  used: number;
}

const FENCED = /```(?:json)?\s*\n(\{[\s\S]*?\})\s*\n```/g;
export const MODEL_TIMEOUT_MS = 60 * MIN;

/** A failure named by its kind (`Answer.failure`): its error's name, what the log keeps of it, never its words. */
export const failureOf = (failure: string, message: string) =>
  Object.assign(new Error(message), { name: failure });

/**
 * The model's reply is meant to be bare JSON; tolerate a fence or a stray line around it, and a reply that corrects
 * itself with a second fenced object (the last one wins). Neither parses: a `not_json` failure, whichever runner asked.
 */
export function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end < start) {
    throw failureOf("not_json", "no JSON object in the model's reply");
  }
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    const last = [...text.matchAll(FENCED)].at(-1)?.[1];
    try {
      return JSON.parse(last ?? "");
    } catch (e) {
      throw failureOf("not_json", e instanceof Error ? e.message : String(e));
    }
  }
}

/**
 * What a step needs (each step names its tier in `begin`): files, repos, closeness and imports fast, pages main, episodes
 * and extract deep (~/Life/docs/evals/events-2026-10-18.md), a call something waits on (the delivery gate) instant: no
 * thinking. The judge is the yardstick: it has its own tier and does not follow the working ones.
 */
export const TIERS = ["deep", "main", "fast", "instant", "judge"] as const;
export type Tier = (typeof TIERS)[number];

/** The engine, model and reasoning effort one run uses (claude takes one only from `LIFE_LLM`; an API engine's model is its routes, `routesOf`). */
export interface Llm {
  effort?: string;
  engine: Engine;
  model: string;
}

/** The tokens of a call (on its `model.run` line), or of a run's calls: input (cached included), cached input, output. */
export interface Tokens {
  cached: number;
  input: number;
  output: number;
}
export const NONE: Tokens = { cached: 0, input: 0, output: 0 };
export const add = (a: Tokens, b: Tokens): Tokens => ({
  cached: a.cached + b.cached,
  input: a.input + b.input,
  output: a.output + b.output,
});

/**
 * What a call was shown, by source: the number of distinct units whose content it read (`memory`: Life's own lines
 * only). Counts only, never ids or text; made only by `readsOf` (memory/runs/run.ts), required by `askOnce`.
 */
export type CallReads = ReadCounts & { readonly [MADE_BY_READS_OF]: true };
/** Units read, counted by source (and `"memory"`): a call's (`CallReads`) or a sum of them. */
export type ReadCounts = Partial<Record<SourceName, number>>;
declare const MADE_BY_READS_OF: unique symbol;

/** An image as claude's stream-json input takes it (an API call builds its data URL from it). */
export const imageBlock = async (path: string) => ({
  source: {
    data: Buffer.from(await Bun.file(path).bytes()).toString("base64"),
    media_type: Bun.file(path).type,
    type: "base64",
  },
  type: "image",
});

/** One call as a runner gets it. */
export interface ModelCall {
  /** When the whole call is over (`performance.now()`), its steps before the model included; read through `leftMs`. */
  deadline?: number;
  /** Where the runner keeps the reply as it came; none for an `ephemeral` call: nothing of it stays on disk. */
  dir?: string;
  images: string[];
  input: unknown;
  llm: Llm;
  schema?: Record<string, unknown>;
  system: string;
}

/**
 * What is left of `call`'s time, in ms (`MODEL_TIMEOUT_MS` when it names no deadline). A runner asks as it starts each
 * step: once the time is up it throws `timed_out`, so nothing more is started or sent.
 */
export function leftMs({ deadline }: Pick<ModelCall, "deadline">): number {
  if (deadline === undefined) {
    return MODEL_TIMEOUT_MS;
  }
  const left = Math.ceil(deadline - performance.now());
  if (left <= 0) {
    throw failureOf("timed_out", "the call's time ran out before it was sent");
  }
  return left;
}
/**
 * A runner's reply: its text, and what the log records of the call besides the time. `refusal`: it answered, but the
 * answer is not used (still logged with what it cost).
 */
export interface Answer {
  /** The refusal's kind (`no_key`, `not_json`, `wrong_host`, `stopped`, `http_401`…): its error's name, all the log keeps of it. */
  failure?: string;
  fields?: Record<string, unknown>;
  refusal?: string;
  text: string;
}

/** One model request as the run submits it. */
export interface AskOnceOptions {
  /** The call parts it has on (`models/prompt-parts.ts`): their paragraphs are shown and its name says so. */
  callParts?: readonly string[];
  context?: unknown;
  dir: string;
  /** Nothing of the call stays on disk, neither its input nor its reply, and a timeout is not asked again. Still logged. */
  ephemeral?: boolean;
  images?: string[];
  input: unknown;
  llm: Llm;
  prompt: string;
  /** The units it is shown, counted by source (`readsOf`, memory/runs/run.ts). */
  reads: CallReads;
  run: string;
  /** Already composed standing instructions for a fabricated-copy evaluation only. */
  system?: string;
  /** The whole call's time, its provider's steps before the model included. */
  timeoutMs?: number;
}

/**
 * Every model provider, one entry each (`PROVIDERS`, `models/llm.ts`): its models by tier, its effort, its call, its
 * key's name when it takes one, and how full its quota is when it has one.
 */
/** A provider's requirements as read now: credits is null when its balance is unknown or not one of them. */
export interface ProviderCheck {
  credits: number | null;
  installed: boolean;
  /** It answered that the key he set is not good, never that it couldn't be asked. */
  isKeyRefused?: true;
  /** It couldn't be asked (its program or its API didn't answer): the rest then proves nothing. */
  isUnread?: true;
  signedIn: boolean;
}

export interface Provider {
  /** What the owner calls this provider's account in setup/settings (e.g. "ChatGPT" for Codex); defaults to `label`. */
  accountLabel?: string;
  ask: (call: ModelCall) => Promise<Answer>;
  /** Cash metered by an API, or a subscription list-price estimate kept apart from cash. */
  basis: "meteredUsageCost" | "estimatedListPriceCost";
  /** How many of its calls a step runs at once (`inBatches`). */
  callsAtOnce: number;
  /** What it reads of its own terms' requirements (its program, its sign-in, its credits); none: all met. */
  check?: () => Promise<Partial<ProviderCheck>>;
  /** Tokens one call can hold, the smallest of its models and routes (fallback included). */
  contextTokens: number;
  /** Status line shown in the AI overview when no subscription quota reading exists. */
  defaultMemoryStatus?: string;
  /** Default monthly spend cap (USD) seeded when this provider is chosen and no budget is set yet. */
  defaultMonthlyBudgetUsd?: number;
  effort?: Record<Tier, string>;
  /** Whether speed/host routing settings (e.g. `openrouter.speed`) apply to this provider. */
  hasSpeedRouting?: true;
  /** Whether `memoryTier` controls this provider's non-pinned memory calls. */
  hasSubscriptionTier?: true;
  /** Where its calls go first: `isModelProviderReachable` asks it. */
  host: string;
  /** Its terms as an integration (`wire/integration.ts`): what leaves the computer and what it takes. */
  integration: IntegrationTerms;
  /** Paid from prepaid API credit rather than a subscription plan window. */
  isPrepaid?: true;
  /** Whether a T3 account's `auth.type` represents a personal paid subscription eligible for setup. */
  isSetupSubscription?: (authType: unknown) => boolean;
  /** The keys it takes, one per router of its routes, each with the page where it is made; a fallback router's is optional. */
  keys: { name: string; opens: string; optional?: true }[];
  /** What he calls it. */
  label: string;
  /** Credential file whose path and stamp identify the active subscription login (without reading its contents). */
  loginFile?: () => string;
  /** Dynamic model/route resolver when runtime settings can vary a tier's model; defaults to `models[tier]`. */
  modelFor?: (tier: Tier) => string;
  models: Record<Tier, string>;
  /** The price row (`core/prices.ts`) an estimate of its spend is priced at; absent on a subscription. */
  pricedAs?: string;
  /** Program name shown in sign-in prompts (e.g. "Claude Code"); defaults to `label`. */
  programLabel?: string;
  quota?: () => Promise<Quota | undefined>;
  /** Whether T3 accounts on this driver must use Life's isolated home instead of a user or managed home. */
  requiresIsolatedHome?: true;
  /** T3 agent instance id corresponding to this provider when chosen in setup (`setupProvider`). */
  setupInstanceId?: AgentDriverId;
  /** Subscription plan wording shown in setup refusals (e.g. "Claude Pro or Max"); defaults to `accountLabel ?? label`. */
  subscriptionLabel?: string;
}

/** What the AI is good for, the same whichever engine runs it: one example ask and the gist of Life's answer. */
export const AI_VALUE = {
  answer: "Ana's invoice, the trip dates and the review you owe Sam.",
  ask: "What matters this week?",
};
