import { z } from "zod";

import { daysBefore, iso, SECOND } from "../../core/clock";
import { isoDate, isoDateTime } from "../../records/fields";
import type { MatterNow } from "../../records/matter-event";
import {
  MatterDelivery,
  OWNER_STEP_KEY,
  RawRef,
  sourcesOfMatter,
  titleOfMatter,
} from "../../records/matter-event";
import { hasDeletedSince } from "../corrections/corrections";
import { refKeyOf } from "../corrections/deletions";
import { readUnmergedMatters } from "../matters/matter-index-reads";
import type { MatterReading } from "../matters/matter-steps";
import type { FreshRead } from "../matters/matter-support";
import { hasRawSupportOf, isQuoteIn } from "../matters/matter-support";
import {
  appendMatterEvents,
  projectMatterDrafts,
} from "../matters/matter-writer";
import { oneCallOf } from "../matters/rule-matches";
import { dayStart, localDate } from "../time/zone-store";
import { MAX_OBSERVER_ROUNDS } from "./matter-observer";
import { ObserverAction } from "./matter-observer-action-parts";
import { buildObserverAction } from "./matter-observer-actions";
import type { ObserverReaders } from "./matter-observer-readers";
import { runRead } from "./matter-observer-readers";
import { MAX_READS } from "./matter-observer-views";
import type { ObserverReadResult } from "./matter-reread";
import { citeUnitRefs, ReadRequest, rereadCitedRefs } from "./matter-reread";

/** `digest` is absent after an answer that could not be used: due again, after the steps not tried since. */
export type Seen = Record<
  string,
  { at: string; coveredBy?: string; digest?: string }
>;

export const ownerStepSaid = {
  because: z.string().optional(),
  steps: z.array(z.string()),
};
export const Verdict = z.discriminatedUnion("verdict", [
  z.object({ ...ownerStepSaid, verdict: z.literal("noticed") }),
  z.object({
    ...ownerStepSaid,
    matter: z.string(),
    verdict: z.literal("covered"),
  }),
  z.object({
    ...ownerStepSaid,
    proof: RawRef.pick({ at: true, quote: true, ref: true }),
    verdict: z.literal("done"),
  }),
  z.object({
    ...ownerStepSaid,
    deadline: z.unknown().optional(),
    delivery: z.unknown().optional(),
    goal: z.unknown(),
    impact: z.unknown(),
    nextStep: z.unknown().optional(),
    title: z.unknown(),
    verdict: z.literal("follow"),
    // Only a step that waits on someone has one.
    watch: z.unknown().optional(),
    why: z.enum(["asked", "money", "legal", "health", "promise"]),
  }),
]);
export type Verdict = z.infer<typeof Verdict>;
export type Follow = Extract<Verdict, { verdict: "follow" }>;
export const Turn = z.object({
  need: z.array(z.unknown()).optional(),
  verdicts: z.array(z.unknown()).optional(),
});

export type OwnerStepAsk = (input: unknown, round: number) => Promise<unknown>;

export interface OwnerShownStep {
  digest: string;
  /** Its line opens no more: it stands on the quote kept when it was read. */
  isKept?: boolean;
  /** The to-do items linked to it: his own records, so what they say is evidence too. */
  items: RawRef[];
  /** The raw line it rests on: a to-do item he typed is its own. */
  line: RawRef;
  /** Its own record, which the matter holds. */
  own: RawRef;
  shown: Record<string, unknown>;
  step: MatterReading;
}

/** One verdict as a run prints it: words, for the terminal alone, never a log line. */
export interface OwnerStepVerdict {
  because?: string;
  matter?: string;
  steps: { ref: string; words: string }[];
  verdict: Verdict["verdict"];
  why?: Follow["why"];
}

/** Why a step got no usable answer, in code's words, and the numbers no source holds. */
export interface Refusal {
  numbers?: string[];
  reason: string;
}

export interface OwnerStepLook {
  calls: number;
  failed: number;
  /** Steps judged on the quote kept when they were read, their line opening no more. */
  keptQuotes: number;
  /** Due and not reached: the reserve, `limit` or a failed call stopped the run. */
  left: number;
  tokens: { cached: number; input: number; output: number };
  /** Each step looked at that got no usable answer, its retry included, or whose words he deleted meanwhile: due again. */
  unresolved: (Refusal & { ref: string; words: string })[];
  verdicts: OwnerStepVerdict[];
}

export interface Look {
  ask: OwnerStepAsk;
  dry: boolean;
  /** What a dry run would have opened: the next calls see it, as they would once written. */
  drafted: MatterNow[];
  matterChars: number;
  now: Date;
  readers: ObserverReaders;
  /** When its lines began to be read: a deletion since may be of words the model was shown. */
  since: Date;
}

/** The steps of one call by the short id a call names them by. */
export type ShownSteps = ReadonlyMap<string, OwnerShownStep>;

