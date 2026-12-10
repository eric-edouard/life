import { join } from "node:path";
import { z } from "zod";
import { clock } from "../../core/clock";
import type { Engine } from "../../core/engine";
import type { SourceName } from "../../core/source-name";
import type { MatterNow } from "../../records/matter-event";
import {
  matterKeyOf,
  sourcesOfMatter,
  titleOfMatter,
} from "../../records/matter-event";
import type { ProjectShown } from "../../records/project";
import { sourceRefOf } from "../corrections/deletions";
import { matterPolicyHash, matterRulesNow } from "../ledger/instructions";
import { begin, readsOf } from "../runs/run";
import type { MatterBatchItem, openIndexOfMatters } from "./matter-candidates";
import {
  candidatesForLook,
  inReachOf,
  isActiveMatter,
} from "./matter-candidates";
import { isClosingMatter } from "./matter-events";
import { matterSubjectOf, sourceOfChannel } from "./matter-filter";
import type {
  BuildContext,
  ObserveRejection,
  RoundNotes,
} from "./matter-observer-actions";
import {
  buildObserverAction,
  ObserverAction,
  rewriteActionRefs,
} from "./matter-observer-actions";
import type { ObserverReaders, ShownStep } from "./matter-observer-readers";
import { defaultObserverReaders, runRead } from "./matter-observer-readers";
import type { ObserverReadResult } from "./matter-reread";
import { ReadRequest } from "./matter-reread";
import type { FreshRead } from "./matter-support";
import type { MatterEventDraft } from "./matter-writer";
import { projectMatterDrafts } from "./matter-writer";

// Stage 2 Bounded Read-Request Matter Observer (v12):
// Zero native tools, hard cap 3 rounds / 12 reads, emits `MatterEventDraft` directly onto `MatterNow`.

export const MATTER_OBSERVER_PROMPT = "memory-matter-observer.v12";
export const MAX_OBSERVER_ROUNDS = 3;
export const MAX_READS = 12;
export const MAX_LOOKED_UP_MATTERS = 8;
const WHITESPACE = /\s+/;

const ObserverTurn = z
  .object({
    actions: z.array(z.unknown()).optional(),
    need: z.array(ReadRequest).optional(),
  })
  .strict();

export type ObserverAsk = (input: unknown, round: number) => Promise<unknown>;

export interface ObserveResult {
  applied: MatterNow[];
  events: MatterEventDraft[];
  readInRun: ReadonlyMap<string, FreshRead>;
  rejected: ObserveRejection[];
  roundNotes: ReadonlyMap<string, { benefit?: string; delayCost?: string }>;
  rounds: number;
}

function seedFreshReads(
  items: readonly MatterBatchItem[],
  readInRun: Map<string, FreshRead>
) {
  for (const item of items) {
    const entry: FreshRead = { text: item.text };
    readInRun.set(item.ref, entry);
    const canonical = sourceRefOf(item.channel, item.ref);
    if (canonical) {
      readInRun.set(canonical, entry);
    }
  }
}

const stepSummary = (m: MatterNow, onlyOpen: boolean): ShownStep[] =>
  m.steps
    .filter((s) => !(onlyOpen && s.ending))
    .map((s) => ({
      ...(s.due ? { due: s.due } : {}),
      kind: s.kind ?? "to_do",
      ref: s.refs[0]?.ref ?? s.id,
      text: s.text ?? m.goal,
    }));

const matterViewOf = (
  m: MatterNow,
  steps: readonly ShownStep[],
  notes?: { benefit?: string; delayCost?: string }
) => ({
  areas: m.areas ?? [],
  benefit: notes?.benefit ?? null,
  closed: m.closed ?? null,
  closingAskedAt: m.closingAskedAt ?? null,
  closingRefs: m.closingRefs ?? [],
  control: m.control,
  deadline: m.deadline ?? null,
  delayCost: notes?.delayCost ?? null,
  delivery: m.delivery ?? "offer",
  evidence: m.evidence ?? "strong",
  feedback: m.feedback ?? null,
  goal: m.goal,
  id: m.id,
  impact: m.impact ?? "medium",
  lifecycle: m.lifecycle,
  matterKey: matterKeyOf(m),
  nextLook: m.nextLook ?? null,
  nextStep: m.nextStep ?? null,
  people: m.people,
  primary: m.primary.ref,
  projects: m.projects,
  snoozedUntil: m.snoozedUntil ?? null,
  sources: sourcesOfMatter(m),
  steps,
  title: titleOfMatter(m),
  unknowns: m.unknowns ?? [],
  watch: m.watch ?? null,
});

