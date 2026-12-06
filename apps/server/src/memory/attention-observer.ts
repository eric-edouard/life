import { join } from "node:path";
import { z } from "zod";
import { clock, daysBefore } from "../core/clock";
import type { Engine, SourceName } from "../core/names";
import { payments } from "../payments/backend";
import { paymentLineOf } from "../payments/contract";
import {
  type AttentionMatter,
  AttentionResolve,
  type AttentionSource,
  type AttentionStep,
  AttentionUpsert,
} from "../records/attention";
import type { MadeBy } from "../records/fields";
import { readAppointments } from "./appointments";
import {
  type AttentionBatchItem,
  openIndexOf,
  sourceOfChannel,
  subjectOfMatter,
} from "./attention-filter";
import {
  type CitingWrites,
  citeUnitLines,
  type ObserverReadResult,
  ReadRequest,
  readSourceAgain,
  readUnitForObserver,
  unavailable,
  withoutLifeQuotes,
} from "./attention-reread";
import {
  applyResolve,
  applyUpsert,
  attentionMatterIdOf,
  primaryOfMatter,
  primarySourceOf,
  sourcesCheckedOf,
  upsertKeepingOf,
} from "./attention-state";
import { type FreshRead, unsupportedOf } from "./attention-support";
import { sourceRefOf } from "./deletions";
import { attentionPolicyHash, attentionRulesNow } from "./instructions";
import type { MatterView } from "./matter-read";
import { readMatterBook } from "./matters";
import { begin, readsOf } from "./run";
import { search } from "./search";
import { readProjectSituationsNow } from "./situation-parts";
import { readPeople } from "./who";
import { dayNow } from "./zones";

// Stage 2 Bounded Read-Request Matter Observer:
// TypeScript-driven JSON read-request loop over `begin`/`run.ask`/`readsOf` (zero native tools,
// hard cap 3 rounds / 12 reads per run, Nod's `readLimit`). Executes bounded read-only lookups (`unit` via
// `fetchOf`, `search`, `payments`, local `readAppointments`, `matter` over the whole attention store) and
// validates every mutation through `attention-state.ts`.

export const ATTENTION_OBSERVER_PROMPT = "memory-attention-observer.v9";
export const MAX_OBSERVER_ROUNDS = 3;
/** Reads one run may make across its rounds (Nod's `readLimit`). */
export const MAX_READS = 12;
/** Matters one `matter` read returns. */
export const MAX_LOOKED_UP_MATTERS = 8;
const WHITESPACE = /\s+/;

const ObserverTurn = z
  .object({
    need: z.array(ReadRequest).optional(),
    resolves: z.array(z.unknown()).optional(),
    upserts: z.array(z.unknown()).optional(),
  })
  .strict();

