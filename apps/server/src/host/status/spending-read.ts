import type { AgentServiceRead } from "../../agent-service-reads/agent-service-read";
import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import {
  matterDirectTurnsOf,
  sessionTurnsOf,
  turnsEndedIn,
} from "../../agent-service-reads/agent-service-turn-reads";
import { cached } from "../../core/cached";
import { clock, daysBefore, MIN } from "../../core/clock";
import { selectedPiModels, settings } from "../../core/settings";
import { readMatterBook } from "../../memory/matters/matters";
import { readPeople } from "../../memory/people/read-people";
import type { Basis, TurnSpent } from "../../memory/runs/run-log";
import { spendOfTurn } from "../../memory/runs/run-log";
import { dayNow, dayRange, wall } from "../../memory/time/zone-store";
import { readEngine } from "../../models/llm";
import { readOpenRouterKeyUsage } from "../../models/runtime-auth";
import type { RegisteredAgents } from "../agents/registered-agents";
import type {
  DaySpending,
  KindSpending,
  ProviderSpending,
} from "../health/spending";
import {
  meteredUsageCostOf,
  readDaySpends,
  readModelSpendingDay,
  spendingOf,
} from "../health/spending";
import { readEngineCheckFor } from "../integrations/integrations";

// `read_model_spending` and the `spending` of an agent's and a matter's reads (decision 83's wire, canvas v126): metered
// usage cost and his plans' tokens at list price (`estimatedListPriceCost`) are two bases, never summed. Agents and matters: their
// tokens, their plans' list-price estimate, and what OpenRouter charged for those on pi (`meteredUsageCost`, when any).

/** An amount on one basis. */
interface Amount<B extends Basis> {
  amount: number;
  basis: B;
  currency: "USD";
}
const amountOf = <B extends Basis>(usd: number, basis: B): Amount<B> => ({
  amount: Math.round(usd * 1e4) / 1e4,
  basis,
  currency: "USD",
});
/** How many agents and matters `read_model_spending` ranks, by tokens. */
const TOP = 5;

/** A local day's spending: its file, else read live from its records (today, or a closed day the night has not rolled up). A live read that fails throws: never a day shown as $0. */
async function readModelSpendingDayLive(
  day: string,
  isLive: boolean
): Promise<DaySpending | undefined> {
  const kept = readModelSpendingDay(day);
  if (kept || !isLive) {
    return kept;
  }
  const { spends, unsettled } = await readDaySpends(day);
  return { ...spendingOf(spends), day, unsettled };
}

/** Agent service history, read even while the agent service is off; unreadable throws (never zero tokens). */
function agentServiceValueOf<T>(read: AgentServiceRead<T>, empty: T) {
  if (read.state === "unreadable") {
    throw new Error(`agent service: ${read.why}`);
  }
  return read.state === "ok" ? read.value : empty;
}

function merged<T extends ProviderSpending | KindSpending>(
  parts: T[],
  keyOf: (t: T) => string
) {
  const by = new Map<string, T>();
  for (const t of parts) {
    const was = by.get(keyOf(t));
    by.set(
      keyOf(t),
      was
        ? {
            ...was,
            billedUsd: was.billedUsd + t.billedUsd,
            calls: was.calls + t.calls,
            equivalentUsd: was.equivalentUsd + t.equivalentUsd,
            tokens: was.tokens + t.tokens,
            ...("hasCompleteCostData" in was && "hasCompleteCostData" in t
              ? {
                  basis: was.basis === "meteredUsageCost" ? was.basis : t.basis,
                  hasCompleteCostData:
                    was.hasCompleteCostData && t.hasCompleteCostData,
                }
              : {}),
          }
        : t
    );
  }
  return [...by.values()];
}

/** The agents' metered usage dollars (on pi), shown beside their list-price estimate only when any. */
const meteredUsageCostWhenPositive = (usd: number) =>
  usd > 0 ? { meteredUsageCost: amountOf(usd, "meteredUsageCost") } : {};

/**
 * Turns as `{tokens, estimatedListPriceCost, meteredUsageCost?, hasCompleteCostData}`: `meteredUsageCost` when any was metered (a metered provider's billed dollars); `hasCompleteCostData` false when one has
 * no price, cost or usage (its amounts a floor).
 */
