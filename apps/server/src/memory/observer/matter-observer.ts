import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import type { Engine } from "../../core/engine";
import type { SourceName } from "../../core/source-name";
import type { MatterNow } from "../../records/matter-event";
import {
  isOneOfTheFour,
  MatterFollowedFor,
  matterKeyOf,
  sourcesOfMatter,
  titleOfMatter,
} from "../../records/matter-event";
import type { ProjectShown } from "../../records/project";
import { sourceRefOf } from "../corrections/deletions";
import { policyHashOf, standingInstructionsFor } from "../matters/instructions";
import type {
  MatterBatchItem,
  openIndexOfMatters,
} from "../matters/matter-candidates";
import {
  candidatesForLook,
  inReachOf,
  searchMatterIndex,
  touchOf,
  unitsOf,
} from "../matters/matter-candidates";
import { isClosingMatter } from "../matters/matter-events";
import { sourceOfChannel } from "../matters/matter-subject";
import type { FreshRead } from "../matters/matter-support";
import type { MatterEventDraft } from "../matters/matter-writer";
import { projectMatterDrafts } from "../matters/matter-writer";
import { isDerivedRefOf } from "../refs/refs";
import { begin, readsOf } from "../runs/run";
import type {
  BuildContext,
  ObserveRejection,
  RoundNotes,
} from "./matter-observer-actions";
import {
  buildObserverAction,
  judgedReasonOf,
  ObserverAction,
  rewriteActionRefs,
} from "./matter-observer-actions";
import type { ObserverReaders, ShownStep } from "./matter-observer-readers";
import { defaultObserverReaders, runRead } from "./matter-observer-readers";
import type { ObserverReadResult } from "./matter-reread";
import { ReadRequest, rereadCitedRefs } from "./matter-reread";

// The v12 observer has no native tools: at most 3 rounds / 12 reads, writing MatterNow events.

export const MATTER_OBSERVER_PROMPT = "memory-matter-observer.v20";
export const MAX_OBSERVER_ROUNDS = 3;
export const MAX_READS = 12;
export const MAX_LOOKED_UP_MATTERS = 8;

const ObserverTurn = z.strictObject({
  actions: z.array(z.unknown()).optional(),
  /** On the night's look: why its one matter is followed, when not judged yet or wrongly judged `none`. A bad value costs only itself. */
  followedFor: MatterFollowedFor.optional().catch(undefined),
  need: z.array(ReadRequest).optional(),
});

export type ObserverAsk = (input: unknown, round: number) => Promise<unknown>;

