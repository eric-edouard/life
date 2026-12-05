import { join } from "node:path";
import { z } from "zod";
import { clock, daysBefore } from "../core/clock";
import type { Engine, SourceName } from "../core/names";
import { payments } from "../payments/backend";
import {
  type AttentionMatter,
  AttentionResolve,
  type AttentionSource,
  AttentionUpsert,
} from "../records/attention";
import { EpisodeId, type MadeBy } from "../records/fields";
import { ObservationId } from "../records/observation";
import { readAppointments } from "./appointments";
import {
  type AttentionBatchItem,
  openIndexOf,
  sourceOfChannel,
  subjectOfMatter,
} from "./attention-filter";
import {
  applyResolve,
  applyUpsert,
  attentionMatterIdOf,
  type FreshRead,
  primaryOfMatter,
  primarySourceOf,
  sourcesCheckedOf,
  upsertKeepingOf,
} from "./attention-state";
import { isGone, sourceRefOf } from "./deletions";
import { findIndexedObservation, findMessage, findUnit } from "./find-refs";
import { attentionPolicyHash, attentionRulesNow } from "./instructions";
import { deletionsNow, readEpisodeFiles } from "./memory-files";
import { parseRef } from "./refs";
import { begin, readsOf } from "./run";
import { search } from "./search";
import { kindOf } from "./sources";
import { readPeople } from "./who";
import { fetchOf, spokenLines, unitLines } from "./words";
import { dayNow } from "./zones";

// Stage 2 Bounded Read-Request Matter Observer:
// TypeScript-driven JSON read-request loop over `begin`/`run.ask`/`readsOf` (zero native tools,
// hard cap 3 rounds / 12 reads per run, Nod's `readLimit`). Executes bounded read-only lookups (`unit` via
// `fetchOf`, `search`, `payments`, local `readAppointments`, `matter` over the whole attention store) and
// validates every mutation through `attention-state.ts`.

export const ATTENTION_OBSERVER_PROMPT = "memory-attention-observer.v6";
export const MAX_OBSERVER_ROUNDS = 3;
/** Reads one run may make across its rounds (Nod's `readLimit`). */
export const MAX_READS = 12;
/** Matters one `matter` read returns. */
export const MAX_LOOKED_UP_MATTERS = 8;
const WHITESPACE = /\s+/;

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
  z
    .object({
      kind: z.literal("matter"),
      person: z.string().trim().min(1).max(200).optional(),
      query: z.string().trim().min(1).max(200).optional(),
    })
    .strict()
    .refine((r) => r.query !== undefined || r.person !== undefined),
]);
export type ReadRequest = z.infer<typeof ReadRequest>;

