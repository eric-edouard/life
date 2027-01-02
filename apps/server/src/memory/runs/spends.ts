import { z } from "zod";

import type { Engine } from "../../core/engine";
import {
  HOUR_PRICES,
  LIVE_VOICE_PRICES,
  isPricedOn,
  listUsdOf,
  priceOn,
} from "../../core/prices";
import type { ReadCounts, Tokens } from "../../models/contract/model-call";
import { billingBasisOf } from "../../models/llm";
import type { VoiceSpending } from "../../voice-server/voice-server-spending";

// Model spending (decision 83): each record that used a paid or metered resource read as one spend, where it is
// logged. A `model.run` line (every model call), a `model.local` line (the describer, Apple's model), a `live-voice.spent` line (a live voice conversation), an agent service turn (an
// agent's models; `web_search` stays readable only in the spending days written before turns stopped carrying it), Voice's rows. Pure; the one reading rule. A spend has one basis, never added to the other:
// `meteredUsageCost`, dollars a provider charges (the local models at $0); `estimatedListPriceCost`, his plans' tokens priced at list.

const SPEND_PROVIDERS = [
  "elevenlabs",
  "describer",
  "apple",
  "speech",
  "web_search",
] as const;
type BuiltinSpendProvider = (typeof SPEND_PROVIDERS)[number];

/** A spend's provider: an `Engine`, `"unknown"`, or a local/cloud resource (`"elevenlabs"`, `"describer"`, `"apple"`, `"speech"`, `"web_search"`). */
export type SpendProvider = Engine;
export type Basis = "meteredUsageCost" | "estimatedListPriceCost";

export type SpendKind = "night" | "daytime" | "agents" | "web_search" | "voice";

interface SpendAttribution {
  agent?: string;
  assignment?: string;
  kind: SpendKind;
  provider: SpendProvider;
  /** The run it was made in (a model call's). */
  run?: string;
}

export interface Spend extends SpendAttribution {
  at: string;
  basis: Basis;
  calls: number;
  /** Tokens at list price on its day (`core/prices.ts`), for an `estimatedListPriceCost` spend whose model has a row. */
  equivalentUsd?: number;
  /** False for a metered spend that came without its cost, or an unpriced model. An agent service turn keeps its conservative estimate for the spending stop. */
  hasCompleteCostData: boolean;
  ms?: number;
  /** Units read, by source (a model call's `reads`): what `source-use` splits by. */
  reads?: ReadCounts;
  tokens?: Tokens;
  /** Dollars billed, when reported. */
  usd?: number;
}

const LOCAL: Record<string, BuiltinSpendProvider> = {
  describer: "describer",
  foundation: "apple",
};

/** Prices change by day, read from the stamp as written. */
const priceDayOf = (at: string) => at.slice(0, 10);

const num = (v: unknown) => (typeof v === "number" ? v : undefined);
const equivalentOf = (item: string, at: string, tokens: Tokens) => {
  const usd = listUsdOf(item, priceDayOf(at), tokens);
  return usd === undefined
    ? { hasCompleteCostData: false }
    : { equivalentUsd: usd, hasCompleteCostData: true };
};

const TokensSchema = z.object({
  cached: z.number(),
  input: z.number(),
  output: z.number(),
});

const ReadCountsSchema = z.record(z.string(), z.number().optional());

const SpentByRouterSchema = z.record(
  z.string(),
  z.object({
    costUsd: z.number(),
    isPriced: z.boolean(),
    tokens: TokensSchema,
  })
);

const LiveVoiceUsed = z.array(
  z.object({
    audioIn: z.number(),
    audioOut: z.number(),
    cachedAudioIn: z.number(),
    cachedTextIn: z.number(),
    model: z.string(),
    textIn: z.number(),
    textOut: z.number(),
  })
);

