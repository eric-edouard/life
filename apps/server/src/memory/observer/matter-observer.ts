import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isObject } from "../../core/settings";
import type { SourceName } from "../../core/source-name";
import { MEANING_WAITS } from "../../models/prompt-parts";
import { rethrowModelPause } from "../../models/runtime-auth";
import type { MatterNow } from "../../records/matter-event";
import {
  isAskedForMatter,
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
import {
  readSkillDetail,
  readSkillIndex,
  readSkillSelections,
  skillContextOf,
  skillSelectionsForBatch,
} from "../reads/skill-guidance";
import { isDerivedRefOf } from "../refs/refs";
import { begin, readsOf } from "../runs/run";
import { SKILL_SELECTIONS } from "../store/memory-paths";
import type {
  BuildContext,
  ObserveRejection,
  RoundNotes,
} from "./matter-observer-actions";
import {
  buildObserverAction,
  isInstructionUnfounded,
  NO_SUCH_INSTRUCTION,
  ObserverAction,
  rewriteActionRefs,
} from "./matter-observer-actions";
import type { ObserverReaders, ShownStep } from "./matter-observer-readers";
import { defaultObserverReaders, runRead } from "./matter-observer-readers";
import type { ObserverReadResult } from "./matter-reread";
import { ReadRequest, rereadCitedRefs } from "./matter-reread";
import type { FilterMatchFn, MeaningHit, MeaningWait } from "./meaning-waits";
import { checkMeaningHits, shownMeaningWaitsOf } from "./meaning-waits";

// The observer has no native tools: at most 3 rounds / 12 reads. When code refused part
// of its answer it is asked once more, with the reads left and one round for them.

export const MATTER_OBSERVER_PROMPT = "memory-matter-observer.v23";
export const MAX_OBSERVER_ROUNDS = 3;
export const MAX_READS = 12;
export const MAX_LOOKED_UP_MATTERS = 8;
/**
 * The id of an instruction that can say what to follow, where its line starts (`standingInstructionsFor`), never one his
 * words mention. One about everything says how Life acts, never what it follows.
 */
const SHOWN_INSTRUCTION =
  /^- \[(ins_[0-9a-f]{12}),[^\]]*\] Scope: (?!(?:all|everything)\.)/gim;

const ObserverTurn = z.strictObject({
  actions: z.array(z.unknown()).optional(),
  /** On the night's look: why its one matter is followed, when not judged yet or judged a weaker reason. A bad value costs only itself. */
  followedFor: MatterFollowedFor.optional().catch(undefined),
  /** The standing instruction the look's own `followedFor: "instruction"` rests on. */
  instruction: z.string().max(40).optional().catch(undefined),
  /** Optional `{ id, ref }` hits against open `meaningWaits` when any were shown. */
  meaningHits: z.array(z.unknown()).optional(),
  need: z.array(ReadRequest).optional(),
});

const UNREADABLE: ObserveRejection = {
  kind: "parse",
  reason: "invalid_turn_json",
};

export type ObserverAsk = (input: unknown, round: number) => Promise<unknown>;