const turnSpendingOf = (turns: TurnSpent[]) => {
  const spends = turns.map(spendOfTurn);
  const meteredUsageCost = spends.reduce((n, s) => n + (s.usd ?? 0), 0);
  const estimatedListPriceCost = spends.reduce(
    (n, s) => n + (s.equivalentUsd ?? 0),
    0
  );
  const hasCompleteCostData = spends.every((s) => s.hasCompleteCostData);
  return {
    ...meteredUsageCostWhenPositive(meteredUsageCost),
    estimatedListPriceCost: amountOf(
      estimatedListPriceCost,
      "estimatedListPriceCost"
    ),
    hasCompleteCostData,
    tokens: spends.reduce(
      (n, s) => n + (s.tokens ? s.tokens.input + s.tokens.output : 0),
      0
    ),
  };
};

/** Turns grouped by known matter, ranked by tokens, the first `TOP`. */
function topOf(
  turns: ReturnType<typeof turnsEndedIn>,
  names: ReadonlyMap<string, string>
) {
  const by = new Map<string, TurnSpent[]>();
  for (const t of turns) {
    const key = t.matter_id;
    if (key !== null && names.has(key)) {
      const list = by.get(key);
      if (list) {
        list.push(t);
      } else {
        by.set(key, [t]);
      }
    }
  }
  return [...by]
    .map(([id, list]) => ({ id, ...turnSpendingOf(list) }))
    .toSorted((a, b) => b.tokens - a.tokens)
    .slice(0, TOP);
}

/** The month's matters by their turns' tokens. Unknown historical matters contribute only to overall totals. */
async function readTops(turns: ReturnType<typeof turnsEndedIn>) {
  const book = turns.some((t) => t.matter_id !== null && t.matter_id !== "")
    ? await readMatterBook(await readPeople(), dayNow())
    : [];
  const names = new Map(book.map((m) => [m.id, m.name]));
  return {
    topMatters: topOf(turns, names).map((t) => ({
      matter: names.get(t.id) ?? t.id,
      ...t,
    })),
  };
}

/** The first day of the month after `month`. */
const monthAfter = (month: string) =>
  `${daysBefore(`${month}-28`, -4).slice(0, 7)}-01`;

/** The month-end figure waits for this many closed days with Life on OpenRouter: fewer say nothing of the month. */
const CLOSED_DAYS_FOR_MONTH_END = 4;

/**
 * What OpenRouter costs him: the credit left (his engine's own check, `readEngineCheckFor`; absent when unknown or with
 * another engine), what it charged for memory and voice, and his agents' turns on it, which T3 reports without their
 * charge: their list-price estimate, never added to it. `monthEnd`: memory and voice at their daily
 * average from the first day of the month that has any, over the days from then on.
 */