/** A live voice conversation's: each model's tokens as its provider counted them, at its price that day. One call in all. */
function spendsOfLiveVoice(at: string, usage: unknown): Spend[] {
  const used = LiveVoiceUsed.safeParse(usage);
  return (used.data ?? []).map((u, i) => {
    const price = priceOn(LIVE_VOICE_PRICES, u.model, priceDayOf(at));
    const usd =
      price &&
      ((u.audioIn - u.cachedAudioIn) * price.audioIn +
        u.cachedAudioIn * price.cachedAudioIn +
        (u.textIn - u.cachedTextIn) * price.textIn +
        u.cachedTextIn * price.cachedTextIn +
        u.audioOut * price.audioOut +
        u.textOut * price.textOut) /
        1_000_000;
    return {
      at,
      basis: "meteredUsageCost" as const,
      calls: i === 0 ? 1 : 0,
      hasCompleteCostData: usd !== undefined,
      kind: "voice" as const,
      provider: u.model.slice(0, u.model.indexOf(":")),
      tokens: {
        cached: u.cachedAudioIn + u.cachedTextIn,
        input: u.audioIn + u.textIn,
        output: u.audioOut + u.textOut,
      },
      ...(usd === undefined ? {} : { usd }),
    };
  });
}

/**
 * One line's spends: a model call's (each router it tried, its own dollars and tokens; the call and what it read on
 * `router`, the last tried), a local model's; none for any other line. `kind` is the caller's (`spendsOf`).
 * A router whose tries were not all priced is not reported, its reported dollars a floor; a line before routers
 * (`costUsd`, its engine's) without one is not reported. A call with no tokens is not reported either.
 */
export function spendsOfLine(
  e: Record<string, unknown> & { at: string; kind: string },
  kind: SpendKind
): Spend[] {
  if (e.kind === "model.local") {
    const provider = LOCAL[String(e.model)];
    return provider !== undefined
      ? [
          {
            at: e.at,
            basis: "meteredUsageCost",
            calls: num(e.count) ?? 1,
            hasCompleteCostData: true,
            kind,
            ms: num(e.ms),
            provider,
            usd: 0,
          },
        ]
      : [];
  }
  if (e.kind === "live-voice.spent") {
    return spendsOfLiveVoice(e.at, e.usage);
  }
  if (e.kind !== "model.run") {
    return [];
  }
  const engine = String(e.engine);
  const parsedTokens = TokensSchema.safeParse(e.tokens);
  const tokens: Tokens | undefined = parsedTokens.success
    ? parsedTokens.data
    : undefined;
  const parsedReads = ReadCountsSchema.safeParse(e.reads);
  const call = {
    at: e.at,
    calls: 1,
    kind,
    reads: parsedReads.success ? parsedReads.data : {},
    run: typeof e.run === "string" ? e.run : undefined,
  };
  // A recorded bill survives removal of its provider.
  const basis =
    billingBasisOf(engine) ??
    (num(e.costUsd) !== undefined ||
    (typeof e.spentByRouter === "object" && e.spentByRouter !== null)
      ? "meteredUsageCost"
      : undefined);
  if (basis !== "meteredUsageCost") {
    return basis === "estimatedListPriceCost"
      ? [
          {
            ...call,
            basis: "estimatedListPriceCost",
            provider: engine,
            tokens,
            ...(tokens
              ? equivalentOf(`${engine}:${String(e.model)}`, e.at, tokens)
              : { hasCompleteCostData: false }),
          },
        ]
      : [];
  }
  const cost = num(e.costUsd);
  const parsedRouters = SpentByRouterSchema.safeParse(e.spentByRouter);
  const byRouter: [
    string,
    { costUsd: number; isPriced: boolean; tokens?: Tokens },
  ][] = Object.entries(
    parsedRouters.success
      ? parsedRouters.data
      : {
          [engine]: {
            costUsd: cost ?? 0,
            isPriced: cost !== undefined,
            tokens,
          },
        }
  );
  const answeredBy = typeof e.router === "string" ? e.router : engine;
  return byRouter.map(([router, r]) => ({
    at: e.at,
    basis: "meteredUsageCost" as const,
    hasCompleteCostData: r.isPriced,
    kind,
    provider: router,
    tokens: r.tokens,
    usd: r.costUsd,
    ...(router === answeredBy || byRouter.length === 1 ? call : { calls: 0 }),
  }));
}