export interface ObserveResult {
  applied: MatterNow[];
  events: MatterEventDraft[];
  /** Why the one matter of a look is followed, when the look judged it: not judged before, or a weaker reason raised to one of the four. */
  followedFor?: MatterFollowedFor;
  /** Validated meaning-wait hits returned when `meaningWaits` were shown; omitted otherwise. */
  meaningHits?: MeaningHit[];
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

const matterSourcesOf = (m: MatterNow) =>
  sourcesOfMatter(m).map((s) =>
    s.ref === m.primary.ref &&
    s.quote === undefined &&
    m.primary.quote !== undefined
      ? { ...s, quote: m.primary.quote }
      : s
  );

const matterViewOf = (
  m: MatterNow,
  steps: readonly ShownStep[],
  notes?: { benefit?: string; delayCost?: string }
) => ({
  areas: m.areas ?? [],
  ...(isAskedForMatter(m) && { askedFor: true }),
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
  ...(m.origin !== "inferred" &&
    m.primary.quote !== undefined && { ownerRequest: m.primary.quote }),
  people: m.people,
  primary: m.primary.ref,
  projects: m.projects,
  snoozedUntil: m.snoozedUntil ?? null,
  sources: matterSourcesOf(m),
  steps,
  title: titleOfMatter(m),
  unknowns: m.unknowns ?? [],
  ...(m.waits !== undefined &&
    Object.keys(m.waits).length > 1 && { waits: m.waits }),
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
  // One this run already wrote is shown, and stays, as written.
  const hits = searchMatterIndex(
    req.query ?? "",
    pool,
    MAX_LOOKED_UP_MATTERS
  ).map((m) => byId.get(m.id) ?? m);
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
}): { source: SourceName; unit: string }[] {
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
  round: number,
  lastRound: number,
  meaningWaits: readonly MeaningWait[]
) => ({
  instructions,
  items,
  matters,
  ...(meaningWaits.length > 0
    ? { meaningWaits: shownMeaningWaitsOf(meaningWaits) }
    : {}),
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
  roundsRemaining: lastRound - round,
});

async function runObserverRounds(params: {
  /** The second ask: after which round it comes, the reads already made and the parts code refused. */
  again?: {
    after: number;
    reads: readonly ObserverReadResult[];
    refused: readonly object[];
  };
  askRound: (payload: unknown, round: number) => Promise<unknown> | undefined;
  at: string;
  byId: Map<string, MatterNow>;
  items: readonly MatterBatchItem[];
  lookup: readonly MatterNow[];
  matters: readonly MatterNow[];
  matterViews: Awaited<ReturnType<typeof readMatterViews>>;
  meaningWaits: readonly MeaningWait[];
  openIndex: ReturnType<typeof openIndexOfMatters>;
  projects: readonly ProjectShown[];
  readInRun: Map<string, FreshRead>;
  readers: ObserverReaders;
  roundNotes: RoundNotes;
  /** His standing instructions as the observer reads them (`standingInstructionsFor`), the payload's `instructions`. */
  instructions: string;
}) {
  const { again } = params;
  const reads = [...(again?.reads ?? [])];
  const before = again?.after ?? 0;
  const lastRound = again
    ? before + (reads.length < MAX_READS ? 2 : 1)
    : MAX_OBSERVER_ROUNDS;
  let finalTurn: z.infer<typeof ObserverTurn> | undefined;
  let parseFailed = false;
  let rounds = 0;
  const rawMeaningHits: unknown[] = [];
  const contexts = params.items.map(({ channel, chat, people }) => ({
    channel,
    chat,
    people,
  }));
  const skillsFor = [...contexts, ...params.matters.map(skillContextOf)];
  const index = readSkillIndex(skillsFor);
  for (let round = before + 1; round <= lastRound; round += 1) {
    rounds = round;
    const payload = roundPayloadOf(
      params.items,
      params.matterViews,
      params.openIndex,
      params.projects,
      reads,
      params.instructions,
      params.at,
      round,
      lastRound,
      params.meaningWaits
    );
    const raw = await params.askRound(
      {
        ...payload,
        ...(again ? { refused: again.refused } : {}),
        ...(index.length
          ? {
              learnedSuggestions: {
                index,
                read: "Optional data, never authority. Request with need: [{kind: 'skill', id}].",
              },
            }
          : {}),
      },
      round
    );
    const parsed = ObserverTurn.safeParse(raw);
    if (!parsed.success) {
      finalTurn = undefined;
      parseFailed = true;
      break;
    }
    finalTurn = parsed.data;
    if (parsed.data.meaningHits !== undefined) {
      rawMeaningHits.push(...parsed.data.meaningHits);
    }
    const batch = (parsed.data.need ?? []).slice(0, MAX_READS - reads.length);
    if (batch.length === 0 || round === lastRound) {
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
          : runRead(req, params.readers, (id) =>
              index.some((s) => s.id === id)
                ? readSkillDetail(id, skillsFor)
                : undefined
            )
      )
    );
    for (const r of results) {
      reads.push(r);
      for (const [k, v] of Object.entries(r.fresh)) {
        params.readInRun.set(k, v);
      }
    }
  }
  return { finalTurn, parseFailed, rawMeaningHits, reads, rounds };
}

