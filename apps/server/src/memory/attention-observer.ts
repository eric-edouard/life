import { join } from "node:path";
import { z } from "zod";
import { clock, daysBefore } from "../core/clock";
import type { Engine } from "../core/names";
import { payments } from "../payments/backend";
import {
  type AttentionMatter,
  AttentionResolve,
  type AttentionSource,
  AttentionUpsert,
} from "../records/attention";
import type { MadeBy } from "../records/fields";
import { readAppointments } from "./appointments";
import {
  type AttentionBatchItem,
  sourceOfChannel,
  subjectOfMatter,
} from "./attention-filter";
import {
  applyResolve,
  applyUpsert,
  attentionMatterIdOf,
  type FreshRead,
  verifySources,
} from "./attention-state";
import { sourceRefOf } from "./deletions";
import { findUnit } from "./find-refs";
import { attentionPolicyHash, attentionRulesNow } from "./instructions";
import { begin, readsOf } from "./run";
import { search } from "./search";
import { readPeople } from "./who";
import { fetchOf, unitLines } from "./words";
import { dayNow } from "./zones";

// Stage 2 Bounded Read-Request Matter Observer:
// TypeScript-driven JSON read-request loop over `begin`/`run.ask`/`readsOf` (zero native tools,
// hard cap 3 rounds / 6 reads per round). Executes bounded read-only lookups (`unit` via `fetchOf`,
// `search`, `payments`, local `readAppointments`) and validates every mutation through `attention-state.ts`.

export const ATTENTION_OBSERVER_PROMPT = "memory-attention-observer.v1";
export const MAX_OBSERVER_ROUNDS = 3;
export const MAX_READS_PER_ROUND = 6;

const isoDay = z.iso.date();

export const ReadRequest = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("unit"), unitId: z.string().min(1) }).strict(),
  z
    .object({
      from: isoDay.optional(),
      kind: z.literal("search"),
      query: z.string().trim().min(1).max(200),
      to: isoDay.optional(),
    })
    .strict(),
  z
    .object({
      from: isoDay.optional(),
      kind: z.literal("payments"),
      query: z.string().trim().min(1).max(200).optional(),
      to: isoDay.optional(),
    })
    .strict(),
  z.object({ kind: z.literal("appointments") }).strict(),
]);
export type ReadRequest = z.infer<typeof ReadRequest>;

const ObserverTurn = z
  .object({
    need: z.array(ReadRequest).max(MAX_READS_PER_ROUND).optional(),
    resolves: z.array(z.unknown()).optional(),
    upserts: z.array(z.unknown()).optional(),
  })
  .strict();

export interface ObserverReadResult {
  /** FreshRead entries verified by this read, keyed by canonical `sourceRef`. */
  fresh: Record<string, FreshRead>;
  payload?: unknown;
  request: ReadRequest;
  status: "ok" | "unavailable";
}

export interface ObserverReaders {
  appointments: () => Promise<ObserverReadResult>;
  payments: (
    req: Extract<ReadRequest, { kind: "payments" }>
  ) => Promise<ObserverReadResult>;
  search: (
    req: Extract<ReadRequest, { kind: "search" }>
  ) => Promise<ObserverReadResult>;
  unit: (
    req: Extract<ReadRequest, { kind: "unit" }>
  ) => Promise<ObserverReadResult>;
}

const unavailable = (request: ReadRequest): ObserverReadResult => ({
  fresh: {},
  request,
  status: "unavailable",
});