const ObserverTurn = z
  .object({
    need: z.array(ReadRequest).optional(),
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
  /** One record a model cites, read again now (a message, a voice turn, an observation's or an episode), before a write may rest on it. */
  source: (
    cited: Pick<AttentionSource, "at" | "sourceRef">
  ) => Promise<FreshRead | undefined>;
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

/** A card's link prefix, which a model may keep on a ref it read in a summary. */
const LIFE_LINK = /^life:/;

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
      // A recording's turns as extraction reads them (`spokenLines`), a chat's or mail's messages by their refs.
      const { unit } = found;
      const people = await readPeople();
      const lines =
        kindOf(unit.source) === "voice"
          ? ((await spokenLines([unit], people.resolve, people.truth)).get(
              unit.id
            ) ?? [])
          : (unitLines(unit, people)?.built.messages ?? []).map((m) => ({
              ref: sourceRefOf(unit.source, m.id),
              text: m.text,
            }));
      for (const l of lines) {
        if (l.ref.length > 0) {
          fresh[l.ref] = { text: l.text };
          sourceRefs.push(l.ref);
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

/**
 * The record a cited source names, read again now; none when it is gone or unreadable. A message or voice turn from its
 * source; an observation through the unit it was read from (a quote may run across its lines); an episode (`life:`
 * or bare) on its day as an ID-verified record. Case observer-cites-what-it-searched.
 */
async function readSourceAgain({
  at,
  sourceRef,
}: Pick<AttentionSource, "at" | "sourceRef">): Promise<FreshRead | undefined> {
  const id = sourceRef.replace(LIFE_LINK, "");
  if (ObservationId.safeParse(id).success) {
    const unitId = findIndexedObservation(id)?.unit;
    const lines = unitId
      ? Object.values(
          (await readUnitForObserver({ kind: "unit", unitId })).fresh
        ).flatMap((f) => f.text ?? [])
      : [];
    return lines.length > 0
      ? { text: lines.join("\n"), verifiedRecord: true }
      : undefined;
  }
  if (EpisodeId.safeParse(id).success) {
    const day = at.slice(0, 10);
    const ep = (
      await readEpisodeFiles([daysBefore(day, 1), day, daysBefore(day, -1)])
    ).find((e) => e.line.id === id)?.line;
    return ep && !isGone(id, deletionsNow())
      ? { text: `${ep.title}. ${ep.what}`, verifiedRecord: true }
      : undefined;
  }
  if (isTurnRef(sourceRef)) {
    const read = await readUnitForObserver({ kind: "unit", unitId: sourceRef });
    const text = read.fresh[sourceRef]?.text;
    return text === undefined ? undefined : { text, verifiedRecord: true };
  }
  const ref = parseRef(sourceRef);
  if ("error" in ref || ref.kind !== "message") {
    return;
  }
  const found = findMessage(ref);
  return found.found && found.kind === "message"
    ? { text: found.event.text, verifiedRecord: true }
    : undefined;
}

/**
 * Reads again each source a write in `turn` cites that this run has not read, into `readInRun`: a write rests on the
 * record as it is now, never on its stored text or on a search's summary of it (`verifySources`).
 */
async function rereadCitedSources(
  turn: z.infer<typeof ObserverTurn> | undefined,
  readInRun: Map<string, FreshRead>,
  readers: ObserverReaders
) {
  const cited = new Map(
    [
      ...(turn?.resolves ?? []).map((r) => AttentionResolve.safeParse(r).data),
      ...(turn?.upserts ?? []).map((u) => AttentionUpsert.safeParse(u).data),
    ]
      .flatMap((w) => w?.sources ?? [])
      .filter((s) => !readInRun.has(s.sourceRef))
      .map((s) => [s.sourceRef, s] as const)
  );
  const reads = await Promise.all(
    [...cited.values()].map(
      async (s) => [s.sourceRef, await readers.source(s)] as const
    )
  );
  for (const [ref, fresh] of reads) {
    if (fresh) {
      readInRun.set(ref, fresh);
    }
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
    source: readSourceAgain,
    unit: readUnitForObserver,
  };
}

async function runRead(
  req: Exclude<ReadRequest, { kind: "matter" }>,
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
  /** Every live matter in the store, closed ones included: where an upsert without an id finds its matter. */
  lookup: readonly AttentionMatter[];
  madeBy?: MadeBy;
  policyHashFor: (m: AttentionMatter) => string;
  policyHashOfUpsert: (u: AttentionUpsert, resolvedId: string) => string;
  readInRun: ReadonlyMap<string, FreshRead>;
}

const keyOf = (key: string) => key.trim().toLowerCase();

/**
 * The matter an upsert without an id is about: same `matterKey` and same primary source (Nod's identity,
 * `primaryOfMatter`); an open one before a closed one, then the newest. Searching closed ones too keeps the
 * reopen guard in front of every key, whatever matters the call was shown.
 */
function sameMatterOf(
  upsert: AttentionUpsert,
  matters: Iterable<AttentionMatter>
): AttentionMatter | undefined {
  const key = keyOf(upsert.matterKey);
  const primary = primarySourceOf(upsert);
  const isOpen = (m: AttentionMatter) =>
    m.state === "open" || m.state === "offered";
  return [...matters]
    .filter((m) => keyOf(m.matterKey) === key && primaryOfMatter(m) === primary)
    .toSorted(
      (a, b) =>
        Number(isOpen(b)) - Number(isOpen(a)) || b.at.localeCompare(a.at)
    )[0];
}

function applyOneUpsert(
  given: AttentionUpsert,
  byId: Map<string, AttentionMatter>,
  opts: MutationContext
):
  | { matter: AttentionMatter; ok: true }
  | { ok: false; rejection: ObserveRejection } {
  if (given.id && !byId.has(given.id)) {
    return {
      ok: false,
      rejection: { id: given.id, kind: "upsert", reason: "unknown_id" },
    };
  }
  const existing = given.id
    ? byId.get(given.id)
    : (sameMatterOf(given, byId.values()) ?? sameMatterOf(given, opts.lookup));
  const checked = sourcesCheckedOf(existing, given.sources, opts.readInRun);
  if (checked.unread.length > 0) {
    return {
      ok: false,
      rejection: {
        id: existing?.id ?? given.id,
        kind: "upsert",
        missing: checked.unread,
        reason: "unverified_sources",
      },
    };
  }
  const upsert = upsertKeepingOf(existing, {
    ...given,
    sources: checked.sources,
  });
  const resolvedId =
    existing?.id ??
    upsert.id ??
    attentionMatterIdOf(upsert.matterKey, primarySourceOf(upsert));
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

/** What the model sees of one matter. */
const matterViewOf = (m: AttentionMatter) => ({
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
  primarySource: primaryOfMatter(m) ?? null,
  projects: m.projects,
  snoozedUntil: m.snoozedUntil,
  sources: m.sources,
  state: m.state,
  steps: m.steps,
  title: m.title,
  unknowns: m.unknowns,
  wait: m.wait ?? null,
});

/** Builds the JSON payload sent to Stage 2 Observer for one round. */
const roundPayloadOf = (
  input: {
    items: readonly AttentionBatchItem[];
    matters: readonly AttentionMatter[];
  },
  openIndex: ReturnType<typeof openIndexOf>,
  reads: readonly ObserverReadResult[],
  rules: ReturnType<typeof attentionRulesNow>,
  at: string,
  round: number
) => ({
  items: input.items,
  matters: input.matters.map(matterViewOf),
  now: at,
  openIndex,
  reads: reads.map((r) => ({
    payload: r.payload ?? null,
    request: r.request,
    status: r.status,
  })),
  readsRemaining: MAX_READS - reads.length,
  round,
  roundsRemaining: MAX_OBSERVER_ROUNDS - round,
  rules: rules.map((r) => ({
    effect: r.effect,
    scope: r.scope,
    text: r.text,
  })),
});

/**
 * A `matter` read: the store's matters (closed ones included) whose title, goal or key hold every word of `query`,
 * or whose people hold `person`. Found ones become updatable in this run (`byId`).
 */
function lookUpMatters(
  req: Extract<ReadRequest, { kind: "matter" }>,
  lookup: readonly AttentionMatter[],
  byId: Map<string, AttentionMatter>
): ObserverReadResult {
  const words = (req.query ?? "")
    .toLowerCase()
    .split(WHITESPACE)
    .filter((w) => w.length > 0);
  const found = lookup
    .filter((m) => {
      const text = `${m.title} ${m.goal} ${m.matterKey}`.toLowerCase();
      return (
        words.every((w) => text.includes(w)) &&
        (req.person === undefined || m.people.includes(req.person))
      );
    })
    .toSorted((a, b) => b.at.localeCompare(a.at))
    .slice(0, MAX_LOOKED_UP_MATTERS);
  for (const m of found) {
    if (!byId.has(m.id)) {
      byId.set(m.id, m);
    }
  }
  return {
    fresh: {},
    payload: found.map(matterViewOf),
    request: req,
    status: "ok",
  };
}

/**
 * What one run may act on by id: the matters shown in full, then every other open matter, listed in `openIndex`
 * (the shown ones lead, never listed twice).
 */
function inReachOf(
  matters: readonly AttentionMatter[],
  lookup: readonly AttentionMatter[]
) {
  const byId = new Map(matters.map((m) => [m.id, m]));
  const openIndex = openIndexOf(lookup).filter((x) => !byId.has(x.id));
  const indexed = new Set(openIndex.map((x) => x.id));
  for (const m of lookup.filter((x) => indexed.has(x.id))) {
    byId.set(m.id, m);
  }
  return { byId, openIndex };
}

/** The sources a run reads, for its ledger line: the items', else the swept matters', else the sweep itself. */
function readItemsOf(input: {
  items: readonly AttentionBatchItem[];
  matters: readonly AttentionMatter[];
}): { source: SourceName | "memory"; unit: string }[] {
  if (input.items.length > 0) {
    return input.items.map((i) => ({
      source: sourceOfChannel(i.channel),
      unit: i.unitId ?? i.sourceRef,
    }));
  }
  if (input.matters.length > 0) {
    return input.matters.map((m) => ({ source: "memory", unit: m.id }));
  }
  return [{ source: "memory", unit: "attention-sweep" }];
}

/**
 * Runs the Stage 2 Bounded Read-Request Observer over `items` and `matters`:
 * at most `MAX_OBSERVER_ROUNDS` (3) calls and `MAX_READS` (12) reads, zero native tools, and server-enforced
 * validation via `attention-state.ts`. `lookup` is the whole store (default `matters`): what a `matter` read
 * searches and where an upsert without an id finds its matter.
 */
export async function observeAttention(
  input: {
    items: readonly AttentionBatchItem[];
    lookup?: readonly AttentionMatter[];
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
  const lookup = input.lookup ?? input.matters;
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

  const { byId, openIndex } = inReachOf(input.matters, lookup);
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
  // Its end line is written however the run stops; only a killed process leaves none (run-log reads it "unfinished").
  let ok = 0;
  try {
    const sourceReads = readsOf(readItemsOf(input));
    const askOnceRound = (payload: unknown, round: number) =>
      opts.ask
        ? opts.ask(payload, round)
        : step?.ask({
            dir: join(step.dir, `round-${round}`),
            input: payload,
            prompt: ATTENTION_OBSERVER_PROMPT,
            reads: sourceReads,
          });
    for (let round = 1; round <= MAX_OBSERVER_ROUNDS; round += 1) {
      rounds = round;
      const payload = roundPayloadOf(input, openIndex, reads, rules, at, round);
      // biome-ignore lint/performance/noAwaitInLoops: sequential read-request loop capped at 3 rounds
      const raw = await askOnceRound(payload, round);
      const parsed = ObserverTurn.safeParse(raw);
      if (!parsed.success) {
        finalTurn = undefined;
        parseFailed = true;
        break;
      }
      finalTurn = parsed.data;
      const batch = (parsed.data.need ?? []).slice(0, MAX_READS - reads.length);
      if (batch.length === 0 || round === MAX_OBSERVER_ROUNDS) {
        break;
      }
      const results = await Promise.all(
        batch.map((req) =>
          req.kind === "matter"
            ? lookUpMatters(req, lookup, byId)
            : runRead(req, readers)
        )
      );
      for (const r of results) {
        reads.push(r);
        for (const [k, v] of Object.entries(r.fresh)) {
          readInRun.set(k, v);
        }
      }
    }
    ok = parseFailed ? 0 : 1;
  } finally {
    step?.end({ ok, rounds });
  }

  await rereadCitedSources(finalTurn, readInRun, readers);
  const { applied, rejected } = applyTurnMutations(finalTurn, byId, {
    at,
    lookup,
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