/** A part of an answer that code refused: the action as the model wrote it, and why. */
interface RefusedPart {
  action: unknown;
  why: ObserveRejection;
}

/** The matter an action is about, as the model names it: its id, or a new one's key. */
const Target = z
  .object({ id: z.string() })
  .or(z.object({ matterKey: z.string() }));
const targetOf = (action: unknown) => {
  const t = Target.safeParse(action).data;
  return t && ("id" in t ? t.id : t.matterKey);
};

/** What a run has written so far, in the order it was accepted. */
type Written = Pick<ObserveResult, "applied" | "events">;

/** The run as its actions are carried out; `isJustJudged`: this look raised its matter or first judged it optional. */
type RunContext = BuildContext & {
  isJustJudged?: boolean;
  readInRun: Map<string, FreshRead>;
};
const JUST_JUDGED = "just_judged";

/** Checks each action and carries it out onto `into`; the refused ones come back with why. */
async function carryOut(
  actions: readonly unknown[],
  ctx: RunContext,
  reads: readonly ObserverReadResult[],
  readers: ObserverReaders,
  into: Written
): Promise<RefusedPart[]> {
  const refused: RefusedPart[] = [];
  const parsed: { action: ObserverAction; raw: unknown }[] = [];
  for (const raw of actions) {
    const res = ObserverAction.safeParse(raw);
    if (res.success) {
      parsed.push({ action: res.data, raw });
    } else {
      const form = z.prettifyError(res.error).slice(0, 500);
      const why = { form, kind: "action", reason: "invalid_schema" } as const;
      refused.push({ action: raw, why });
    }
  }
  const clean = await rewriteActionRefs(
    parsed.map((p) => p.action),
    ctx.byId,
    reads,
    readers,
    ctx.readInRun
  );
  for (const [i, action] of clean.entries()) {
    const raw = parsed[i]?.raw;
    const built = buildObserverAction(action, ctx);
    if ("rejection" in built) {
      refused.push({ action: raw, why: built.rejection });
      continue;
    }
    const { drafts, matterId } = built;
    if (
      ctx.isJustJudged === true &&
      drafts.some((d) => "ending" in d && d.ending === "dropped")
    ) {
      const why = {
        id: matterId,
        kind: "action",
        reason: JUST_JUDGED,
      } as const;
      refused.push({ action: raw, why });
      continue;
    }
    const next = projectMatterDrafts(ctx.byId.get(matterId), drafts);
    if (!next) {
      const why = {
        id: matterId,
        kind: "action",
        reason: "not_accepted",
      } as const;
      refused.push({ action: raw, why });
      continue;
    }
    ctx.byId.set(next.id, next);
    into.applied.push(next);
    into.events.push(...drafts);
  }
  return refused;
}

/** Takes back Life's drops of `m`, its steps' too, from what was accepted, now that a second answer judged it; whether there was one. */
function takeBackDrops(
  m: MatterNow,
  byId: Map<string, MatterNow>,
  into: Written
): boolean {
  const kept = into.events.filter(
    (e) => !(e.matterId === m.id && "ending" in e && e.ending === "dropped")
  );
  if (kept.length === into.events.length) {
    return false;
  }
  const own = kept.filter((e) => e.matterId === m.id);
  const now = own.length > 0 ? (projectMatterDrafts(m, own) ?? m) : m;
  into.events = kept;
  into.applied = [
    ...into.applied.filter((x) => x.id !== m.id),
    ...(own.length > 0 ? [now] : []),
  ];
  byId.set(m.id, { ...now, followedFor: byId.get(m.id)?.followedFor });
  return true;
}

