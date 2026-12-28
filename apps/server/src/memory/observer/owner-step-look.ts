import { join } from "node:path";

import { z } from "zod";

import { clock, daysBefore, iso, SECOND } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { digest } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { callCharsOf } from "../../models/llm";
import { rethrowModelPause } from "../../models/runtime-auth";
import { isoDate, isoDateTime } from "../../records/fields";
import type { MatterNow } from "../../records/matter-event";
import {
  MatterDelivery,
  OWNER_STEP_KEY,
  RawRef,
  sourcesOfMatter,
  titleOfMatter,
} from "../../records/matter-event";
import type { Observation } from "../../records/observation";
import { deletionsNow, hasDeletedSince } from "../corrections/corrections";
import {
  isObservationDeleted,
  refKeyOf,
  sourceRefOf,
} from "../corrections/deletions";
import { isSourceHidden } from "../corrections/hidden-sources";
import { OWNER } from "../identity/read-truth";
import { policyHashOf, standingInstructionsFor } from "../matters/instructions";
import {
  readOpenMatters,
  readUnmergedMatters,
} from "../matters/matter-index-reads";
import type { MatterReading } from "../matters/matter-steps";
import { sourceOfChannel } from "../matters/matter-subject";
import type { FreshRead } from "../matters/matter-support";
import { hasRawSupportOf, isQuoteIn } from "../matters/matter-support";
import {
  appendMatterEvents,
  projectMatterDrafts,
} from "../matters/matter-writer";
import { ownerStepsAgain, readMatterBookAndRecords } from "../matters/matters";
import { oneCallOf } from "../matters/rule-matches";
import { readPeople } from "../people/read-people";
import { begin, chunks, readsOf } from "../runs/run";
import { readCallsOfRun } from "../runs/run-log";
import { dayNow, dayStart, localDate } from "../time/zone-store";
import { MAX_OBSERVER_ROUNDS, MAX_READS } from "./matter-observer";
import { buildObserverAction, ObserverAction } from "./matter-observer-actions";
import type { ObserverReaders } from "./matter-observer-readers";
import { defaultObserverReaders, runRead } from "./matter-observer-readers";
import type { ObserverReadResult } from "./matter-reread";
import { citeUnitRefs, ReadRequest, rereadCitedRefs } from "./matter-reread";

// The night's look at his owner steps (`ownerStepsOf`, plus told `to_do`s about him): the model judges each one new or changed since its last look, and
// a matter opens only for what would hurt to miss. The model names steps and matters; code cites, checks and writes.

export const OWNER_STEP_PROMPT = "memory-owner-step-look.v1";
/** Losing it costs one repeated look. */
export const OWNER_STEP_SEEN = join(
  LIFE_STATE_DIR,
  "watch",
  "owner-step-seen.json"
);
const STEPS_A_CALL = 10;
/** What a call sees of a line that changed: more than the 300 characters a matter keeps of it. */
const CHANGED_LINE_CHARS = 2000;

/** `digest` is absent after an answer that could not be used: due again, after the steps not tried since. */
type Seen = Record<string, { at: string; coveredBy?: string; digest?: string }>;