/** An agent service turn as a spend reads it (the agent service's `turn` row, ended). */
export interface TurnSpent {
  agent_id: string;
  assignment_id: string;
  /** What its provider billed for its models (pi on OpenRouter); null on a plan's runtime, or a run that came without it. */
  cost_usd: number | null;
  /** What the tasks it delegated cost, each child at its own list price (`Usage.delegatedUsd`); null when none. */
  delegated_usd?: number | null;
  ended_at: string;
  /** Its agent service id: turns of one assignment in the order they started. */
  id: number;
  model: string | null;
  /** Its session's runtime: who ran a turn from before `turn.model`. */
  runtime: string | null;
  tokens_cached: number | null;
  tokens_in: number | null;
  tokens_out: number | null;
}

/** What a turn cost: billed (its dollars, or not reported without them), else equivalent at its model's list price. */
const turnCostOf = (
  t: Omit<TurnSpent, "id">,
  isBilled: boolean,
  tokens: Tokens | null
) => {
  if (isBilled) {
    return t.cost_usd === null
      ? { hasCompleteCostData: false }
      : { hasCompleteCostData: true, usd: t.cost_usd };
  }
  return t.model !== null && t.model !== "" && tokens !== null
    ? {
        ...equivalentOf(t.model, t.ended_at, tokens),
        hasCompleteCostData: isPricedOn(t.model, t.ended_at.slice(0, 10)),
      }
    : { hasCompleteCostData: false };
};

/**
 * An agent's turn: its runtime's tokens (the agent service keeps cache reads apart from `tokens_in`: input counts them here),
 * billed when it reported its dollars (a metered instance), else equivalent at its
 * model's list price; one with no model, or no usage, has none.
 */
export function spendOfTurn(t: Omit<TurnSpent, "id">): Spend {
  const own = ownSpendOfTurn(t);
  // Its delegated tasks' cost, a list-price estimate whatever the turn's basis, adds to its equivalent.
  return typeof t.delegated_usd === "number" && t.delegated_usd !== 0
    ? { ...own, equivalentUsd: (own.equivalentUsd ?? 0) + t.delegated_usd }
    : own;
}

/** A turn's own run's spend, its delegated tasks apart. */
function ownSpendOfTurn(t: Omit<TurnSpent, "id">): Spend {
  const isUsed = t.tokens_in !== null || t.tokens_out !== null;
  const tokens: Tokens = {
    cached: t.tokens_cached ?? 0,
    input: (t.tokens_in ?? 0) + (t.tokens_cached ?? 0),
    output: t.tokens_out ?? 0,
  };
  const isBilled = typeof t.cost_usd === "number";
  // Attribute metered OpenRouter Pi turns directly to OpenRouter so monthly budgets and rollups count them.
  const isOpenRouterModel =
    t.model !== null &&
    (t.model.startsWith("openrouter/") || t.model.startsWith("pi:openrouter/"));
  const provider: SpendProvider =
    isBilled && isOpenRouterModel ? "openrouter" : "unknown";
  return {
    agent: t.agent_id,
    assignment: t.assignment_id,
    at: t.ended_at,
    basis: isBilled ? "meteredUsageCost" : "estimatedListPriceCost",
    calls: 1,
    kind: "agents",
    provider,
    ...(isUsed ? { tokens } : {}),
    ...turnCostOf(t, isBilled, isUsed ? tokens : null),
  };
}

interface CloudBiller {
  /** Its row in `HOUR_PRICES`. */
  item: "mai" | "scribe";
  provider: SpendProvider;
}
const SCRIBE: CloudBiller = { item: "scribe", provider: "elevenlabs" };
const MAI: CloudBiller = { item: "mai", provider: "openrouter" };

/** Who billed a job's cloud seconds, by its transcriber. A new transcriber without its row does not compile. */
export const JOB_BILLERS: Record<
  VoiceSpending["jobs"][number]["transcriber"],
  CloudBiller
> = {
  mai: MAI,
  scribe: SCRIBE,
  speech: SCRIBE,
  "speech-mai": MAI,
};

/** The same by a voice note's stored route, which is free text; none (null) is a note from before routes, Scribe's. */
const NOTE_BILLERS = new Map<string | null, CloudBiller>([
  [null, SCRIBE],
  ["mai", MAI],
  ["mai-turns", MAI],
  ["scribe", SCRIBE],
  ["turns", SCRIBE],
  ["whole", SCRIBE],
]);