export interface ObserveResult {
  applied: MatterNow[];
  events: MatterEventDraft[];
  /** Why the one matter of a look is followed, when the look judged it: not judged before, or `none` raised to one of the four. */
  followedFor?: MatterFollowedFor;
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
    // Life's own write-up points to the words; it never proves a write.
    const entry: FreshRead = isDerivedRefOf(item.ref)
      ? { record: "derived", summary: item.text }
      : { text: item.text };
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
  followedFor: m.followedFor ?? null,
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

// Keep identity and current evidence in view. A matter read by id restores the whole trail.
function arrivalViewOf(view: ReturnType<typeof matterViewOf>, since: number) {
  const newest = Math.max(...view.sources.map((s) => Date.parse(s.at)));
  const olderSourceRefs: string[] = [];
  const sources = view.sources.filter((s) => {
    if (s.ref !== view.primary && Date.parse(s.at) < Math.min(since, newest)) {
      olderSourceRefs.push(s.ref);
      return false;
    }
    return true;
  });
  return {
    ...Object.fromEntries(
      Object.entries(view).filter(
        ([, value]) =>
          value !== null && !(Array.isArray(value) && value.length === 0)
      )
    ),
    ...(olderSourceRefs.length ? { olderSourceRefs } : {}),
    sources,
  };
}

async function readMatterViews(
  matters: readonly MatterNow[],
  readers: Pick<ObserverReaders, "openSteps" | "todoNotes">,
  roundNotes?: ReadonlyMap<string, { benefit?: string; delayCost?: string }>,
  items: readonly MatterBatchItem[] = []
) {
  if (matters.length === 0) {
    return [];
  }
  const shown = await readers.openSteps();
  const notes = await readers.todoNotes?.();
  const withNote = (s: ShownStep): ShownStep => {
    const note = notes?.get(s.ref);
    return note === undefined ? s : { ...s, note };
  };
  const touches = touchOf(items);
  const since = Math.min(...items.map((item) => Date.parse(item.at)));
  return matters.map((m) => {
    const view = matterViewOf(
      m,
      (isClosingMatter(m)
        ? stepSummary(m, false)
        : (shown.get(m.id) ?? stepSummary(m, true))
      ).map(withNote),
      roundNotes?.get(m.id)
    );
    return items.length &&
      touches(m) !== "ref" &&
      !isClosingMatter(m) &&
      !m.feedback
      ? arrivalViewOf(view, since)
      : view;
  });
}

async function lookUpMatters(
  req: Extract<ReadRequest, { kind: "matter" }>,
  lookup: readonly MatterNow[],
  byId: Map<string, MatterNow>,
  readers: Pick<ObserverReaders, "openSteps" | "todoNotes">,
  roundNotes?: ReadonlyMap<string, { benefit?: string; delayCost?: string }>
): Promise<ObserverReadResult> {
  const { person } = req;
  const pool =
    person === undefined
      ? lookup
      : lookup.filter((m) => m.people.includes(person));
  const hits = searchMatterIndex(req.query ?? "", pool, MAX_LOOKED_UP_MATTERS);
  for (const m of hits) {
    byId.set(m.id, m);
  }
  return {
    fresh: {},
    payload: await readMatterViews(hits, readers, roundNotes),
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
  matters: Awaited<ReturnType<typeof readMatterViews>>,
  openIndex: ReturnType<typeof openIndexOfMatters>,
  projects: readonly ProjectShown[],
  reads: readonly ObserverReadResult[],
  instructions: string,
  at: string,
  round: number
) => ({
  instructions,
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
});

async function runObserverRounds(params: {
  askRound: (payload: unknown, round: number) => Promise<unknown> | undefined;
  at: string;
  byId: Map<string, MatterNow>;
  items: readonly MatterBatchItem[];
  lookup: readonly MatterNow[];
  matterViews: Awaited<ReturnType<typeof readMatterViews>>;
  openIndex: ReturnType<typeof openIndexOfMatters>;
  projects: readonly ProjectShown[];
  readInRun: Map<string, FreshRead>;
  readers: ObserverReaders;
  roundNotes: RoundNotes;
  /** His standing instructions as the observer reads them (`standingInstructionsFor`), the payload's `instructions`. */
  instructions: string;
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
      params.instructions,
      params.at,
      round
    );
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

const enrichChatState = (
  items: readonly MatterBatchItem[],
  chatStateOf: ObserverReaders["chatState"]
): readonly MatterBatchItem[] =>
  chatStateOf
    ? items.map((item) => {
        if (item.chatState !== undefined) {
          return item;
        }
        const chatState = chatStateOf(item);
        return chatState ? { ...item, chatState } : item;
      })
    : items;

/** Why the night's look says `m` is followed: beside its actions, else on its revision. Pure. */
const lookReasonOf = (
  m: MatterNow,
  turn: z.infer<typeof ObserverTurn> | undefined,
  actions: readonly ObserverAction[]
) =>
  judgedReasonOf(
    m,
    turn?.followedFor ??
      actions.flatMap((a) =>
        a.action === "revise" && a.id === m.id ? (a.followedFor ?? []) : []
      )[0]
  );

/** Marks the lines `m` already cited that only the code read again: no new proof that it is over. */
function markStoredLines(
  m: MatterNow,
  readByModel: ReadonlySet<string>,
  readInRun: Map<string, FreshRead>
) {
  const stored = [
    ...sourcesOfMatter(m),
    ...m.steps.flatMap((s) => s.refs),
    ...(m.closingRefs ?? []),
  ];
  for (const s of stored) {
    const refs = [s.ref, sourceRefOf(s.channel, s.ref)];
    if (refs.some((ref) => readByModel.has(ref))) {
      continue;
    }
    for (const ref of refs) {
      const read = readInRun.get(ref);
      if (read) {
        readInRun.set(ref, { ...read, isStoredLine: true });
      }
    }
  }
}

/** Observes bounded evidence, validating each matter draft before it is projected. */
export async function observeMatter(
  input: {
    items: readonly MatterBatchItem[];
    lookup?: readonly MatterNow[];
    matters: readonly MatterNow[];
  },
  opts: {
    ask?: ObserverAsk;
    engine?: Engine;
    /** Replaces his standing instructions as shown (made-up cases); defaults to `standingInstructionsFor({ step: "observer" })`. */
    instructions?: string;
    now?: Date;
    readers?: ObserverReaders;
    roundNotes?: ReadonlyMap<string, { benefit?: string; delayCost?: string }>;
    timeoutMs?: number;
  } = {}
): Promise<ObserveResult> {
  const now = opts.now ?? clock();
  const at = now.toISOString();
  const lookup = input.lookup ?? input.matters;
  const standing = standingInstructionsFor({ step: "observer" }, now);
  const policyHash = policyHashOf(standing.lines);
  const instructions = opts.instructions ?? standing.block;
  const readers = opts.readers ?? defaultObserverReaders(now);
  const items = enrichChatState(input.items, readers.chatState);
  const readInRun = new Map<string, FreshRead>();
  seedFreshReads(items, readInRun);
  const roundNotes: RoundNotes = new Map(opts.roundNotes);
  const { byId, openIndex } = inReachOf(
    input.matters,
    await candidatesForLook(items, input.matters, lookup)
  );
  const step = opts.ask
    ? undefined
    : await begin(
        "matter-observer",
        "main",
        {
          items: input.items.length,
          matters: input.matters.length,
          units: unitsOf(input.items),
        },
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
      instructions,
      items,
      lookup,
      matterViews: await readMatterViews(
        input.matters,
        readers,
        roundNotes,
        items
      ),
      openIndex,
      projects: await readers.projects([
        ...new Set(input.matters.flatMap((m) => m.projects)),
      ]),
      readers,
      readInRun,
      roundNotes,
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
  // What the model read itself, before the code reads what it cites.
  const readByModel = new Set(readInRun.keys());
  const cleanActions = await rewriteActionRefs(
    parsedActions,
    byId,
    outcome.reads,
    readers,
    readInRun
  );
  // The night's look judges its one matter first, so its actions (an ask) go by that reason.
  const [looked] = input.items.length === 0 ? input.matters : [];
  const reason = looked && lookReasonOf(looked, outcome.finalTurn, cleanActions);
  // Judged optional before, and wrongly.
  const isRaised = looked?.followedFor === "none" && isOneOfTheFour(reason);
  const followedFor =
    looked?.followedFor === undefined || isRaised ? reason : undefined;
  // One still asking to read has not answered, whatever stands beside it.
  const { finalTurn } = outcome;
  if (
    looked &&
    finalTurn &&
    ((finalTurn.need?.length ?? 0) > 0 ||
      (finalTurn.actions === undefined && finalTurn.followedFor === undefined))
  ) {
    rejected.push({ id: looked.id, kind: "action", reason: "no_answer" });
  }
  if (looked && followedFor) {
    byId.set(looked.id, { ...looked, followedFor });
  }
  const events: MatterEventDraft[] = [];
  const applied: MatterNow[] = [];
  const ctx: BuildContext = {
    at,
    byId,
    items: input.items,
    lookup,
    nowMs: now.getTime(),
    policyHashOf: () => policyHash,
    readInRun,
    roundNotes,
  };
  for (const action of cleanActions) {
    const built = buildObserverAction(action, ctx);
    if ("rejection" in built) {
      rejected.push(built.rejection);
      continue;
    }
    // Nothing is let go on the answer that raises it, or that first judges it optional.
    if (
      (isRaised || followedFor === "none") &&
      built.drafts.some((d) => "ending" in d && d.ending === "dropped")
    ) {
      rejected.push({
        id: built.matterId,
        kind: "action",
        reason: "just_judged",
      });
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
  if (looked) {
    // Nothing new came in: what a look writes rests on the matter's own lines, read again for the writer.
    await rereadCitedRefs(
      events.flatMap((e) => ("refs" in e ? e.refs : [])),
      new Set(),
      readInRun,
      readers.source
    );
    markStoredLines(looked, readByModel, readInRun);
  }
  if (outcome.parseFailed) {
    rejected.push({ kind: "parse", reason: "invalid_turn_json" });
  }
  return {
    applied,
    events,
    ...(followedFor && { followedFor }),
    readInRun,
    rejected,
    roundNotes,
    rounds: outcome.rounds,
  };
}