async function readOpenRouterSpending(
  held: DaySpending[],
  turns: ReturnType<typeof turnsEndedIn>,
  today: string | undefined
) {
  // Tasks a turn delegated ran on accounts of their own.
  const onIt = turns
    .filter(
      (t) =>
        t.model?.startsWith("openrouter/") === true ||
        t.model?.includes(":openrouter/") === true
    )
    .map((t) => ({ ...t, delegated_usd: null }));
  // Billed OpenRouter Pi turns are already counted in `agents`; exclude them from `memoryAndVoice` so they are never double-counted.
  const agentBilledByDay = new Map<string, number>();
  for (const t of onIt) {
    if (typeof t.cost_usd === "number") {
      const day = wall(t.ended_at).day;
      agentBilledByDay.set(day, (agentBilledByDay.get(day) ?? 0) + t.cost_usd);
    }
  }
  const rows = held.flatMap(({ byProvider, day }) =>
    byProvider
      .filter((p) => p.provider === "openrouter")
      .map((p) => ({
        ...p,
        billedUsd: Math.max(0, p.billedUsd - (agentBilledByDay.get(day) ?? 0)),
        day,
      }))
  );
  const current = settings();
  const isOpenRouterActive =
    readEngine() === "openrouter" ||
    current.backfillEngine === "openrouter" ||
    current.portraitEngine === "openrouter" ||
    selectedPiModels(current).size > 0 ||
    current.voice?.transcriber === "mai" ||
    current.voice?.transcriber === "hybrid" ||
    current.voice?.heyLifeTranscriber === "mai";
  const [credits, keyUsage] = isOpenRouterActive
    ? await Promise.all([
        readEngineCheckFor("openrouter").then((r) => r.credits ?? undefined),
        today !== undefined
          ? cached("openrouter key usage", MIN, () => readOpenRouterKeyUsage())
          : Promise.resolve(undefined),
      ])
    : [undefined, undefined];
  if (
    rows.length === 0 &&
    onIt.length === 0 &&
    credits === undefined &&
    keyUsage === undefined
  ) {
    return {};
  }
  const billed = rows.reduce((n, p) => n + p.billedUsd, 0);
  // Days before he installed Life, or moved to OpenRouter, cost nothing and say nothing of the days ahead.
  const first = rows.map((p) => p.day).toSorted()[0];
  const closed = held.filter(
    (d) => first !== undefined && d.day >= first && d.day !== today
  ).length;
  const spanDays =
    today === undefined || first === undefined
      ? 0
      : Number(daysBefore(monthAfter(today.slice(0, 7)), 1).slice(8)) -
        Number(first.slice(8)) +
        1;
  const average =
    rows.filter((p) => p.day !== today).reduce((n, p) => n + p.billedUsd, 0) /
    Math.max(closed, 1);
  return {
    openRouter: {
      agents: turnSpendingOf(onIt),
      ...(credits === undefined
        ? {}
        : {
            creditLeft: {
              amount: Math.round(credits * 100) / 100,
              currency: "USD" as const,
            },
          }),
      ...(keyUsage === undefined
        ? {}
        : {
            totalMonthly: amountOf(keyUsage.usageMonthly, "meteredUsageCost"),
          }),
      memoryAndVoice: {
        hasCompleteCostData: rows.every((p) => p.hasCompleteCostData),
        meteredUsageCost: amountOf(billed, "meteredUsageCost"),
        ...(today !== undefined && closed >= CLOSED_DAYS_FOR_MONTH_END
          ? {
              monthEnd: amountOf(
                Math.max(billed, average * spanDays),
                "meteredUsageCost"
              ),
            }
          : {}),
      },
    },
  };
}

/** Each day held of `month` (today always, live), and the month's last day so far. A read that fails throws. */
async function readHeldDays(month: string, today: string) {
  const isCurrent = month === today.slice(0, 7);
  // A past month ends the day before the next month's first.
  const end = isCurrent ? today : daysBefore(monthAfter(month), 1);
  const days: string[] = [];
  for (let d = `${month}-01`; d <= end; d = daysBefore(d, -1)) {
    days.push(d);
  }
  const held = (
    await Promise.all(days.map((d) => readModelSpendingDayLive(d, isCurrent)))
  ).flatMap((d) => (d ? [d] : []));
  return { end, held, isCurrent };
}

/**
 * What was really charged this month by kind, for Life's window: no matter book, no ranking. Voice stays its own line,
 * an estimate: it never enters `paidUsd` or `paidTodayUsd`. A floor: some work has no charge known yet.
 */
export async function readPaidThisMonth(today = dayNow()) {
  const { held } = await readHeldDays(today.slice(0, 7), today);
  const billed = (days: DaySpending[], isVoice: boolean) =>
    days
      .flatMap((d) => d.byKind)
      .filter((k) => (k.kind === "voice") === isVoice)
      .reduce((n, k) => n + k.billedUsd, 0);
  const kinds = merged(
    held.flatMap((d) => d.byKind),
    (k) => k.kind
  );
  const usdOf = (...of: string[]) =>
    kinds
      .filter((k) => of.includes(k.kind))
      .reduce((n, k) => n + k.billedUsd, 0);
  return {
    agentsUsd: usdOf("agents"),
    isFloor: held
      .flatMap((d) => d.byProvider)
      .some((p) => p.basis === "meteredUsageCost" && !p.hasCompleteCostData),
    // Only voice work settles late.
    isSpeechFloor: held.some((d) => d.unsettled > 0),
    memoryUsd: usdOf("night", "daytime"),
    paidTodayUsd: billed(
      held.filter((d) => d.day === today),
      false
    ),
    paidUsd: billed(held, false),
    speechUsd: billed(held, true),
    webSearchUsd: usdOf("web_search"),
  };
}