export interface ObserverReaders {
  appointments: () => Promise<ObserverReadResult>;
  /** Each matter's open steps as his card shows them (the matter book), by matter id: what an update may end. */
  openSteps: () => Promise<ReadonlyMap<string, readonly ShownStep[]>>;
  payments: (
    req: Extract<ReadRequest, { kind: "payments" }>
  ) => Promise<ObserverReadResult>;
  /** Where each of `ids` stands (its project situation as agents read it), in order: empty for one with none. */
  projectSituations: (ids: readonly string[]) => Promise<readonly string[]>;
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

/**
 * Reads again each source a write in `turn` cites that this run has not read, into `readInRun`: a write rests on the
 * record as it is now, never on its stored text or on a search's summary of it (`verifySources`).
 */
async function rereadCitedSources(
  writes: CitingWrites,
  byId: ReadonlyMap<string, AttentionMatter>,
  readInRun: Map<string, FreshRead>,
  readers: ObserverReaders
) {
  // An update keeps a source its matter already cites as stored (`sourcesCheckedOf`): read again, a new instant given
  // for it would make a second version of it. A closure reads it again and closes on the version stored (`applyResolve`).
  const citedBy = (id: string | undefined) =>
    new Set(byId.get(id ?? "")?.sources.map((s) => s.sourceRef));
  const cited = new Map(
    [
      ...writes.resolves.flatMap((r) => r.sources),
      ...writes.upserts.flatMap((u) => {
        const stored = citedBy(u.id);
        return u.sources.filter((s) => !stored.has(s.sourceRef));
      }),
    ]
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

/** An open step as his card shows it, with its words: the model ends it by its `ref`. */
export type ShownStep = AttentionStep & { text: string };

/** Each matter's open steps as the book reads them now, by matter id. */
const openStepsOf = (book: readonly MatterView[]) =>
  new Map(
    book.map((v) => [
      v.id,
      v.openSteps.map(
        (s): ShownStep => ({
          kind: s.kind as AttentionStep["kind"],
          ref: s.ref,
          text: s.text,
          ...(s.when ? { due: s.when } : {}),
        })
      ),
    ])
  );

/** The matter book now and the people it was read with; none when it can't be read. */
async function readBookNow(today: string) {
  try {
    const people = await readPeople();
    return { book: await readMatterBook(people, today), people };
  } catch {
    // unreadable: the look goes on without the book
  }
}

/** Default read-only lookups backed by Life's own deletion-aware readers (offline-safe, no network). */
export function defaultObserverReaders(now: Date = clock()): ObserverReaders {
  const today = dayNow(now);
  // The book is read once per set of readers (one look, or a whole sweep), and only when a matter is shown.
  let read: ReturnType<typeof readBookNow> | undefined;
  const bookNow = () => {
    read ??= readBookNow(today);
    return read;
  };
  return {
    appointments: () => {
      try {
        const stored = readAppointments();
        if (!stored) {
          return Promise.resolve(unavailable({ kind: "appointments" }));
        }
        const fresh: Record<string, FreshRead> = {};
        for (const a of stored.appointments) {
          fresh[a.id] = { record: "derived" };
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
    openSteps: async () => {
      const book = await bookNow();
      return book ? openStepsOf(book.book) : new Map<string, ShownStep[]>();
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
          fresh[p.id] = { record: "raw", text: paymentLineOf(p) };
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
    projectSituations: async (ids) => {
      const book = await bookNow();
      return book
        ? readProjectSituationsNow(book.people.truth, ids, book.book)
        : ids.map(() => "");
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
  numbers?: string[];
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
  const refused = unsupportedOf(upsert.sources, opts.readInRun, {
    at: opts.at,
    existing,
    upsert,
  });
  if (refused) {
    return {
      ok: false,
      rejection: { id: existing?.id ?? given.id, kind: "upsert", ...refused },
    };
  }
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

/** A turn's writes, each parsed once, and one rejection for each that does not parse. */
function parsedWritesOf(turn: z.infer<typeof ObserverTurn> | undefined) {
  const rejected: ObserveRejection[] = [];
  const parsedAs = <T>(
    raws: unknown[] | undefined,
    schema: z.ZodType<T>,
    kind: "resolve" | "upsert"
  ) =>
    (raws ?? []).flatMap((raw) => {
      const parsed = schema.safeParse(raw);
      if (!parsed.success) {
        rejected.push({ kind, reason: "invalid_schema" });
      }
      return parsed.success ? [parsed.data] : [];
    });
  const writes: CitingWrites = {
    resolves: parsedAs(turn?.resolves, AttentionResolve, "resolve"),
    upserts: parsedAs(turn?.upserts, AttentionUpsert, "upsert"),
  };
  return { rejected, writes };
}

function applyTurnMutations(
  writes: CitingWrites,
  byId: Map<string, AttentionMatter>,
  opts: MutationContext
): { applied: AttentionMatter[]; rejected: ObserveRejection[] } {
  const applied: AttentionMatter[] = [];
  const rejected: ObserveRejection[] = [];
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
  for (const upsert of writes.upserts) {
    record(applyOneUpsert(upsert, byId, opts));
  }
  for (const resolve of writes.resolves) {
    record(applyOneResolve(resolve, byId, opts));
  }
  return { applied, rejected };
}

/**
 * What the model sees of matters: each with its open steps as his card shows them (`openSteps`, read only for some),
 * else its stored ones; a held one (`ending_unconfirmed`) with every step it holds, each with its ending.
 */
const matterViewsOf = async (
  matters: readonly AttentionMatter[],
  readers: Pick<ObserverReaders, "openSteps">
) => {
  if (matters.length === 0) {
    return [];
  }
  const shown = await readers.openSteps();
  return matters.map((m) =>
    matterViewOf(
      m,
      m.state === "ending_unconfirmed"
        ? m.steps
        : (shown.get(m.id) ?? m.steps.filter((s) => s.ending === undefined))
    )
  );
};

const matterViewOf = (
  m: AttentionMatter,
  steps: readonly (AttentionStep | ShownStep)[]
) => ({
  areas: m.areas,
  benefit: m.benefit ?? null,
  closedAt: m.closedAt ?? null,
  closingRefs: m.closingRefs ?? [],
  deadline: m.deadline,
  delayCost: m.delayCost ?? null,
  delivery: m.delivery,
  endingAskedAt: m.endingAskedAt ?? null,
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
  steps,
  title: m.title,
  unknowns: m.unknowns,
  wait: m.wait ?? null,
});

/** Builds the JSON payload sent to Stage 2 Observer for one round. */
const roundPayloadOf = (
  input: { items: readonly AttentionBatchItem[] },
  matters: Awaited<ReturnType<typeof matterViewsOf>>,
  openIndex: ReturnType<typeof openIndexOf>,
  projects: readonly { id: string; situation: string }[],
  reads: readonly ObserverReadResult[],
  rules: ReturnType<typeof attentionRulesNow>,
  at: string,
  round: number
) => ({
  items: input.items,
  matters,
  now: at,
  openIndex,
  projects,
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

/** Where each project of the shown matters stands (`projectSituations`), those with a situation only. */
async function projectsShownOf(
  input: { matters: readonly AttentionMatter[] },
  readers: Pick<ObserverReaders, "projectSituations">
) {
  const ids = [...new Set(input.matters.flatMap((m) => m.projects))];
  if (ids.length === 0) {
    return [];
  }
  const situations = await readers.projectSituations(ids);
  return ids.flatMap((id, i) => {
    const situation = situations[i]?.trim() ?? "";
    return situation ? [{ id, situation }] : [];
  });
}

/**
 * A `matter` read: the store's matters (closed ones included) whose title, goal or key hold every word of `query`,
 * or whose people hold `person`. Found ones become updatable in this run (`byId`).
 */
async function lookUpMatters(
  req: Extract<ReadRequest, { kind: "matter" }>,
  lookup: readonly AttentionMatter[],
  byId: Map<string, AttentionMatter>,
  readers: Pick<ObserverReaders, "openSteps">
): Promise<ObserverReadResult> {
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
    payload: await matterViewsOf(found, readers),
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
    const matterViews = await matterViewsOf(input.matters, readers);
    const projects = await projectsShownOf(input, readers);
    for (let round = 1; round <= MAX_OBSERVER_ROUNDS; round += 1) {
      rounds = round;
      const payload = roundPayloadOf(
        input,
        matterViews,
        openIndex,
        projects,
        reads,
        rules,
        at,
        round
      );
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
            ? lookUpMatters(req, lookup, byId, readers)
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

  const parsed = parsedWritesOf(finalTurn);
  const cited = await citeUnitLines(
    parsed.writes,
    reads,
    readers.unit,
    readInRun
  );
  await rereadCitedSources(cited, byId, readInRun, readers);
  const writes = withoutLifeQuotes(cited, readInRun);
  const { applied, rejected } = applyTurnMutations(writes, byId, {
    at,
    lookup,
    madeBy: opts.madeBy ?? step?.madeBy(ATTENTION_OBSERVER_PROMPT),
    policyHashFor,
    policyHashOfUpsert,
    readInRun,
  });
  rejected.unshift(...parsed.rejected);
  if (parseFailed) {
    rejected.push({ kind: "parse", reason: "invalid_turn_json" });
  }
  return { applied, rejected, rounds };
}
