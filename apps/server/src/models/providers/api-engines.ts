// OpenRouter models by tier, routing and account balance.
import { z } from "zod";

import { OPENROUTER_DEEPSEEK } from "../../core/prices";
import type { OpenRouterSpeed, Settings } from "../../core/settings";
import { settings } from "../../core/settings";
import type { Provider, ProviderCheck, Tier } from "../contract/model-call";
import { AI_VALUE } from "../contract/model-call";
import type { Router } from "./api-routes";
import {
  askRoutes,
  DYNAMIC_OPENROUTER_HOST,
  readRouterKey,
  ROUTERS,
  routesOf,
} from "./api-routes";
import {
  DEFAULT_OPENROUTER_MODEL,
  openRouterHostsOf,
  openRouterMemoryStatus,
} from "./openrouter-catalog";

/** OpenRouter zero-retention hosts, cheapest first: for background memory steps and background agent sessions. */
export const OPENROUTER_CHEAP_HOSTS = "deepinfra/fp8,morph/fp8";

/**
 * OpenRouter's default model for every tier, his choice of 8 Nov 2026: DeepSeek Flash on
 * fp8 hosts OpenRouter lists as having no routine storage; no fallback to another router on refusal or failure.
 * Episodes and extraction (the deep tier) think at low (his choice of 14 Nov 2026, after a bench of 6 low runs against
 * 3 high: as many true facts held, about half as many wrong facts, about 3 fewer episodes found of 61, about 10% fewer
 * tokens). The fast tier thinks at medium, the working main tier (pages, personas, the exchange reads) at high, and the
 * judge tier at high because it is the yardstick: the stored baselines were graded at high and it moves only on purpose.
 */
const routed = (effort: string) =>
  `${OPENROUTER_DEEPSEEK}@${OPENROUTER_CHEAP_HOSTS}=${effort}`;
export const OPENROUTER_MODELS: Record<Tier, string> = {
  deep: routed("low"),
  fast: routed("medium"),
  // The gate's call, on his card's way to him: 0.7 to 2 s at none against 4.7 to 15 s at low (16 and 8 calls, 4 Dec 2026).
  instant: routed("none"),
  judge: routed("high"),
  main: routed("high"),
};

// A call to an API engine costs the Mac nothing while it waits: on 12 Nov 2026, 103 calls at up to 96 at once on
// openrouter were each answered by their first host, none refused.
const API_CALLS_AT_ONCE = 32;
/** Default monthly spend cap (USD) seeded when OpenRouter is chosen and no budget is set yet (matches the $20 key cap). */
const DEFAULT_OPENROUTER_BUDGET_USD = 20;

export const openrouter: Provider = {
  ask: askRoutes,
  basis: "meteredUsageCost",
  callsAtOnce: API_CALLS_AT_ONCE,
  contextTokens: 1_048_576,
  host: new URL(ROUTERS.openrouter.url).host,
  isPrepaid: true,
  keys: [{ name: ROUTERS.openrouter.key, opens: ROUTERS.openrouter.opens }],
  label: "OpenRouter",
  models: OPENROUTER_MODELS,
  integration: {
    privacy:
      "What Life reads goes to OpenRouter, paid from your credits. What you send isn’t normally stored. Some models are marked “May keep a copy”.",
    requirements: [{ kind: "credits", with: "openrouter" }],
    value: AI_VALUE,
  },
  check: async () => await readCredits(),
  get defaultMemoryStatus() {
    return openRouterMemoryStatus();
  },
  defaultMonthlyBudgetUsd: DEFAULT_OPENROUTER_BUDGET_USD,
  hasSpeedRouting: true,
  modelFor: (tier) => openRouterRouteFor(tier),
  pricedAs: OPENROUTER_DEEPSEEK,
  setupInstanceId: "pi",
};

/** OpenRouter's key usage (`GET /api/v1/key`): the key's own monthly metered spend and limit. */
const KeyUsage = z.object({
  data: z.object({
    limit: z.number().nullable().optional(),
    limit_reset: z.string().nullable().optional(),
    usage_monthly: z.number().optional(),
  }),
});

/**
 * OpenRouter's key-level monthly spend (`GET /api/v1/key`), covering memory, voice, and Pi agents on Life's key.
 * Privacy: only the key goes to OpenRouter (same boundary as `readCredits`). Returns undefined offline or on error.
 */
export async function readOpenRouterKeyUsage(
  key: string | undefined = readRouterKey(ROUTERS.openrouter.key)
): Promise<
  | { limit?: number | null; limitReset?: string | null; usageMonthly: number }
  | undefined