/** What a call's verdicts came to: its marks, its verdicts as printed, and each step still without a usable one. */
export interface Judged {
  printed: OwnerStepVerdict[];
  /** By the step's short id. */
  refused: Map<string, Refusal>;
  seen: Seen;
}

const isWait = ({ step }: OwnerShownStep) =>
  step.openSteps.some((s) => s.kind === "waiting_on_someone");

/** One key per step, its id's digits as letters: the writer refuses a long number no source holds, keys included. */
const keyOfStep = (id: string) =>
  `${OWNER_STEP_KEY}${id.replaceAll(/\d/g, (d) => "ghijklmnop"[Number(d)] ?? d)}`;

/** A future deadline as a matter keeps one: a day alone is its last second where he is. None when it is no date or past. */
function deadlineOf(given: unknown, now: Date) {
  const day = isoDate.safeParse(given).data;
  const { data: at } = isoDateTime.safeParse(
    day === undefined
      ? given
      : iso(dayStart(daysBefore(day, -1)).getTime() - SECOND)
  );
  return at !== undefined && Date.parse(at) > now.getTime() ? at : undefined;
}

/** The `open` a follow verdict makes, cited by code: his steps' own records, so the matter holds them. */
function openActionOf(v: Follow, steps: readonly OwnerShownStep[], now: Date) {
  const people = steps.flatMap(({ step }) => [
    ...step.owedTo,
    ...step.waitingOn,
    ...step.with,
  ]);
  const open = {
    action: "open",
    areas: [...new Set(steps.flatMap((s) => s.step.areas))].slice(0, 8),
    deadline: deadlineOf(v.deadline, now),
    delivery: MatterDelivery.catch("private").parse(v.delivery),
    evidence: "strong",
    // What he asked for stores none: its key keeps it (`isAskedForMatter`).
    followedFor: v.why === "asked" ? undefined : v.why,
    goal: v.goal,
    impact: v.impact,
    matterKey: keyOfStep(steps[0]?.step.id ?? ""),
    people: [...new Set(people)].filter((p) => p.startsWith("person:")),
    primary: steps[0]?.line.ref,
    projects: [...new Set(steps.flatMap((s) => s.step.projects))].slice(0, 8),
    // Raw lines first: every event cites the first six.
    sources: [
      ...new Map(
        [
          ...steps.map((s) => s.line),
          ...steps.flatMap((s) => s.items),
          ...steps.map((s) => s.own),
        ].map((r) => [r.ref, r] as const)
      ).values(),
    ].slice(0, 6),
    steps: steps.map(({ step }) => {
      const own = step.steps.find((s) => s.ref === step.id);
      return { due: own?.when, kind: own?.kind, ref: step.id };
    }),
    title: v.title,
    // Only a wait has one: a step he owes carries its matter itself.
    watch: steps.some(isWait) ? (v.watch ?? undefined) : undefined,
  };
  // A next step in the wrong form goes, never the matter with it.
  const whole = ObserverAction.safeParse({
    ...open,
    nextStep: v.nextStep ?? undefined,
  });
  return whole.error?.issues.some(({ path }) => path[0] === "nextStep") === true
    ? ObserverAction.safeParse(open)
    : whole;
}

/**
 * The matters that rest on a step's own line, open ones kept first: a line can hold several obligations, so the model
 * judges. shortcut: a matter keeps its opening line, its steps' and its latest update's; index every event's refs once
 * a line of an older update is opened again.
 */
const SAME_LINE_MATTERS = 5;
function sameLineMattersOf(
  { line }: OwnerShownStep,
  matters: readonly MatterNow[],
  ended: readonly MatterNow[]
) {
  const key = refKeyOf(line.ref);
  const isOnLine = (m: MatterNow) =>
    [...sourcesOfMatter(m), ...m.steps.flatMap((s) => s.refs)].some(
      (r) => refKeyOf(r.ref) === key
    );
  const all = [
    ...ended.filter(isOnLine).map((m) => ({
      ended: {
        as: m.closed?.ending,
        at: m.closed?.at,
        // A `done` verdict must cite one of these.
        refs: m.closed?.refs.map(({ at, quote, ref }) => ({ at, quote, ref })),
        // Closed for silence: nothing showed it was done.
        why: m.closed?.why,
      },
      goal: m.goal,
      title: titleOfMatter(m),
    })),
    ...matters.flatMap((m, i) =>
      isOnLine(m)
        ? [{ goal: m.goal, matter: `m${i + 1}`, title: titleOfMatter(m) }]
        : []
    ),
  ].slice(-SAME_LINE_MATTERS);
  return all.length === 0 ? {} : { sameLineMatters: all };
}

export const ownerStepInputOf = (
  shown: ShownSteps,
  matters: readonly MatterNow[],
  instructions: string,
  reads: readonly ObserverReadResult[],
  look: Look
) => {
  const ended = readUnmergedMatters().filter((m) => m.closed !== undefined);
  return {
    instructions,
    matters: oneCallOf(matters, look.matterChars),
    now: look.now.toISOString(),
    reads: reads.map(({ payload, request, status }) => ({
      payload: payload ?? null,
      request,
      status,
    })),
    steps: [...shown].map(([id, s]) => ({
      id,
      ...s.shown,
      ...sameLineMattersOf(s, matters, ended),
    })),
  };
};