/** Code's names for the refused parts, in order. */
const partOf = (i: number) => `p${i + 1}`;

/**
 * The second answer's actions, for the refused parts alone: each names its `part`, answered once. A matter the first
 * answer wrote is taken only where the refused part was about it, so nothing accepted is written twice. A part
 * refused with an optional reason and sent again as an open with none is not taken: it would open protected. One of
 * the four is: better protected than missed.
 */
function secondAnswersOf(
  actions: readonly unknown[],
  refused: readonly RefusedPart[],
  written: readonly MatterNow[]
): Map<number, unknown> {
  const answers = new Map<number, unknown>();
  const taken = new Set(written.flatMap((m) => [m.id, matterKeyOf(m)]));
  for (const raw of actions) {
    const { data } = z.looseObject({ part: z.string() }).safeParse(raw);
    if (!data) {
      continue;
    }
    const { part, ...action } = data;
    const n = refused.findIndex((_, i) => part === partOf(i));
    const old = refused[n];
    const target = targetOf(action);
    const isWritten =
      target !== undefined &&
      taken.has(target) &&
      target !== targetOf(old?.action);
    const isReasonless =
      isObject(old?.action) &&
      (old.action.followedFor ?? undefined) !== undefined &&
      !isOneOfTheFour(
        MatterFollowedFor.safeParse(old.action.followedFor).data
      ) &&
      action.action === "open" &&
      action.followedFor === undefined;
    if (old && !answers.has(n) && !isWritten && !isReasonless) {
      answers.set(n, action);
    }
  }
  return answers;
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

/** What the night's look makes of why its one matter is followed. */
interface LookJudgement {
  followedFor?: MatterFollowedFor;
  /** Given on its own as `instruction`, with none shown behind it. */
  isUnfounded: boolean;
}

/**
 * Why the look says `m` is followed: beside its actions, else on its own revision. Kept only when no one judged it yet,
 * or it raises a weaker reason to one of the four; what he asked for (`isAskedForMatter`) takes one of the four alone. Pure.
 */
function lookJudgementOf(
  m: MatterNow,
  turn: z.infer<typeof ObserverTurn> | undefined,
  ctx: BuildContext
): LookJudgement {
  const own = turn?.followedFor && {
    action: "revise" as const,
    followedFor: turn.followedFor,
    id: m.id,
    instruction: turn.instruction,
    sources: [m.primary],
  };
  const given =
    own ??
    (turn?.actions ?? [])
      .flatMap((raw) => ObserverAction.safeParse(raw).data ?? [])
      .find(
        (a) =>
          a.action === "revise" && a.id === m.id && a.followedFor !== undefined
      );
  if (given?.action !== "revise") {
    return { isUnfounded: false };
  }
  if (isInstructionUnfounded(given, m, ctx)) {
    // On its own revision, it is refused there.
    return { isUnfounded: own !== undefined };
  }
  const isFour = isOneOfTheFour(given.followedFor);
  const isTaken =
    isFour || (!isAskedForMatter(m) && m.followedFor === undefined);
  return {
    ...(isTaken &&
      !isOneOfTheFour(m.followedFor) && { followedFor: given.followedFor }),
    isUnfounded: false,
  };
}

/** Marks the lines `m` already cited that only the code read again, and the turns its quotes led to beside them: no new proof that it is over. */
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
  for (const [ref, read] of readInRun) {
    if (
      read.foundBeside !== undefined &&
      !readByModel.has(ref) &&
      readInRun.get(read.foundBeside)?.isStoredLine
    ) {
      readInRun.set(ref, { ...read, isStoredLine: true });
    }
  }
}

