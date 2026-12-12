import type { DeskRead } from "../../agent-service-reads/agent-service-read";
import {
  assignmentOf,
  readAgentServiceStore,
} from "../../agent-service-reads/agent-service-read";
import {
  matterDirectTurnsOf,
  sessionTurnsOf,
  turnsEndedIn,
} from "../../agent-service-reads/agent-service-turn-reads";
import { clock, daysBefore } from "../../core/clock";
import { readMatterBook } from "../../memory/matters/matters";
import { readPeople } from "../../memory/people/read-people";
import type {
  Basis,
  SpendKind,
  SpendProvider,
  TurnSpent,
} from "../../memory/runs/spends";
import { providerOfRuntime, spendsOfTurn } from "../../memory/runs/spends";
import { dayNow, dayRange } from "../../memory/time/zone-store";
import type { RegisteredAgents } from "../agents/registered-agents";
import type { DaySpending, KindSpending, ProviderSpending } from "./spending";
import {
  meteredUsageCostOf,
  readDaySpends,
  readSpendingDay,
  spendingOf,
} from "./spending";

// `read_model_spending` and the `spending` of an agent's and a matter's reads (decision 83's wire, canvas v126): billed
// dollars and his plans' tokens at list price (`equivalent`) are two bases, never summed. Agents and matters: their
// tokens, their plans' equivalent, and what OpenRouter billed for those on pi (`billed`, when any).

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
async function readSpendingDayLive(
  day: string,
  isLive: boolean
): Promise<DaySpending | undefined> {
  const kept = readSpendingDay(day);
  if (kept || !isLive) {
    return kept;
  }
  const { spends, unsettled } = await readDaySpends(day);
  return { ...spendingOf(spends), day, unsettled };
}

/** Agent service history, read even while the agent service is off; unreadable throws (never zero tokens). */
function agentServiceValueOf<T>(read: DeskRead<T>, empty: T) {
  if (read.state === "unreadable") {
    throw new Error(`desk: ${read.why}`);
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
            ...("reported" in was && "reported" in t
              ? { reported: was.reported && t.reported }
              : {}),
          }
        : t
    );
  }
  return [...by.values()];
}

/** The agents' billed dollars (on pi), shown beside their equivalent only when any. */
const meteredUsageCostWhenPositive = (usd: number) =>
  usd > 0 ? { billed: amountOf(usd, "billed") } : {};

/**
 * Turns as `{tokens, equivalent, billed?, reported}`: `billed` when any was billed (pi: models and web searches); `reported` false when one has
 * no price, cost or usage (its amounts a floor).
 */
const turnSpendingOf = (turns: TurnSpent[]) => {
  const spends = turns.flatMap(spendsOfTurn);
  const meteredUsageCost = spends.reduce((n, s) => n + (s.usd ?? 0), 0);
  const estimatedListPriceCost = spends.reduce(
    (n, s) => n + (s.equivalentUsd ?? 0),
    0
  );
  const hasCompleteCostData = spends.every((s) => s.reported);
  return {
    ...meteredUsageCostWhenPositive(meteredUsageCost),
    equivalent: amountOf(estimatedListPriceCost, "equivalent"),
    reported: hasCompleteCostData,
    tokens: spends.reduce(
      (n, s) => n + (s.tokens ? s.tokens.input + s.tokens.output : 0),
      0
    ),
  };
};