async function matterViewsOf(
  matters: readonly MatterNow[],
  readers: Pick<ObserverReaders, "openSteps">,
  roundNotes?: ReadonlyMap<string, { benefit?: string; delayCost?: string }>
) {
  if (matters.length === 0) {
    return [];
  }
  const shown = await readers.openSteps();
  return matters.map((m) =>
    matterViewOf(
      m,
      isClosingMatter(m)
        ? stepSummary(m, false)
        : (shown.get(m.id) ?? stepSummary(m, true)),
      roundNotes?.get(m.id)
    )
  );
}

async function lookUpMatters(
  req: Extract<ReadRequest, { kind: "matter" }>,
  lookup: readonly MatterNow[],
  byId: Map<string, MatterNow>,
  readers: Pick<ObserverReaders, "openSteps">,
  roundNotes?: ReadonlyMap<string, { benefit?: string; delayCost?: string }>
): Promise<ObserverReadResult> {
  const words = (req.query ?? "")
    .toLowerCase()
    .split(WHITESPACE)
    .filter(Boolean);
  const hits = lookup
    .filter((m) => {
      if (req.person && !m.people.includes(req.person)) {
        return false;
      }
      const hay =
        `${titleOfMatter(m)} ${m.goal} ${matterKeyOf(m)} ${m.people.join(" ")}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .toSorted(
      (a, b) =>
        Number(isActiveMatter(b)) - Number(isActiveMatter(a)) ||
        b.lastEventAt.localeCompare(a.lastEventAt)
    )
    .slice(0, MAX_LOOKED_UP_MATTERS);
  for (const m of hits) {
    byId.set(m.id, m);
  }
  return {
    fresh: {},
    payload: await matterViewsOf(hits, readers, roundNotes),
    request: req,
    status: "ok",
  };
}

function readItemsOf(input: {
  items: readonly MatterBatchItem[];
  matters: readonly MatterNow[];
}): { source: SourceName | "memory"; unit: string }[] {
  if (input.items.length > 0) {
    return input.items.map((i) => ({
      source: sourceOfChannel(i.channel),
      unit: i.unitId ?? i.ref,
    }));
  }
  return input.matters.length > 0
    ? input.matters.map((m) => ({ source: "memory", unit: m.id }))
    : [{ source: "memory", unit: "matter-sweep" }];
}

const roundPayloadOf = (
  items: readonly MatterBatchItem[],
  matters: Awaited<ReturnType<typeof matterViewsOf>>,
  openIndex: ReturnType<typeof openIndexOfMatters>,
  projects: readonly ProjectShown[],
  reads: readonly ObserverReadResult[],
  rules: ReturnType<typeof matterRulesNow>,
  at: string,
  round: number
) => ({
  items,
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

async function runObserverRounds(params: {
  askRound: (payload: unknown, round: number) => Promise<unknown> | undefined;
  at: string;
  byId: Map<string, MatterNow>;
  items: readonly MatterBatchItem[];
  lookup: readonly MatterNow[];
  matterViews: Awaited<ReturnType<typeof matterViewsOf>>;
  openIndex: ReturnType<typeof openIndexOfMatters>;
  projects: readonly ProjectShown[];
  readInRun: Map<string, FreshRead>;
  readers: ObserverReaders;
  roundNotes: RoundNotes;
  rules: ReturnType<typeof matterRulesNow>;
}) {
  const reads: ObserverReadResult[] = [];
  let finalTurn: z.infer<typeof ObserverTurn> | undefined;
  let parseFailed = false;
  let rounds = 0;
  for (let round = 1; round <= MAX_OBSERVER_ROUNDS; round += 1) {
    rounds = round;
    const payload = roundPayloadOf(
      params.items,
      params.matterViews,
      params.openIndex,
      params.projects,
      reads,
      params.rules,
      params.at,
      round
    );
    // biome-ignore lint/performance/noAwaitInLoops: sequential read-request loop capped at 3 rounds
    const raw = await params.askRound(payload, round);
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
          ? lookUpMatters(
              req,
              params.lookup,
              params.byId,
              params.readers,
              params.roundNotes
            )
          : runRead(req, params.readers)
      )
    );
    for (const r of results) {
      reads.push(r);
      for (const [k, v] of Object.entries(r.fresh)) {
        params.readInRun.set(k, v);
      }
    }
  }
  return { finalTurn, parseFailed, reads, rounds };
}

/**
 * Runs the Stage 2 Bounded Read-Request Observer over `items` and `matters` (`MatterNow`),
 * emitting `MatterEventDraft[]` directly with full evidence, carrier, and reopen validation.
 */
export async function observeMatter(
  input: {
    items: readonly MatterBatchItem[];
    lookup?: readonly MatterNow[];
    matters: readonly MatterNow[];
  },
  opts: {
    ask?: ObserverAsk;
    engine?: Engine;
    now?: Date;
    readers?: ObserverReaders;
    roundNotes?: ReadonlyMap<string, { benefit?: string; delayCost?: string }>;
    timeoutMs?: number;
  } = {}
): Promise<ObserveResult> {
  const now = opts.now ?? clock();
  const at = now.toISOString();
  const lookup = input.lookup ?? input.matters;
  const rules = matterRulesNow(now);
  const readers = opts.readers ?? defaultObserverReaders(now);
  const readInRun = new Map<string, FreshRead>();
  seedFreshReads(input.items, readInRun);
  const roundNotes: RoundNotes = new Map(opts.roundNotes ?? []);
  const { byId, openIndex } = inReachOf(
    input.matters,
    await candidatesForLook(input.items, input.matters, lookup)
  );
  const step = opts.ask
    ? undefined
    : await begin(
        "matter-observer",
        "main",
        { items: input.items.length, matters: input.matters.length },
        opts.engine
      );
  let outcome: Awaited<ReturnType<typeof runObserverRounds>> = {
    finalTurn: undefined,
    parseFailed: false,
    reads: [],
    rounds: 0,
  };
  try {
    const sourceReads = readsOf(readItemsOf(input));
    const askRound = (payload: unknown, round: number) =>
      opts.ask
        ? opts.ask(payload, round)
        : step?.ask({
            dir: join(step.dir, `round-${round}`),
            input: payload,
            prompt: MATTER_OBSERVER_PROMPT,
            reads: sourceReads,
            timeoutMs: opts.timeoutMs,
          });
    outcome = await runObserverRounds({
      askRound,
      at,
      byId,
      items: input.items,
      lookup,
      matterViews: await matterViewsOf(input.matters, readers, roundNotes),
      openIndex,
      projects: await readers.projects([
        ...new Set(input.matters.flatMap((m) => m.projects)),
      ]),
      readers,
      readInRun,
      roundNotes,
      rules,
    });
  } finally {
    step?.end({ ok: outcome.parseFailed ? 0 : 1, rounds: outcome.rounds });
  }
  const rejected: ObserveRejection[] = [];
  const parsedActions: ObserverAction[] = [];
  for (const raw of outcome.finalTurn?.actions ?? []) {
    const res = ObserverAction.safeParse(raw);
    if (res.success) {
      parsedActions.push(res.data);
    } else {
      rejected.push({ kind: "action", reason: "invalid_schema" });
    }
  }
  const cleanActions = await rewriteActionRefs(
    parsedActions,
    byId,
    outcome.reads,
    readers,
    readInRun
  );
  const events: MatterEventDraft[] = [];
  const applied: MatterNow[] = [];
  const ctx: BuildContext = {
    at,
    byId,
    items: input.items,
    lookup,
    nowMs: now.getTime(),
    policyHashOf: (m) => matterPolicyHash(matterSubjectOf(m), rules),
    readInRun,
    roundNotes,
  };
  for (const action of cleanActions) {
    const built = buildObserverAction(action, ctx);
    if ("rejection" in built) {
      rejected.push(built.rejection);
      continue;
    }
    const next = projectMatterDrafts(byId.get(built.matterId), built.drafts);
    if (!next) {
      rejected.push({
        id: built.matterId,
        kind: "action",
        reason: "not_accepted",
      });
      continue;
    }
    byId.set(next.id, next);
    applied.push(next);
    events.push(...built.drafts);
  }
  if (outcome.parseFailed) {
    rejected.push({ kind: "parse", reason: "invalid_turn_json" });
  }
  return {
    applied,
    events,
    readInRun,
    rejected,
    roundNotes,
    rounds: outcome.rounds,
  };
}