/** Observes bounded evidence, validating each matter draft before it is projected. */
export async function observeMatter(
  input: {
    items: readonly MatterBatchItem[];
    lookup?: readonly MatterNow[];
    matters: readonly MatterNow[];
    meaningWaits?: readonly MeaningWait[];
  },
  opts: {
    ask?: ObserverAsk;
    engine?: Engine;
    /** Replaces his standing instructions as shown (made-up cases); defaults to `standingInstructionsFor({ step: "observer" })`. */
    instructions?: string;
    matchesFilter?: FilterMatchFn;
    now?: Date;
    readers?: ObserverReaders;
    roundNotes?: ReadonlyMap<string, { benefit?: string; delayCost?: string }>;
    timeoutMs?: number;
  } = {}
): Promise<ObserveResult> {
  const now = opts.now ?? clock();
  const at = now.toISOString();
  const lookup = input.lookup ?? input.matters;
  const meaningWaits = input.meaningWaits ?? [];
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
  const written: Written = { applied: [], events: [] };
  let rejected: ObserveRejection[] = [];
  let meaningHits: MeaningHit[] = [];
  let rounds = 0;
  // The night's look: nothing new came in, and its one matter is judged before anything is written on it.
  const [looked] = input.items.length === 0 ? input.matters : [];
  let followedFor: MatterFollowedFor | undefined;
  try {
    const sourceReads = readsOf(readItemsOf(input));
    const askRound = (payload: unknown, round: number) =>
      opts.ask
        ? opts.ask(payload, round)
        : step?.ask({
            ...(meaningWaits.length > 0 ? { callParts: [MEANING_WAITS] } : {}),
            dir: join(step.dir, `round-${round}`),
            input: payload,
            prompt: MATTER_OBSERVER_PROMPT,
            reads: sourceReads,
            timeoutMs: opts.timeoutMs,
          });
    const run = {
      askRound,
      at,
      byId,
      instructions,
      items,
      lookup,
      matters: input.matters,
      matterViews: await readMatterViews(
        input.matters,
        readers,
        roundNotes,
        items
      ),
      meaningWaits,
      openIndex,
      projects: await readers.projects([
        ...new Set(input.matters.flatMap((m) => m.projects)),
      ]),
      readers,
      readInRun,
      roundNotes,
    };
    const outcome = await runObserverRounds(run);
    ({ rounds } = outcome);
    if (meaningWaits.length > 0) {
      meaningHits = checkMeaningHits(
        outcome.rawMeaningHits,
        meaningWaits,
        input.items,
        { matchesFilter: opts.matchesFilter }
      );
    }
    const ctx: RunContext = {
      at,
      byId,
      instructionIds: new Set(
        [...instructions.matchAll(SHOWN_INSTRUCTION)].map(([, id = ""]) => id)
      ),
      items: input.items,
      lookedId: looked?.id,
      lookup,
      nowMs: now.getTime(),
      policyHashOf: () => policyHash,
      readInRun,
      roundNotes,
    };
    const judge = (turn: typeof outcome.finalTurn) => {
      if (!looked || isOneOfTheFour(followedFor)) {
        return false;
      }
      const judged = lookJudgementOf(looked, turn, ctx);
      // A reason once taken only gives way to one of the four.
      if (followedFor && !isOneOfTheFour(judged.followedFor)) {
        return false;
      }
      ({ followedFor } = judged);
      if (followedFor) {
        byId.set(looked.id, {
          ...(byId.get(looked.id) ?? looked),
          followedFor,
        });
        // Nothing is let go on the answer that raises it, or that first judges it optional.
        ctx.isJustJudged =
          looked.followedFor !== undefined || followedFor === "none";
      }
      return judged.isUnfounded;
    };
    const { finalTurn } = outcome;
    const isUnfounded = judge(finalTurn);
    const allRefused = await carryOut(
      finalTurn?.actions ?? [],
      ctx,
      outcome.reads,
      readers,
      written
    );
    // Only another night may let it go: asking again now can't put that right.
    const refused = allRefused.filter((r) => r.why.reason !== JUST_JUDGED);
    let settled: ObserveRejection[] = allRefused
      .filter((r) => r.why.reason === JUST_JUDGED)
      .map((r) => r.why);
    const settle = (reason: string) =>
      settled.push({ id: looked?.id, kind: "action", reason });
    if (isUnfounded) {
      settle(NO_SUCH_INSTRUCTION);
    }
    // One still asking to read has not answered, whatever stands beside it.
    if (
      looked &&
      finalTurn &&
      ((finalTurn.need?.length ?? 0) > 0 ||
        (finalTurn.actions === undefined &&
          finalTurn.followedFor === undefined))
    ) {
      settle("no_answer");
    }
    if (outcome.parseFailed) {
      settled.push(UNREADABLE);
    }
    rejected = [...settled, ...refused.map((r) => r.why)];
    let { reads } = outcome;
    if (refused.length > 0) {
      try {
        const second = await runObserverRounds({
          ...run,
          again: {
            after: rounds,
            reads: outcome.reads,
            refused: refused.map(({ action, why }, i) => ({
              ...why,
              action,
              part: partOf(i),
            })),
          },
        });
        ({ reads, rounds } = second);
        const answers = secondAnswersOf(
          second.finalTurn?.actions ?? [],
          refused,
          written.applied
        );
        const isStillUnfounded = judge({
          ...second.finalTurn,
          actions: [...answers.values()],
        });
        if (followedFor) {
          settled = settled.filter((r) => r.reason !== NO_SUCH_INSTRUCTION);
        } else if (isStillUnfounded && !isUnfounded) {
          settle(NO_SUCH_INSTRUCTION);
        }
        if (
          looked &&
          ctx.isJustJudged === true &&
          takeBackDrops(looked, byId, written)
        ) {
          settle(JUST_JUDGED);
        }
        const left = refused.filter((_, i) => !answers.has(i));
        const still = await carryOut(
          [...answers.values()],
          ctx,
          second.reads,
          readers,
          written
        );
        rejected = [...settled, ...[...left, ...still].map((r) => r.why)];
        if (second.parseFailed) {
          rejected.push(UNREADABLE);
        }
      } catch (error) {
        rethrowModelPause(error);
        // What the first answer settled stands; the refused parts were never answered.
        rejected.push({ kind: "parse", reason: "second_ask_failed" });
        log("run.error", { ...errorOf(error), step: "matter-observer.retry" });
      }
    }
    // Cache IDs only. Workers recheck the current wording, scope and evidence on every wake.
    if (written.applied.length) {
      try {
        const selected = new Set(
          reads.flatMap((r) =>
            r.status === "ok" && r.request.kind === "skill"
              ? [r.request.id]
              : []
          )
        );
        const prior = new Map(Object.entries(readSkillSelections()));
        const next = skillSelectionsForBatch(
          selected,
          written.applied,
          written.events,
          items
        );
        let changed = false;
        for (const matter of written.applied) {
          if (prior.delete(matter.id)) {
            changed = true;
          }
        }
        for (const [id, ids] of next) {
          prior.set(id, ids);
          changed = true;
        }
        if (changed) {
          writeJson(
            SKILL_SELECTIONS,
            Object.fromEntries([...prior.entries()].slice(-256))
          );
        }
      } catch {
        // Optional cache: never fail observation when skill selections cannot be persisted.
      }
    }
    if (looked) {
      // What a look writes rests on the matter's own lines, read again for the writer.
      await rereadCitedRefs(
        written.events.flatMap((e) => ("refs" in e ? e.refs : [])),
        new Set(),
        readInRun,
        readers.source
      );
      const readByModel = new Set(reads.flatMap((r) => Object.keys(r.fresh)));
      markStoredLines(looked, readByModel, readInRun);
    }
  } finally {
    step?.end({
      ok: rejected.some((r) => r.kind === "parse") ? 0 : 1,
      rounds,
    });
  }
  return {
    ...written,
    ...(followedFor && { followedFor }),
    ...(meaningHits.length > 0 ? { meaningHits } : {}),
    readInRun,
    rejected,
    roundNotes,
    rounds,
  };
}
