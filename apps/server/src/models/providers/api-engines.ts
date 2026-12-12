// The API engines, OpenRouter and allmodels: their models by tier, as routes through the routers (`api-routes.ts`), and
// OpenRouter's balance.
import { z } from "zod";
import { OPENROUTER_DEEPSEEK } from "../../core/prices";
import type { IntegrationTerms } from "../../wire/integration";
import type { Provider, Tier } from "../model-call";
import { AI_VALUE } from "../model-call";
import type { Router } from "./api-routes";
import { askRoutes, ROUTERS, routesOf } from "./api-routes";

/**
 * allmodels' model for every tier, his choice of 28 Oct 2026: DeepSeek V4.1 Flash 1017 abliterated, on the hosts after
 * `@` in his order (`model@host,host`), Refuseless first, Hopper when it fails. Both say they keep no prompts or
 * outputs and both take images (the files step sends them). Experiential Labs, also on allmodels, is left out: it
 * records prompts and responses for 30 days by default (its privacy policy, 16 Sep 2026).
 */
const DEEPSEEK_FLASH =
  "deepseek/deepseek-v4.1-flash-abliterated@refuseless,hopper";
/**
 * Its effort by route: both hosts take only none, low, high and max (Hopper xhigh too) and refuse "medium" (checked 28
 * Oct 2026), so the pages think at high. Episodes and extract think at low: on the truth days it held as many true
 * facts, matched more episodes and spent 16% fewer tokens than high (bench of 5 Nov 2026, his OK).
 */
const ALLMODELS_MODELS: Record<Tier, string> = {
  deep: `${DEEPSEEK_FLASH}=low`,
  fast: `${DEEPSEEK_FLASH}=low`,
  instant: `${DEEPSEEK_FLASH}=none`,
  judge: `${DEEPSEEK_FLASH}=high`,
  main: `${DEEPSEEK_FLASH}=high`,
};
/** OpenRouter zero-retention hosts, cheapest first: for background memory steps and background agent sessions. */
export const OPENROUTER_CHEAP_HOSTS = "deepinfra/fp8,morph/fp8";
/** OpenRouter zero-retention priority hosts, falling back to the cheap ones: for interactive agent sessions (Ask Life and user-initiated work). */
export const OPENROUTER_FAST_HOSTS = `morph/fast,together/fast,baseten/fast,${OPENROUTER_CHEAP_HOSTS}`;

/**
 * OpenRouter's model for every tier, his choice of 8 Nov 2026: the same model, not abliterated, about half the price, on
 * fp8 hosts OpenRouter lists as keeping no data; then allmodels' abliterated one at high, for what they refuse or fail.
 * Episodes and extraction (the deep tier) think at low (his choice of 14 Nov 2026, after a bench of 6 low runs against
 * 3 high: as many true facts held, about half as many wrong facts, about 3 fewer episodes found of 61, about 10% fewer
 * tokens). The fast tier thinks at medium, the working main tier (pages, personas, the exchange reads) at high, and the
 * judge tier at high because it is the yardstick: the stored baselines were graded at high and it moves only on purpose.
 */
const routed = (effort: string, fallback = "high") =>
  `${OPENROUTER_DEEPSEEK}@${OPENROUTER_CHEAP_HOSTS}=${effort} allmodels:${DEEPSEEK_FLASH}=${fallback}`;
export const OPENROUTER_MODELS: Record<Tier, string> = {
  deep: routed("low"),
  fast: routed("medium"),
  // The gate's call, on his card's way to him: 0.7 to 2 s at none against 4.7 to 15 s at low (16 and 8 calls, 4 Dec 2026).
  instant: routed("none", "none"),
  judge: routed("high"),
  main: routed("high"),
};

// A call to an API engine costs the Mac nothing while it waits: on 12 Nov 2026, 103 calls at up to 96 at once on
// openrouter were each answered by their first host, none refused. allmodels at this many is not measured.
const API_CALLS_AT_ONCE = 32;
/** An API engine: its calls go through its routes, which name its host and keys. */
function apiEngine(
  engine: Router,
  models: Record<Tier, string>,
  contextTokens: number,
  label: string,
  integration: IntegrationTerms
): Provider {
  const routers = [
    ...new Set(
      Object.values(models).flatMap((m) =>
        routesOf(m, engine).map((r) => r.router)
      )
    ),
  ];
  return {
    ask: askRoutes,
    basis: "billed",
    callsAtOnce: API_CALLS_AT_ONCE,
    contextTokens,
    host: new URL(ROUTERS[engine].url).host,
    integration,
    keys: routers.map((r) => ({
      name: ROUTERS[r].key,
      opens: ROUTERS[r].opens,
      ...(r === engine ? {} : { optional: true as const }),
    })),
    label,
    models,
  };
}

// Context sizes as each lists them (9 Nov 2026): DeepSeek V4.1 Flash 1017 on OpenRouter's hosts and allmodels'
// abliterated one, 1,048,576.
export const allmodels = apiEngine(
  "allmodels",
  ALLMODELS_MODELS,
  1_048_576,
  "allmodels",
  {
    privacy:
      "What Life reads goes to allmodels.io, only to hosts that keep no data.",
    requirements: [],
    value: AI_VALUE,
  }
);
export const openrouter: Provider = {
  ...apiEngine("openrouter", OPENROUTER_MODELS, 1_048_576, "OpenRouter", {
    privacy:
      "What Life reads goes to OpenRouter, only to hosts that keep no data, paid from your OpenRouter credits.",
    requirements: [{ kind: "credits", with: "openrouter" }],
    value: AI_VALUE,
  }),
  check: async () => ({ credits: await creditsNow() }),
  pricedAs: OPENROUTER_DEEPSEEK,
};

/** OpenRouter's credits, as its API reports them: the total he bought and the total he spent. */
const Credits = z.object({
  data: z.object({ total_credits: z.number(), total_usage: z.number() }),
});

/** OpenRouter's balance, or null with no key set or a call that failed. Privacy: only that key goes to OpenRouter (SECURITY.md, "What leaves the Mac"); off with another engine. */
export async function creditsNow() {
  const key = process.env[ROUTERS.openrouter.key];
  if (!key) {
    return null;
  }
  try {
    const res = await fetch("https://openrouter.ai/api/v1/credits", {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      return null;
    }
    const { data } = Credits.parse(await res.json());
    return data.total_credits - data.total_usage;
  } catch {
    return null;
  }
}

/** OpenRouter routing speed for pi sessions: `fast` (interactive and its follow-throughs) or `cheap` (background). */
export type RouteSpeed = "cheap" | "fast";

const CHAT_COMPLETIONS = /\/chat\/completions$/;

/**
 * What the agent service's pi agents run on (the owner's decisions of 22 Nov 2026, `docs/plans/pi-runtime.md`, and #1931): the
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
    baseUrl: ROUTERS.openrouter.url.replace(CHAT_COMPLETIONS, ""),
    contextTokens: openrouter.contextTokens,
    effort: base.effort,
    hosts,
    model: base.model,
  };
}