const said = { because: z.string().optional(), steps: z.array(z.string()) };
const Verdict = z.discriminatedUnion("verdict", [
  z.object({ ...said, verdict: z.literal("noticed") }),
  z.object({ ...said, matter: z.string(), verdict: z.literal("covered") }),
  z.object({
    ...said,
    proof: RawRef.pick({ at: true, quote: true, ref: true }),
    verdict: z.literal("done"),
  }),
  z.object({
    ...said,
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
type Verdict = z.infer<typeof Verdict>;
type Follow = Extract<Verdict, { verdict: "follow" }>;
const Turn = z.object({
  need: z.array(z.unknown()).optional(),
  verdicts: z.array(z.unknown()).optional(),
});

export type OwnerStepAsk = (input: unknown, round: number) => Promise<unknown>;

/**
 * The raw lines of the matters he ended himself: what someone told him there never comes back as a new one. His own lines
 * don't count: he says several things in one turn.
 * shortcut: a message telling him two things is over with the matter of either, judge them apart once that is missed.
 */
const linesHeEnded = () =>
  new Set(
    readUnmergedMatters().flatMap((m) =>
      m.closed?.proof === "owner"
        ? [m.primary, ...m.steps.flatMap((s) => s.refs)].map((r) =>
            refKeyOf(r.ref)
          )
        : []
    )
  );

type World = Awaited<ReturnType<typeof readWorld>>;
const readWorld = async (now: Date) => {
  const people = await readPeople();
  const today = dayNow(now);
  const { book, records } = await readMatterBookAndRecords(people, today);
  const ownerSteps = ownerStepsAgain(records, book, today, {
    includeToldTodos: true,
  });
  const standing = standingInstructionsFor({ step: "observer" }, now);
  const observations = new Map(records.observations.map((o) => [o.id, o]));
  const ended = linesHeEnded();
  const isEndedByHim = (o: Observation | undefined) =>
    o !== undefined &&
    o.speaker !== OWNER &&
    ended.has(refKeyOf(sourceRefOf(o.source.channel, o.source.ref)));
  return {
    instructions: standing.block,
    nameOf: people.nameOf,
    observations,
    // The book is raw: a step from a source he hid is looked at once he shows it again.
    ownerSteps: new Map(
      ownerSteps
        .filter((s) => {
          const o = observations.get(s.id);
          return !(isSourceHidden(o?.source.channel) || isEndedByHim(o));
        })
        .map((s) => [s.id, s])
    ),
    policyHash: policyHashOf(standing.lines),
    todoItems: new Map(records.todoItems.map((t) => [t.key, t])),
  };
};

/** What a call is shown of one owner step: its words, notes and dates as they stand, never today's date. */
const wordsOf = (step: MatterReading, { todoItems }: World) => ({
  due: step.openSteps.flatMap((s) => s.when ?? []),
  notes: step.steps.flatMap((s) => {
    const note = todoItems.get(s.ref)?.fields.notes;
    return typeof note === "string" ? [note] : [];
  }),
  words: step.openSteps.map((s) => s.text),
});

const digestOf = (step: MatterReading, world: World) =>
  digest(
    "sha256",
    JSON.stringify([wordsOf(step, world), world.policyHash]),
    16
  );

interface ShownStep {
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

/** A step he ticked, reworded, deleted or gave a matter while the look ran: asked again another night, never this one. */
const CHANGED = "changed_meanwhile";

/**
 * The raw line a step rests on, holding its quote: read again by its ref, else found in the unit it was read from, by
 * its key then by its words (Notes and Told Life open no message by id; a recording cut again moves its turns; a mail is
 * kept under another source's name). A line that opens without it (edited, or the quote ran on into the next one) is
 * quoted as it stands now (`changed`). None left: the quote extraction checked, as kept (`isKept`).
 */
async function readLine(
  o: Pick<Observation, "at" | "quote" | "source" | "unit">,
  readers: ObserverReaders
) {
  const { channel } = o.source;
  const line = {
    at: o.at,
    channel,
    quote: o.quote.slice(0, 300),
    // A turn keeps its instant: without it no reader opens it.
    ref:
      channel === "voice" ? o.source.ref : sourceRefOf(channel, o.source.ref),
  };
  const isHeldBy = (ref: string, read: FreshRead) =>
    hasRawSupportOf([{ ...line, ref }], new Map([[ref, read]]));
  const exact = await readers.source(line);
  if (exact && isHeldBy(line.ref, exact)) {
    return { line, read: exact };
  }
  const { fresh } = await readers.unit({ kind: "unit", unitId: o.unit });
  const held = Object.entries(fresh).filter(([ref, r]) => isHeldBy(ref, r));
  const [ref, read] =
    held.find(([r]) => refKeyOf(r) === refKeyOf(line.ref)) ?? held[0] ?? [];
  if (ref !== undefined && read) {
    return { line: { ...line, ref }, read };
  }
  const current = exact?.text?.trim();
  // A recording transcribed again can hold another turn at that index: the same instant alone makes it the same line.
  const isSameLine =
    channel !== "voice" || Date.parse(exact?.at ?? "") === Date.parse(o.at);
  return exact && isSameLine && current !== undefined && current !== ""
    ? {
        changed: current.slice(0, CHANGED_LINE_CHARS),
        line: { ...line, quote: current.slice(0, 300) },
        read: exact,
      }
    : { isKept: true, line, read: { at: o.at, text: o.quote } };
}

/** One owner step with the raw line it rests on, or why it can't be shown: never words he deleted, whatever the run read before. */
async function readShown(
  step: MatterReading,
  world: World,
  readers: ObserverReaders,
  fresh: Map<string, FreshRead>
): Promise<ShownStep | Refusal> {
  const words = wordsOf(step, world);
  const items = step.steps.flatMap((s) => {
    const item = world.todoItems.get(s.ref);
    if (!item) {
      return [];
    }
    const { notes, title } = item.fields;
    fresh.set(item.key, {
      at: item.at,
      record: "raw",
      text: [title, notes, s.when].filter(Boolean).join("\n"),
    });
    return [{ at: item.at, ref: item.key }];
  });
  const base = { digest: digestOf(step, world), items, step };
  const o = world.observations.get(step.id);
  if (!o) {
    const own = items.find((r) => r.ref === step.id);
    return own
      ? {
          ...base,
          line: own,
          own,
          shown: { ...words, ...own, kind: "todo_item" },
        }
      : { reason: CHANGED };
  }
  const { changed, isKept, line, read } = await readLine(o, readers);
  // The run read its records once, at its start, and a kept quote is one of them.
  if (isObservationDeleted(o, deletionsNow())) {
    return { reason: CHANGED };
  }
  // It may run on into a line he deleted that its fact never cites, and no line opens to check it against.
  if (isKept === true && hasDeletedSince(new Date(o.at))) {
    return { reason: "kept_quote_before_deletion" };
  }
  // Two steps may rest on one line, one by its words and one by a kept quote: both stay evidence.
  const other = fresh.get(line.ref)?.text;
  fresh.set(
    line.ref,
    other === undefined ? read : { ...read, text: `${other}\n${read.text}` }
  );
  // Its dates alone: a title may name the year of a step due next year, which the raw line leaves out.
  fresh.set(o.id, { record: "derived", text: words.due.join("\n") });
  return {
    ...base,
    isKept,
    line,
    own: { at: o.at, ref: o.id },
    shown: {
      ...words,
      kind: o.type,
      people: [
        ...new Set([...step.owedTo, ...step.waitingOn, ...step.with]),
      ].map(world.nameOf),
      saidBy: world.nameOf(o.speaker),
      source: {
        ...line,
        ...(changed !== undefined && { changed: true, quote: changed }),
        ...(isKept === true && { kept: true }),
      },
      unit: o.unit,
    },
  };
}

const isWait = ({ step }: ShownStep) =>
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
function openActionOf(v: Follow, steps: readonly ShownStep[], now: Date) {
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

/** One verdict as a run prints it: words, for the terminal alone, never a log line. */
export interface OwnerStepVerdict {
  because?: string;
  matter?: string;
  steps: { ref: string; words: string }[];
  verdict: Verdict["verdict"];
  why?: Follow["why"];
}

/** Why a step got no usable answer, in code's words, and the numbers no source holds. */
interface Refusal {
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

interface Look {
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
type ShownSteps = ReadonlyMap<string, ShownStep>;

/**
 * The matters that rest on a step's own line, open ones kept first: a line can hold several obligations, so the model
 * judges. shortcut: a matter keeps its opening line, its steps' and its latest update's; index every event's refs once
 * a line of an older update is opened again.
 */
const SAME_LINE_MATTERS = 5;
function sameLineMattersOf(
  { line }: ShownStep,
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

const inputOf = (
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
async function askVerdicts(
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
          ...inputOf(shown, matters, instructions, reads, look),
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
async function proofProblemOf(
  proof: RawRef,
  steps: readonly ShownStep[],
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
function openMatterFor(
  v: Follow,
  steps: readonly ShownStep[],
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

/** What a call's verdicts came to: its marks, its verdicts as printed, and each step still without a usable one. */
interface Judged {
  printed: OwnerStepVerdict[];
  /** By the step's short id. */
  refused: Map<string, Refusal>;
  seen: Seen;
}

/** Checks each verdict and carries it out, onto `into`: a refused one leaves its steps there with why. */
async function judge(
  verdicts: readonly unknown[],
  shown: ShownSteps,
  matters: readonly MatterNow[],
  reads: readonly ObserverReadResult[],
  fresh: Map<string, FreshRead>,
  look: Look,
  into: Judged
) {
  const { printed, refused, seen } = into;
  const after = await readWorld(look.now);
  const isStale = hasDeletedSince(look.since);
  for (const [id, s] of shown) {
    const live = after.ownerSteps.get(s.step.id);
    const isSame = live !== undefined && digestOf(live, after) === s.digest;
    if (isStale || !isSame) {
      refused.set(id, { reason: CHANGED });
    } else if (!refused.has(id)) {
      refused.set(id, { reason: "no_verdict" });
    }
  }
  const at = look.now.toISOString();
  for (const raw of verdicts) {
    const named = z.object({ steps: said.steps }).safeParse(raw).data?.steps;
    const ids = [...new Set(named)];
    const known = ids.flatMap((id) => shown.get(id) ?? []);
    const isOpen = ids.every(
      (id) => refused.has(id) && refused.get(id)?.reason !== CHANGED
    );
    if (known.length === 0 || known.length !== ids.length || !isOpen) {
      continue;
    }
    const refuse = (why: Refusal) => {
      for (const id of ids) {
        refused.set(id, why);
      }
    };
    const parsed = Verdict.safeParse(raw);
    if (!parsed.success) {
      refuse({ reason: `form:${parsed.error.issues[0]?.path.join(".")}` });
      continue;
    }
    const v = parsed.data;
    let matter: string | undefined;
    let coveredBy: string | undefined;
    let problem: Refusal | undefined;
    if (v.verdict === "covered") {
      const m = matters[Number(/^m(\d+)$/.exec(v.matter)?.[1]) - 1];
      matter = m && titleOfMatter(m);
      coveredBy = m?.id;
      problem = m ? undefined : { reason: "no_such_matter" };
    } else if (v.verdict === "done") {
      const reason = await proofProblemOf(v.proof, known, reads, look.readers);
      problem = reason === undefined ? undefined : { reason };
    } else if (v.verdict === "follow") {
      const res = openMatterFor(
        v,
        known,
        after.policyHash,
        matters,
        fresh,
        look
      );
      if ("matter" in res) {
        ({ matter } = res);
      } else {
        problem = res;
      }
    }
    if (problem) {
      refuse(problem);
      continue;
    }
    for (const id of ids) {
      refused.delete(id);
    }
    for (const s of known) {
      seen[s.step.id] = {
        at,
        digest: s.digest,
        ...(coveredBy === undefined ? {} : { coveredBy }),
      };
    }
    printed.push({
      because: v.because,
      matter,
      steps: known.map((s) => ({ ref: s.step.id, words: s.step.name })),
      verdict: v.verdict,
      ...(v.verdict === "follow" && { why: v.why }),
    });
  }
}

/** Judges one call's steps and opens what must be followed. What code refused goes back to the model once, with why. */
async function lookAtSteps(
  steps: readonly ShownStep[],
  instructions: string,
  fresh: Map<string, FreshRead>,
  look: Look
): Promise<Judged> {
  const shown = new Map(steps.map((s, i) => [`s${i + 1}`, s]));
  const matters = [...readOpenMatters(), ...look.drafted];
  const judged: Judged = { printed: [], refused: new Map(), seen: {} };
  const { reads, verdicts } = await askVerdicts(
    shown,
    matters,
    instructions,
    look
  );
  await judge(verdicts, shown, matters, reads, fresh, look, judged);
  const again = [...judged.refused].filter(([, r]) => r.reason !== CHANGED);
  if (again.length === 0) {
    return judged;
  }
  const left = new Map(
    [...shown].filter(([id]) => again.some(([a]) => a === id))
  );
  // With what the first answer opened: it may cover a refused step.
  const mattersNow = [...readOpenMatters(), ...look.drafted];
  try {
    const turn = Turn.safeParse(
      await look.ask(
        {
          ...inputOf(left, mattersNow, instructions, reads, look),
          readsRemaining: 0,
          refused: again.map(([step, why]) => ({ step, ...why })),
          roundsRemaining: 0,
        },
        MAX_OBSERVER_ROUNDS + 1
      )
    );
    const second = turn.data?.verdicts ?? [];
    await judge(second, left, mattersNow, reads, fresh, look, judged);
  } catch (error) {
    rethrowModelPause(error);
    // What the first answer settled stands: only the refused steps are due again.
    log("run.error", { ...errorOf(error), step: "owner-step-look.retry" });
  }
  return judged;
}

/** The steps due a look: new, changed, last answered unusably, or covered by a matter no longer open. Never tried first. */
function dueSteps(world: World, seen: Seen) {
  const open = new Set(readOpenMatters().map((m) => m.id));
  const keyOf = (s: MatterReading) =>
    `${seen[s.id]?.at ?? ""} ${s.newestOpenStep?.when ?? "~"} ${s.id}`;
  return [...world.ownerSteps.values()]
    .filter((s) => {
      const last = seen[s.id];
      return (
        last?.digest !== digestOf(s, world) ||
        (last.coveredBy !== undefined && !open.has(last.coveredBy))
      );
    })
    .toSorted((a, b) => keyOf(a).localeCompare(keyOf(b)));
}

/**
 * Looks once at each owner step new or changed since its last look, up to `STEPS_A_CALL` a call, and opens a matter for
 * money, legal, health, a promise with a real consequence or something he asked Life to follow. `mayStart` is asked
 * before each group with a step to show; a no leaves the rest for the next night. `dry`: the same calls, nothing written,
 * prints what it would open. `onGroup` is told each group's result as it comes.
 */
export async function lookAtOwnerSteps(opts: {
  ask?: OwnerStepAsk;
  dry?: boolean;
  limit?: number;
  mayStart: () => Promise<boolean>;
  now?: Date;
  onGroup?: (
    group: Pick<OwnerStepLook, "left" | "unresolved" | "verdicts">
  ) => void;
  readers?: ObserverReaders;
}): Promise<OwnerStepLook> {
  const now = opts.now ?? clock();
  const readers = opts.readers ?? defaultObserverReaders(now);
  const dry = opts.dry ?? false;
  const readSeen = () => readJson<Seen>(OWNER_STEP_SEEN) ?? {};
  // Before anything is read: what he deletes from here on is in what the run holds.
  const since = clock();
  const world = await readWorld(now);
  const seenBefore = readSeen();
  const due = dueSteps(world, seenBefore);
  const result: OwnerStepLook = {
    calls: 0,
    failed: 0,
    keptQuotes: 0,
    left: due.length,
    tokens: { cached: 0, input: 0, output: 0 },
    unresolved: [],
    verdicts: [],
  };
  // A step whose last look came to nothing is asked alone: one that always fails takes no other down with it.
  const [retries = [], first = []] = [true, false].map((isRetry) =>
    due.slice(0, opts.limit ?? due.length).filter((s) => {
      const last = seenBefore[s.id];
      return (last !== undefined && last.digest === undefined) === isRetry;
    })
  );
  const batches = [...chunks(first, STEPS_A_CALL), ...retries.map((s) => [s])];
  if (batches.length === 0) {
    return result;
  }
  const step = await begin(
    "owner-step-look",
    "deep",
    { due: due.length, prompt: OWNER_STEP_PROMPT },
    undefined,
    { ephemeral: dry }
  );
  const drafted: MatterNow[] = [];
  /** Marks a group looked at: a step without a digest comes after those not tried since. */
  const mark = (batch: readonly MatterReading[], seen: Seen) => {
    if (dry) {
      return;
    }
    const at = now.toISOString();
    writeJson(OWNER_STEP_SEEN, {
      // Only steps still his alone: one held by a matter, ended or gone needs no mark.
      ...Object.fromEntries(
        Object.entries(readSeen()).filter(([id]) => world.ownerSteps.has(id))
      ),
      ...Object.fromEntries(batch.map((s) => [s.id, { at }])),
      ...seen,
    });
  };
  const unresolved = (s: MatterReading, why: Refusal) => {
    result.unresolved.push({ ...why, ref: s.id, words: s.name });
  };
  for (const [n, batch] of batches.entries()) {
    const told = [result.unresolved.length, result.verdicts.length] as const;
    const fresh = new Map<string, FreshRead>();
    const read = await Promise.all(
      batch.map((s) => readShown(s, world, readers, fresh))
    );
    const steps = read.flatMap((s) => ("reason" in s ? [] : [s]));
    if (
      steps.length > 0 &&
      (!(await opts.mayStart()) || hasDeletedSince(since))
    ) {
      break;
    }
    for (const [i, s] of batch.entries()) {
      const why = read[i];
      if (why && "reason" in why) {
        unresolved(s, why);
      }
    }
    result.left -= batch.length;
    result.keptQuotes += steps.filter((s) => s.isKept === true).length;
    if (steps.length === 0) {
      mark(batch, {});
      continue;
    }
    const reads = readsOf(
      steps.map(({ step: { id } }) => {
        const o = world.observations.get(id);
        return o
          ? { source: sourceOfChannel(o.source.channel), unit: o.unit }
          : { source: "memory", unit: id };
      })
    );
    const ask: OwnerStepAsk = async (input, round) => {
      result.calls += 1;
      return opts.ask
        ? await opts.ask(input, round)
        : await step.ask({
            dir: join(step.dir, `call-${n + 1}-${round}`),
            input,
            prompt: OWNER_STEP_PROMPT,
            reads,
          });
    };
    try {
      const judged = await lookAtSteps(steps, world.instructions, fresh, {
        ask,
        dry,
        drafted,
        // Half of one call: the reads and the steps take the rest.
        matterChars: callCharsOf(step.llm) / 2,
        now,
        readers,
        since,
      });
      result.verdicts.push(...judged.printed);
      for (const [id, why] of judged.refused) {
        const s = steps[Number(id.slice(1)) - 1];
        if (s) {
          unresolved(s.step, why);
        }
      }
      mark(batch, judged.seen);
    } catch (error) {
      rethrowModelPause(error);
      // Tried too: a group whose call keeps failing never comes first again and starves the rest.
      mark(batch, {});
      result.left += steps.length;
      result.failed += 1;
      for (const s of steps) {
        unresolved(s.step, { reason: "call_failed" });
      }
      log("run.error", { ...errorOf(error), step: "owner-step-look" });
      // A dry run marks nothing, so only going on shows the other groups.
      if (!dry) {
        break;
      }
    } finally {
      opts.onGroup?.({
        left: result.left,
        unresolved: result.unresolved.slice(told[0]),
        verdicts: result.verdicts.slice(told[1]),
      });
    }
  }
  const spent = await readCallsOfRun(step.run);
  result.tokens = spent.tokens;
  step.end({
    calls: result.calls,
    dry,
    failed: result.failed,
    keptQuotes: result.keptQuotes,
    left: result.left,
    opened: new Set(
      result.verdicts.flatMap((v) => (v.verdict === "follow" ? [v.matter] : []))
    ).size,
    unresolved: result.unresolved.length,
    // Code's own reasons, counted: never a step's words.
    why: Object.fromEntries(
      [...Map.groupBy(result.unresolved, (u) => u.reason)].map(([r, us]) => [
        r,
        us.length,
      ])
    ),
  });
  return result;
}