/** The recorded route identifies the service, even when an older job settles after the switch. One with no known biller has no price. */
function transcriptionSpend(
  at: string,
  billableSeconds: number | null,
  biller: CloudBiller | undefined,
  sentAt = at
): Spend {
  const rate =
    biller &&
    priceOn(HOUR_PRICES, biller.item, sentAt.slice(0, 10))?.usdPerHour;
  return {
    at,
    basis: "meteredUsageCost",
    calls: 1,
    kind: "voice",
    provider: biller?.provider ?? "unknown",
    ...(billableSeconds === null || rate === undefined
      ? { hasCompleteCostData: false }
      : { hasCompleteCostData: true, usd: (billableSeconds / 3600) * rate }),
  };
}

/**
 * Voice's spends (its `GET /spending`): a settled job's cloud seconds billed and a speech job's own work at $0; a send
 * that may have been billed not reported; a heard note's cloud seconds; its model runs on his plans, at list price.
 * What is not settled yet is only Voice's count (`unsettled`): its day waits.
 */
export function spendsOfVoice(v: VoiceSpending): Spend[] {
  return [
    ...v.jobs.flatMap((j): Spend[] => {
      const speech: Spend[] =
        j.transcriber === "speech" || j.transcriber === "speech-mai"
          ? [
              {
                at: j.at,
                basis: "meteredUsageCost",
                calls: 1,
                hasCompleteCostData: true,
                kind: "voice",
                provider: "speech",
                usd: 0,
              },
            ]
          : [];
      const seconds = j.outcome === "maybe_billed" ? null : j.billableSeconds;
      const cloud =
        seconds === 0
          ? []
          : [
              transcriptionSpend(
                j.at,
                seconds,
                JOB_BILLERS[j.transcriber],
                j.sentAt
              ),
            ];
      return [...speech, ...cloud];
    }),
    ...v.voiceNotes
      .filter((n) => n.billableSeconds !== 0)
      .map((n) =>
        transcriptionSpend(n.at, n.billableSeconds, NOTE_BILLERS.get(n.route))
      ),
    ...v.modelRuns.map((r): Spend => {
      // ponytail: Voice keeps no cache split (its input excludes cache reads), so this is an approximation; split cache reads in Voice if it matters.
      const tokens = {
        cached: 0,
        input: r.inputTokens,
        output: r.outputTokens,
      };
      if (r.provider === "openrouter") {
        return {
          at: r.at,
          basis: "meteredUsageCost",
          calls: 1,
          hasCompleteCostData: r.costUsd !== undefined,
          kind: "voice",
          ms: r.latencyMs ?? undefined,
          provider: "openrouter",
          tokens,
          ...(r.costUsd === undefined ? {} : { usd: r.costUsd }),
        };
      }
      const runtime = r.provider === "codex" ? "codex" : "claude";
      return {
        at: r.at,
        basis: "estimatedListPriceCost",
        calls: 1,
        kind: "voice",
        ms: r.latencyMs ?? undefined,
        provider: runtime,
        tokens,
        ...equivalentOf(`${runtime}:${r.model}`, r.at, tokens),
      };
    }),
  ];
}

/**
 * A window's spends: its lines' (`model.run`, `model.local`), each call's kind by the run it was made in (`runs`,
 * assembled from the same lines: `night` when it sits in a processing run, the one rule `nest` keeps), and the agent service's
 * turns ended in it (`agents`).
 */
export function spendsOf(
  lines: (Record<string, unknown> & { at: string; kind: string })[],
  // A run as `assembleRuns` gives it (structural: run-log reads spends).
  runs: {
    children?: unknown;
    id: string;
    processingRun?: unknown;
    step: string;
  }[],
  turns: TurnSpent[] = []
): Spend[] {
  const night = new Set(
    runs
      .filter((r) => Boolean(r.processingRun) || Boolean(r.children))
      .map((r) => r.id.slice(r.step.length + 1))
  );
  return [
    ...lines.flatMap((e) =>
      spendsOfLine(e, night.has(String(e.run)) ? "night" : "daytime")
    ),
    ...turns.map(spendOfTurn),
  ];
}