const FETCH_MISSING =
  /^\((?:not found|nothing found|no words:|no conversation|no unit)/m;

const isTurnRef = (id: string) => id.includes(":") && id.includes("@");

async function readUnitForObserver(
  req: Extract<ReadRequest, { kind: "unit" }>
): Promise<ObserverReadResult> {
  try {
    const text = await fetchOf(req.unitId);
    if (FETCH_MISSING.test(text)) {
      return unavailable(req);
    }
    const fresh: Record<string, FreshRead> = {};
    const sourceRefs: string[] = [];
    if (req.unitId.startsWith("unit_")) {
      const found = await findUnit(req.unitId);
      if ("why" in found || !found.unit) {
        return unavailable(req);
      }
      const lines = unitLines(found.unit, await readPeople());
      for (const m of lines?.built.messages ?? []) {
        const ref = sourceRefOf(found.unit.source, m.id);
        if (ref.length > 0) {
          fresh[ref] = { text: m.text };
          sourceRefs.push(ref);
        }
      }
    } else if (isTurnRef(req.unitId)) {
      fresh[req.unitId] = { text };
      sourceRefs.push(req.unitId);
    }
    return {
      fresh,
      payload: { sourceRefs, text: text.slice(0, 12_000) },
      request: req,
      status: "ok",
    };
  } catch {
    return unavailable(req);
  }
}

/** Default read-only lookups backed by Life's own deletion-aware readers (offline-safe, no network). */
export function defaultObserverReaders(now: Date = clock()): ObserverReaders {
  const today = dayNow(now);
  return {
    appointments: () => {
      try {
        const stored = readAppointments();
        if (!stored) {
          return Promise.resolve(unavailable({ kind: "appointments" }));
        }
        const fresh: Record<string, FreshRead> = {};
        for (const a of stored.appointments) {
          fresh[a.id] = { verifiedRecord: true };
        }
        return Promise.resolve({
          fresh,
          payload: stored.appointments.slice(0, 50),
          request: { kind: "appointments" },
          status: "ok",
        });
      } catch {
        return Promise.resolve(unavailable({ kind: "appointments" }));
      }
    },
    payments: async (req) => {
      try {
        const backend = payments();
        if (!backend) {
          return unavailable(req);
        }
        const list = await backend.between(
          req.from ?? daysBefore(today, 30),
          req.to ?? today
        );
        const q = req.query?.toLowerCase();
        const filtered = q
          ? list.filter((p) =>
              `${p.merchant} ${p.note ?? ""} ${p.category ?? ""}`
                .toLowerCase()
                .includes(q)
            )
          : list;
        const sliced = filtered.slice(0, 30);
        const fresh: Record<string, FreshRead> = {};
        for (const p of sliced) {
          fresh[p.id] = { verifiedRecord: true };
        }
        return {
          fresh,
          payload: sliced,
          request: req,
          status: "ok",
        };
      } catch {
        return unavailable(req);
      }
    },
    search: async (req) => {
      try {
        const text = await search(req.query, {
          ...(req.from ? { from: req.from } : {}),
          ...(req.to ? { to: req.to } : {}),
        });
        return {
          fresh: {},
          payload: text.slice(0, 12_000),
          request: req,
          status: "ok",
        };
      } catch {
        return unavailable(req);
      }
    },
    unit: readUnitForObserver,
  };
}

async function runRead(
  req: ReadRequest,
  readers: ObserverReaders
): Promise<ObserverReadResult> {
  switch (req.kind) {
    case "unit":
      return await readers.unit(req);
    case "search":
      return await readers.search(req);
    case "payments":
      return await readers.payments(req);
    case "appointments":
      return await readers.appointments();
    default: {
      const exhaustive: never = req;
      return unavailable(exhaustive);
    }
  }
}

export type ObserverAsk = (input: unknown, round: number) => Promise<unknown>;

export interface ObserveRejection {
  id?: string;
  kind: "parse" | "resolve" | "upsert";
  missing?: string[];
  reason: string;
}

export interface ObserveResult {
  applied: AttentionMatter[];
  rejected: ObserveRejection[];
  rounds: number;
}

const sourceKeyOf = (s: AttentionSource) =>
  `${s.sourceRef}\0${s.at}\0${s.channel ?? ""}\0${s.quote ?? ""}`;

/** Records supplied batch items into `readInRun` under both raw and canonical `sourceRefOf` keys. */
function seedFreshReads(
  items: readonly AttentionBatchItem[],
  readInRun: Map<string, FreshRead>
) {
  for (const item of items) {
    const entry: FreshRead = { text: item.text };
    readInRun.set(item.sourceRef, entry);
    const canonical = sourceRefOf(item.channel, item.sourceRef);
    if (canonical.length > 0) {
      readInRun.set(canonical, entry);
    }
  }
}

interface MutationContext {
  at: string;
  madeBy?: MadeBy;
  policyHashFor: (m: AttentionMatter) => string;
  policyHashOfUpsert: (u: AttentionUpsert, resolvedId: string) => string;
  readInRun: ReadonlyMap<string, FreshRead>;
}

function applyOneUpsert(
  upsert: AttentionUpsert,
  byId: Map<string, AttentionMatter>,
  opts: MutationContext
):
  | { matter: AttentionMatter; ok: true }
  | { ok: false; rejection: ObserveRejection } {
  const existing = upsert.id
    ? byId.get(upsert.id)
    : [...byId.values()].find((m) => m.matterKey === upsert.matterKey);
  const carried = new Set((existing?.sources ?? []).map(sourceKeyOf));
  const newSources = upsert.sources.filter((s) => !carried.has(sourceKeyOf(s)));
  if (newSources.length > 0) {
    const checked = verifySources(newSources, opts.readInRun);
    if (!checked.ok) {
      return {
        ok: false,
        rejection: {
          id: existing?.id ?? upsert.id,
          kind: "upsert",
          missing: checked.missing,
          reason: "unverified_sources",
        },
      };
    }
  }
  const resolvedId =
    existing?.id ?? upsert.id ?? attentionMatterIdOf(upsert.matterKey);
  const res = applyUpsert(existing, upsert, {
    at: opts.at,
    madeBy: opts.madeBy,
    policyHash: opts.policyHashOfUpsert(upsert, resolvedId),
  });
  if (!res.ok) {
    return {
      ok: false,
      rejection: {
        id: resolvedId,
        kind: "upsert",
        reason: res.reason,
      },
    };
  }
  return { matter: res.matter, ok: true };
}

function applyOneResolve(
  resolve: AttentionResolve,
  byId: Map<string, AttentionMatter>,
  opts: MutationContext
):
  | { matter: AttentionMatter; ok: true }
  | { ok: false; rejection: ObserveRejection } {
  const existing = byId.get(resolve.id);
  if (!existing) {
    return {
      ok: false,
      rejection: { id: resolve.id, kind: "resolve", reason: "not_found" },
    };
  }
  const res = applyResolve(existing, resolve, {
    at: opts.at,
    madeBy: opts.madeBy,
    policyHash: opts.policyHashFor(existing),
    readInRun: opts.readInRun,
  });
  if (!res.ok) {
    return {
      ok: false,
      rejection: {
        id: resolve.id,
        kind: "resolve",
        ...(res.missing ? { missing: res.missing } : {}),
        reason: res.reason,
      },
    };
  }
  return { matter: res.matter, ok: true };
}

function applyTurnMutations(
  turn: z.infer<typeof ObserverTurn> | undefined,
  byId: Map<string, AttentionMatter>,
  opts: MutationContext
): { applied: AttentionMatter[]; rejected: ObserveRejection[] } {
  const applied: AttentionMatter[] = [];
  const rejected: ObserveRejection[] = [];
  if (!turn) {
    return { applied, rejected };
  }
  const record = (
    r:
      | { matter: AttentionMatter; ok: true }
      | { ok: false; rejection: ObserveRejection }
  ) => {
    if (r.ok) {
      byId.set(r.matter.id, r.matter);
      applied.push(r.matter);
    } else {
      rejected.push(r.rejection);
    }
  };
  for (const rawUpsert of turn.upserts ?? []) {
    const parsed = AttentionUpsert.safeParse(rawUpsert);
    if (!parsed.success) {
      rejected.push({ kind: "upsert", reason: "invalid_schema" });
      continue;
    }
    record(applyOneUpsert(parsed.data, byId, opts));
  }
  for (const rawResolve of turn.resolves ?? []) {
    const parsed = AttentionResolve.safeParse(rawResolve);
    if (!parsed.success) {
      rejected.push({ kind: "resolve", reason: "invalid_schema" });
      continue;
    }
    record(applyOneResolve(parsed.data, byId, opts));
  }
  return { applied, rejected };
}

/** Builds the JSON payload sent to Stage 2 Observer for one round. */
const roundPayloadOf = (
  input: {
    items: readonly AttentionBatchItem[];
    matters: readonly AttentionMatter[];
  },
  reads: readonly ObserverReadResult[],
  rules: ReturnType<typeof attentionRulesNow>,
  at: string,
  round: number
) => ({
  items: input.items,
  matters: input.matters.map((m) => ({
    areas: m.areas,
    benefit: m.benefit ?? null,
    closedAt: m.closedAt ?? null,
    deadline: m.deadline,
    delayCost: m.delayCost ?? null,
    delivery: m.delivery,
    evidence: m.evidence,
    feedback: m.feedback,
    goal: m.goal,
    id: m.id,
    impact: m.impact,
    matterKey: m.matterKey,
    nextCheck: m.nextCheck,
    nextStep: m.nextStep ?? null,
    people: m.people,
    projects: m.projects,
    snoozedUntil: m.snoozedUntil,
    sources: m.sources,
    state: m.state,
    steps: m.steps,
    title: m.title,
    unknowns: m.unknowns,
  })),
  now: at,
  reads: reads.map((r) => ({
    payload: r.payload ?? null,
    request: r.request,
    status: r.status,
  })),
  round,
  roundsRemaining: MAX_OBSERVER_ROUNDS - round,
  rules: rules.map((r) => ({
    effect: r.effect,
    scope: r.scope,
    text: r.text,
  })),
});

/**
 * Runs the Stage 2 Bounded Read-Request Observer over `items` and `matters`:
 * at most `MAX_OBSERVER_ROUNDS` (3) calls, at most `MAX_READS_PER_ROUND` (6) reads per round,
 * zero native tools, and server-enforced validation via `attention-state.ts`.
 */
export async function observeAttention(
  input: {
    items: readonly AttentionBatchItem[];
    matters: readonly AttentionMatter[];
  },
  opts: {
    ask?: ObserverAsk;
    engine?: Engine;
    madeBy?: MadeBy;
    now?: Date;
    readers?: ObserverReaders;
  } = {}
): Promise<ObserveResult> {
  const now = opts.now ?? clock();
  const at = now.toISOString();
  const rules = attentionRulesNow(now);
  const policyHashFor = (m: AttentionMatter) =>
    attentionPolicyHash(subjectOfMatter(m), rules);
  const policyHashOfUpsert = (u: AttentionUpsert, resolvedId: string) =>
    attentionPolicyHash(
      {
        channels: [
          ...new Set(u.sources.flatMap((s) => (s.channel ? [s.channel] : []))),
        ],
        matter: resolvedId,
        people: u.people,
        projects: u.projects,
      },
      rules
    );
  const readers = opts.readers ?? defaultObserverReaders(now);
  const readInRun = new Map<string, FreshRead>();
  seedFreshReads(input.items, readInRun);

  const byId = new Map(input.matters.map((m) => [m.id, m]));
  const reads: ObserverReadResult[] = [];
  let finalTurn: z.infer<typeof ObserverTurn> | undefined;
  let parseFailed = false;
  let rounds = 0;

  const step = opts.ask
    ? undefined
    : await begin(
        "attention-observer",
        "main",
        { items: input.items.length, matters: input.matters.length },
        opts.engine
      );
  const readItems =
    input.items.length > 0
      ? input.items.map((i) => ({
          source: sourceOfChannel(i.channel),
          unit: i.unitId ?? i.sourceRef,
        }))
      : input.matters.map((m) => ({
          source: "memory" as const,
          unit: m.id,
        }));
  const askOnceRound = (payload: unknown, round: number) =>
    opts.ask
      ? opts.ask(payload, round)
      : step?.ask({
          dir: join(step.dir, `round-${round}`),
          input: payload,
          prompt: ATTENTION_OBSERVER_PROMPT,
          reads: readsOf(
            readItems.length > 0
              ? readItems
              : [{ source: "memory", unit: "attention-sweep" }]
          ),
        });

  try {
    for (let round = 1; round <= MAX_OBSERVER_ROUNDS; round += 1) {
      rounds = round;
      const payload = roundPayloadOf(input, reads, rules, at, round);
      // biome-ignore lint/performance/noAwaitInLoops: sequential read-request loop capped at 3 rounds
      const raw = await askOnceRound(payload, round);
      const parsed = ObserverTurn.safeParse(raw);
      if (!parsed.success) {
        finalTurn = undefined;
        parseFailed = true;
        break;
      }
      finalTurn = parsed.data;
      if (!parsed.data.need?.length || round === MAX_OBSERVER_ROUNDS) {
        break;
      }
      const batch = parsed.data.need.slice(0, MAX_READS_PER_ROUND);
      const results = await Promise.all(
        batch.map((req) => runRead(req, readers))
      );
      for (const r of results) {
        reads.push(r);
        for (const [k, v] of Object.entries(r.fresh)) {
          readInRun.set(k, v);
        }
      }
    }
    step?.end({ ok: parseFailed ? 0 : 1, rounds });
  } catch (e) {
    step?.end({ ok: 0, rounds });
    throw e;
  }

  const { applied, rejected } = applyTurnMutations(finalTurn, byId, {
    at,
    madeBy: opts.madeBy ?? step?.madeBy(ATTENTION_OBSERVER_PROMPT),
    policyHashFor,
    policyHashOfUpsert,
    readInRun,
  });
  if (parseFailed) {
    rejected.push({ kind: "parse", reason: "invalid_turn_json" });
  }
  return { applied, rejected, rounds };
}