/** Asks about `shown` in bounded rounds of reads; returns the final verdicts and what the run read. */
export async function askVerdicts(
  shown: ShownSteps,
  matters: readonly MatterNow[],
  instructions: string,
  look: Look
) {
  const reads: ObserverReadResult[] = [];
  for (let round = 1; ; round += 1) {
    const turn = Turn.safeParse(
      await look.ask(
        {
          ...ownerStepInputOf(shown, matters, instructions, reads, look),
          readsRemaining: MAX_READS - reads.length,
          roundsRemaining: MAX_OBSERVER_ROUNDS - round,
        },
        round
      )
    );
    const need = (turn.data?.need ?? [])
      .flatMap((raw) => {
        // One by one: a request in the wrong form costs itself alone.
        const { data: r } = ReadRequest.safeParse(raw);
        return r === undefined || r.kind === "matter" ? [] : [r];
      })
      .slice(0, MAX_READS - reads.length);
    if (need.length === 0 || round === MAX_OBSERVER_ROUNDS) {
      return { reads, verdicts: turn.data?.verdicts ?? [] };
    }
    reads.push(
      ...(await Promise.all(need.map((q) => runRead(q, look.readers))))
    );
  }
}

/** Whether a source's own time comes after `than`; a day alone only from the next day on. */
const isLater = (at: string, than: string) =>
  isoDate.safeParse(at).success
    ? at > localDate(than)
    : Date.parse(at) > Date.parse(than);

/** Why `proof` proves nothing, or undefined: it must be a raw source this run looked up or reads again now, later than each step. */
export async function proofProblemOf(
  proof: RawRef,
  steps: readonly OwnerShownStep[],
  reads: readonly ObserverReadResult[],
  readers: ObserverReaders
) {
  // Never the steps' own evidence: an open to-do item of the same call proves nothing.
  const found = new Map(reads.flatMap((r) => Object.entries(r.fresh)));
  const [cited] = await citeUnitRefs([proof], reads, readers.unit, found);
  if (
    !cited ||
    steps.some(
      (s) =>
        [s.own, s.line, ...s.items].some(
          (r) => refKeyOf(r.ref) === refKeyOf(cited.ref)
        ) ||
        // A voice turn is read with the turns around it, the step's own among them.
        (cited.quote !== undefined &&
          s.line.quote !== undefined &&
          (isQuoteIn(cited.quote, s.line.quote) ||
            isQuoteIn(s.line.quote, cited.quote)))
    )
  ) {
    return "proof_is_own_line";
  }
  await rereadCitedRefs([cited], new Set(), found, readers.source);
  const read = found.get(cited.ref);
  if (!(read && hasRawSupportOf([cited], found))) {
    return "proof_not_read";
  }
  const { at } = read;
  return at !== undefined && steps.every((s) => isLater(at, s.line.at))
    ? undefined
    : "proof_not_later";
}

/** Opens the matter a follow verdict asks for: its title once it holds every step, else why it was refused. */
export function openMatterFor(
  v: Follow,
  steps: readonly OwnerShownStep[],
  policyHash: string,
  matters: readonly MatterNow[],
  fresh: ReadonlyMap<string, FreshRead>,
  look: Look
): { matter: string } | Refusal {
  const action = openActionOf(v, steps, look.now);
  if (!action.success) {
    return { reason: `form:${action.error.issues[0]?.path.join(".")}` };
  }
  if (steps.some(isWait) && (v.watch ?? null) === null) {
    return { reason: "watch_missing" };
  }
  const built = buildObserverAction(action.data, {
    at: look.now.toISOString(),
    byId: new Map(matters.map((m) => [m.id, m])),
    items: [],
    lookup: matters,
    nowMs: look.now.getTime(),
    policyHashOf: () => policyHash,
    readInRun: fresh,
    roundNotes: new Map(),
  });
  if ("rejection" in built) {
    const { numbers, reason } = built.rejection;
    return { reason, ...(numbers && { numbers }) };
  }
  if (hasDeletedSince(look.since)) {
    return { reason: "changed_meanwhile" };
  }
  const written = look.dry
    ? undefined
    : appendMatterEvents(built.drafts, { evidence: fresh });
  const opened = written
    ? written.matters.get(built.matterId)
    : projectMatterDrafts(undefined, built.drafts);
  const held = new Set(
    opened?.steps.flatMap((s) => s.refs.slice(0, 1).map((r) => r.ref))
  );
  if (!(opened && steps.every((s) => held.has(s.step.id)))) {
    return { reason: written?.refused[0]?.reason ?? "step_not_held" };
  }
  if (look.dry) {
    look.drafted.push(opened);
  }
  return { matter: titleOfMatter(opened) };
}