> {
  if (key === undefined || key === "") {
    return undefined;
  }
  try {
    const res = await fetch("https://openrouter.ai/api/v1/key", {
      headers: { authorization: `Bearer ${key}` },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      return undefined;
    }
    const { data } = KeyUsage.parse(await res.json());
    if (data.usage_monthly === undefined) {
      return undefined;
    }
    return {
      ...(data.limit !== undefined ? { limit: data.limit } : {}),
      ...(data.limit_reset !== undefined
        ? { limitReset: data.limit_reset }
        : {}),
      usageMonthly: data.usage_monthly,
    };
  } catch {
    return undefined;
  }
}

/** OpenRouter's credits, as its API reports them: the total he bought and the total he spent. */
const Credits = z.object({
  data: z.object({ total_credits: z.number(), total_usage: z.number() }),
});

/** OpenRouter's balance, or null with no key set or a call that failed; whether it refused the key. Only a 401 does: a 403 is a key that works and may not read the balance (an organisation's), and a failed call says nothing (`isUnread`). Privacy: only that key goes to OpenRouter (SECURITY.md, "What leaves the Mac"); off with another engine, but while he is choosing OpenRouter (`waitForOpenRouterCredits`) or a move's list shows its line (`move-summary.ts`). */
export async function readCredits(
  key: string | undefined = readRouterKey(ROUTERS.openrouter.key)
): Promise<Partial<ProviderCheck> & { credits: number | null }> {
  if (key === undefined || key === "") {
    return { credits: null };
  }
  try {
    const res = await fetch("https://openrouter.ai/api/v1/credits", {
      headers: { authorization: `Bearer ${key}` },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      return {
        credits: null,
        ...(res.status === 401 && { isKeyRefused: true as const }),
        ...(res.status !== 401 &&
          res.status !== 403 && { isUnread: true as const }),
      };
    }
    const { data } = Credits.parse(await res.json());
    return { credits: data.total_credits - data.total_usage };
  } catch {
    return { credits: null, isUnread: true };
  }
}

/** OpenRouter's balance alone. */
export const creditsNow = async (key?: string) =>
  (await readCredits(key)).credits;

const CHAT_COMPLETIONS = /\/chat\/completions$/u;

interface PiRoute {
  baseUrl: string;
  contextTokens: number;
  effort: string | undefined;
  hosts: string[];
  model: string;
}

/**
 * Resolve the OpenRouter route string for `tier` from his `openrouter` settings. `judge` always stays pinned to the
 * baseline model and hosts. Other tiers defer host selection until the request.
 */
const openRouterRouteFor = (
  tier: Tier,
  cfg: Settings["openrouter"] = settings().openrouter
): string => {
  if (tier === "judge") return OPENROUTER_MODELS[tier];
  const model = cfg?.model ?? DEFAULT_OPENROUTER_MODEL;
  const effort = routesOf(OPENROUTER_MODELS[tier], "openrouter")[0]?.effort;
  const hostSpec = `${DYNAMIC_OPENROUTER_HOST}:${cfg?.speed ?? "balanced"}`;
  return `openrouter:${model}@${hostSpec}=${effort}`;
};

const baseOpenRouterRoute = (): {
  effort: string | undefined;
  model: string;
} => {
  const [base] = routesOf(OPENROUTER_MODELS.main, "openrouter");
  if (!base) {
    throw new Error("the OpenRouter engine names no OpenRouter host");
  }
  return base;
};

/**
 * The memory's main-tier OpenRouter model and effort on its allowed hosts (the owner's decisions of 22 Nov 2026
 * and #1931), as the replay's outside agents run on it (`scripts/evals/replay-outside.ts`): its cheap hosts.
 */
export const piRouteOf = (
  cfg: Settings["openrouter"] = settings().openrouter
): PiRoute => {
  const base = baseOpenRouterRoute();
  const model = base.model;
  const pref: OpenRouterSpeed = cfg?.speed ?? "balanced";
  const hosts = openRouterHostsOf(model, pref, false)?.hosts ?? [];
  return {
    baseUrl: ROUTERS.openrouter.url.replace(CHAT_COMPLETIONS, ""),
    contextTokens: openrouter.contextTokens,
    effort: base.effort,
    hosts,
    model,
  };
};

/**
 * The first route and its missing key. Undefined for an engine without routers (claude, codex) or when the key is set.
 */
export const missingFirstRouteKeyOf = (
  llm: { engine: string; model: string },
  env: Record<string, string | undefined> = Bun.env
): { key: string; router: Router } | undefined => {
  const [first] = Object.hasOwn(ROUTERS, llm.engine)
    ? routesOf(llm.model, llm.engine)
    : [];
  const routerKey = first
    ? readRouterKey(ROUTERS[first.router].key, env)
    : undefined;
  return first && (routerKey === undefined || routerKey === "")
    ? { key: ROUTERS[first.router].key, router: first.router }
    : undefined;
};