/** Turns grouped by `keyOf`, ranked by tokens, the first `TOP`. */
function topOf(
  turns: TurnSpent[],
  keyOf: (t: TurnSpent) => string | undefined
) {
  const by = new Map<string, TurnSpent[]>();
  for (const t of turns) {
    const key = keyOf(t);
    if (key) {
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

/** The month's matters by their turns' tokens, by id, named last: a turn's matter is its assignment's (`matter_id`). The book is read only when one has a matter. */
async function readTops(from: string, to: string) {
  const { matters, turns } = agentServiceValueOf(
    readAgentServiceStore(
      (db) => {
        const ended = turnsEndedIn(db, from, to);
        return {
          matters: [...new Set(ended.map((t) => t.assignment_id))].flatMap(
            (id) => {
              const matter = assignmentOf(db, id)?.matter_id;
              return matter ? [[id, matter] as const] : [];
            }
          ),
          turns: ended,
        };
      },
      { matters: [], turns: [] },
      true
    ),
    { matters: [], turns: [] }
  );
  const book =
    matters.length > 0
      ? await readMatterBook(await readPeople(), dayNow())
      : [];
  const byId = new Map(book.map((v) => [v.id, v]));
  const matterOf = new Map(
    matters.flatMap(([asg, id]) => {
      const m = byId.get(id);
      return m ? [[asg, m] as const] : [];
    })
  );
  return {
    topMatters: topOf(turns, (t) => matterOf.get(t.assignment_id)?.id).map(
      (t) => ({
        matter: [...matterOf.values()].find((m) => m.id === t.id)?.name ?? t.id,
        ...t,
      })
    ),
  };
}

/** `read_model_spending`: his month (default the current one), each day held, today always; billed and equivalent apart. A read that fails throws. */
export async function readSpending(month = dayNow().slice(0, 7)) {
  const today = dayNow();
  const isCurrent = month === today.slice(0, 7);
  // A past month ends the day before the next month's first.
  const end = isCurrent
    ? today
    : daysBefore(`${daysBefore(`${month}-28`, -4).slice(0, 7)}-01`, 1);
  const days: string[] = [];
  for (let d = `${month}-01`; d <= end; d = daysBefore(d, -1)) {
    days.push(d);
  }
  const held = (
    await Promise.all(days.map((d) => readSpendingDayLive(d, isCurrent)))
  ).flatMap((d) => (d ? [d] : []));
  const todays = isCurrent
    ? held.find((d) => d.day === today)
    : await readSpendingDayLive(today, true);
  const providers = merged(
    held.flatMap((d) => d.byProvider),
    (p) => p.provider
  );
  const kinds = merged(
    held.flatMap((d) => d.byKind),
    (k) => k.kind
  );
  const { from = "", to } = dayRange(`${month}-01`, end);
  return {
    // The agents run on his plans (tokens and their list price, never a billed $0), and on pi billed by OpenRouter.
    byKind: kinds.map((k) => ({
      ...(k.kind === "agents"
        ? {
            equivalent: amountOf(k.equivalentUsd, "equivalent"),
            ...meteredUsageCostWhenPositive(k.billedUsd),
          }
        : { billed: amountOf(k.billedUsd, "billed") }),
      kind: k.kind as SpendKind,
      ...(k.tokens > 0 ? { tokens: k.tokens } : {}),
    })),
    byProvider: providers.map((p) => ({
      provider: p.provider as SpendProvider,
      ...(p.basis === "billed"
        ? { billed: amountOf(p.billedUsd, "billed") }
        : { equivalent: amountOf(p.equivalentUsd, "equivalent") }),
      ...(p.tokens > 0 ? { tokens: p.tokens } : {}),
      reported: p.reported,
    })),
    days: held.map((d) => ({
      billed: amountOf(meteredUsageCostOf(d), "billed"),
      day: d.day,
    })),
    month: amountOf(
      held.reduce((n, d) => n + meteredUsageCostOf(d), 0),
      "billed"
    ),
    observedAt: clock().toISOString(),
    today: amountOf(todays ? meteredUsageCostOf(todays) : 0, "billed"),
    // Voice work not settled when its day was written (or now, today): not counted, so the month is a floor.
    unsettled: held.reduce((n, d) => n + d.unsettled, 0),
    ...(await readTops(from, to)),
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
        provider: providerOfRuntime(a.runtime),
        since: sessions.find((s) => s.agent_id === a.id)?.started_at ?? null,
      },
    })),
  };
}

/** A matter's spending (`read_matter`): the turns of its assignments (`matter_id`), read even while the agent service is off; none when the agent service can't be read. */
export function readMatterSpending(id: string) {
  const service = readAgentServiceStore(
    (db) => matterDirectTurnsOf(db, id),
    [],
    true
  );
  return service.state === "ok" ? turnSpendingOf(service.value) : undefined;
}