/** `read_model_spending`: his month (default the current one), each day held, today always; billed and equivalent apart. A read that fails throws. */
export async function readModelSpending(month = dayNow().slice(0, 7)) {
  const today = dayNow();
  const { end, held, isCurrent } = await readHeldDays(month, today);
  const todays = isCurrent
    ? held.find((d) => d.day === today)
    : await readModelSpendingDayLive(today, true);
  const providers = merged(
    held.flatMap((d) => d.byProvider),
    (p) => p.provider
  );
  const kinds = merged(
    held.flatMap((d) => d.byKind),
    (k) => k.kind
  );
  const { from = "", to } = dayRange(`${month}-01`, end);
  const turns = agentServiceValueOf(
    readAgentServiceStore((db) => turnsEndedIn(db, from, to), [], true),
    []
  );
  return {
    // The agents run on his plans (tokens and their list price, never a billed $0), and on pi billed by OpenRouter.
    byKind: kinds.map((k) => ({
      ...(k.kind === "agents"
        ? {
            estimatedListPriceCost: amountOf(
              k.equivalentUsd,
              "estimatedListPriceCost"
            ),
            ...meteredUsageCostWhenPositive(k.billedUsd),
          }
        : {
            meteredUsageCost: amountOf(k.billedUsd, "meteredUsageCost"),
          }),
      kind: k.kind,
      ...(k.tokens > 0 ? { tokens: k.tokens } : {}),
    })),
    byProvider: providers.map((p) => ({
      provider: p.provider,
      ...(p.basis === "meteredUsageCost"
        ? { meteredUsageCost: amountOf(p.billedUsd, "meteredUsageCost") }
        : meteredUsageCostWhenPositive(p.billedUsd)),
      ...(p.basis === "estimatedListPriceCost" || p.equivalentUsd > 0
        ? {
            estimatedListPriceCost: amountOf(
              p.equivalentUsd,
              "estimatedListPriceCost"
            ),
          }
        : {}),
      ...(p.tokens > 0 ? { tokens: p.tokens } : {}),
      hasCompleteCostData: p.hasCompleteCostData,
    })),
    days: held.map((d) => ({
      day: d.day,
      meteredUsageCost: amountOf(meteredUsageCostOf(d), "meteredUsageCost"),
    })),
    month: amountOf(
      held.reduce((n, d) => n + meteredUsageCostOf(d), 0),
      "meteredUsageCost"
    ),
    observedAt: clock().toISOString(),
    today: amountOf(
      todays ? meteredUsageCostOf(todays) : 0,
      "meteredUsageCost"
    ),
    // Voice work not settled when its day was written (or now, today): not counted, so the month is a floor.
    unsettled: held.reduce((n, d) => n + d.unsettled, 0),
    ...(await readOpenRouterSpending(
      held,
      turns,
      isCurrent ? today : undefined
    )),
    ...(await readTops(turns)),
  };
}

/** `read_registered_agents` with each agent's `spending` in its current session (since, tokens, equivalent, reported, provider); none when the agent service can't be read. */
export function withAgentSpending(read: RegisteredAgents) {
  const service = readAgentServiceStore(
    (db) =>
      sessionTurnsOf(
        db,
        read.agents.map((a) => a.id)
      ),
    { sessions: [], turns: [] },
    true
  );
  if (service.state !== "ok") {
    return { ...read };
  }
  const { sessions, turns } = service.value;
  return {
    ...read,
    agents: read.agents.map((a) => ({
      ...a,
      spending: {
        ...turnSpendingOf(turns.filter((t) => t.agent_id === a.id)),
        /** The T3 instance its turns ran on: who bills them is T3's to say. */
        provider: a.runtime,
        since: sessions.find((s) => s.agent_id === a.id)?.started_at ?? null,
      },
    })),
  };
}

/** A matter's spending (`read_matter`): its turns at claim, read even while the agent service is off; none when the agent service can't be read. */
export function readMatterSpending(id: string) {
  const service = readAgentServiceStore(
    (db) => matterDirectTurnsOf(db, id),
    [],
    true
  );
  return service.state === "ok" ? turnSpendingOf(service.value) : undefined;
}
