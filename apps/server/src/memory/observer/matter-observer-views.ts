import { z } from "zod";

import { isObject } from "../../core/json";
import type { SourceName } from "../../core/source-name";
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
import type {
  MatterBatchItem,
  openIndexOfMatters,
} from "../matters/matter-candidates";
import { searchMatterIndex, touchOf } from "../matters/matter-candidates";
import { isClosingMatter } from "../matters/matter-events";
import { sourceOfChannel } from "../matters/matter-subject";
import type { FreshRead } from "../matters/matter-support";
import type { MatterEventDraft } from "../matters/matter-writer";
import { projectMatterDrafts } from "../matters/matter-writer";
import { isDerivedRefOf } from "../refs/refs";
import type {
  BuildContext,
  ObserveRejection,
} from "./matter-observer-action-parts";
import { ObserverAction } from "./matter-observer-action-parts";
import { isInstructionUnfounded } from "./matter-observer-actions";
import type { ObserverReaders, ShownStep } from "./matter-observer-readers";
import type { ObserverReadResult } from "./matter-reread";
import { ReadRequest } from "./matter-reread";
import type { MeaningWait } from "./meaning-waits";
import { shownMeaningWaitsOf } from "./meaning-waits";

export const MAX_READS = 12;
export const MAX_LOOKED_UP_MATTERS = 8;

export const ObserverTurn = z.strictObject({
  actions: z.array(z.unknown()).optional(),
  /** On the night's look: why its one matter is followed, when not judged yet or judged a weaker reason. A bad value costs only itself. */
  followedFor: MatterFollowedFor.optional().catch(undefined),
  /** The standing instruction the look's own `followedFor: "instruction"` rests on. */
  instruction: z.string().max(40).optional().catch(undefined),
  /** Optional `{ id, ref }` hits against open `meaningWaits` when any were shown. */
  meaningHits: z.array(z.unknown()).optional(),
  need: z.array(ReadRequest).optional(),
});

export function seedFreshReads(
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
      ...(typeof s.due === "string" && s.due !== "" ? { due: s.due } : {}),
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

export async function readObserverMatterViews(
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

export async function lookUpMatters(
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
    payload: await readObserverMatterViews(hits, readers, roundNotes),
    request: req,
    status: "ok",
  };
}

export function readItemsOf(input: {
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

export const roundPayloadOf = (
  items: readonly MatterBatchItem[],
  matters: Awaited<ReturnType<typeof readObserverMatterViews>>,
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

/** A part of an answer that code refused: the action as the model wrote it, and why. */
export interface RefusedPart {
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
export interface Written {
  applied: MatterNow[];
  events: MatterEventDraft[];
}

/** Takes back Life's drops of `m`, its steps' too, from what was accepted, now that a second answer judged it; whether there was one. */
export function takeBackDrops(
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
export const refusedPartOf = (i: number) => `p${i + 1}`;

/**
 * The second answer's actions, for the refused parts alone: each names its `part`, answered once. A matter the first
 * answer wrote is taken only where the refused part was about it, so nothing accepted is written twice. A part
 * refused with an optional reason and sent again as an open with none is not taken: it would open protected. One of
 * the four is: better protected than missed.
 */
export function secondAnswersOf(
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
    const n = refused.findIndex((_, i) => part === refusedPartOf(i));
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

export const enrichChatState = (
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
export interface LookJudgement {
  followedFor?: MatterFollowedFor;
  /** Given on its own as `instruction`, with none shown behind it. */
  isUnfounded: boolean;
}

/**
 * Why the look says `m` is followed: beside its actions, else on its own revision. Kept only when no one judged it yet,
 * or it raises a weaker reason to one of the four; what he asked for (`isAskedForMatter`) takes one of the four alone. Pure.
 */
export function lookJudgementOf(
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
export function markStoredLines(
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
