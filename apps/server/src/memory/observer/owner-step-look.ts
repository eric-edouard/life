import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { digest } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { callCharsOf } from "../../models/llm";
import type { MatterNow } from "../../records/matter-event";
import { RawRef, titleOfMatter } from "../../records/matter-event";
import { sourceRefOf } from "../corrections/deletions";
import { policyHashOf, standingInstructionsFor } from "../matters/instructions";
import { readOpenMatters } from "../matters/matter-index-reads";
import type { MatterReading } from "../matters/matter-steps";
import { sourceOfChannel } from "../matters/matter-subject";
import type { FreshRead } from "../matters/matter-support";
import { hasRawSupportOf } from "../matters/matter-support";
import {
  appendMatterEvents,
  projectMatterDrafts,
} from "../matters/matter-writer";
import { readMatterBookAndRecords } from "../matters/matters";
import { oneCallOf } from "../matters/rule-matches";
import { readPeople } from "../people/read-people";
import { begin, chunks, readsOf } from "../runs/run";
import { readCallsOfRun } from "../runs/run-log";
import { dayNow } from "../time/zone-store";
import { MAX_OBSERVER_ROUNDS, MAX_READS } from "./matter-observer";
import { buildObserverAction, ObserverAction } from "./matter-observer-actions";
import type { ObserverReaders } from "./matter-observer-readers";
import { defaultObserverReaders, runRead } from "./matter-observer-readers";
import type { ObserverReadResult } from "./matter-reread";
import { citeUnitRefs, ReadRequest, rereadCitedRefs } from "./matter-reread";

// The night's look at his owner steps (`ownerStepsOf`): the model judges each one new or changed since its last look, and
// a matter opens only for what would hurt to miss. The model names steps and matters; code cites, checks and writes.

export const OWNER_STEP_PROMPT = "memory-owner-step-look.v1";
/** Losing it costs one repeated look. */
export const OWNER_STEP_SEEN = join(
  LIFE_STATE_DIR,
  "watch",
  "owner-step-seen.json"
);
const STEPS_A_CALL = 10;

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
  need: z.array(ReadRequest).optional(),
  verdicts: z.array(z.unknown()).optional(),
});

export type OwnerStepAsk = (input: unknown, round: number) => Promise<unknown>;

type World = Awaited<ReturnType<typeof readWorld>>;
const readWorld = async (now: Date) => {
  const people = await readPeople();
  const { ownerSteps, records } = await readMatterBookAndRecords(
    people,
    dayNow(now)
  );
  const standing = standingInstructionsFor({ step: "observer" }, now);
  return {
    instructions: standing.block,
    nameOf: people.nameOf,
    observations: new Map(records.observations.map((o) => [o.id, o])),
    ownerSteps: new Map(ownerSteps.map((s) => [s.id, s])),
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
  /** Its own record, then the raw line it was read from (one and the same for a to-do item he typed). */
  refs: RawRef[];
  shown: Record<string, unknown>;
  step: MatterReading;
}

/** One owner step with the raw line it rests on read again now; none when that line can't be read. */
async function readShown(
  step: MatterReading,
  world: World,
  readers: ObserverReaders,
  fresh: Map<string, FreshRead>
): Promise<ShownStep | undefined> {
  const words = wordsOf(step, world);
  const base = { digest: digestOf(step, world), step };
  const o = world.observations.get(step.id);
  if (!o) {
    const item = world.todoItems.get(step.id);
    if (!item) {
      return undefined;
    }
    fresh.set(item.key, {
      record: "raw",
      text: [...words.words, ...words.notes, ...words.due].join("\n"),
    });
    return {
      ...base,
      refs: [{ at: item.at, ref: item.key }],
      shown: { ...words, at: item.at, kind: "todo_item", ref: item.key },
    };
  }
  const line = {
    at: o.at,
    channel: o.source.channel,
    quote: o.quote.slice(0, 300),
    ref: sourceRefOf(o.source.channel, o.source.ref),
  };
  const read = await readers.source(line);
  if (!(read && hasRawSupportOf([line], new Map([[line.ref, read]])))) {
    return undefined;
  }
  fresh.set(line.ref, read);
  // Its dates alone: a title may name the year of a step due next year, which the raw line leaves out.
  fresh.set(o.id, { record: "derived", text: words.due.join("\n") });
  return {
    ...base,
    refs: [{ at: o.at, ref: o.id }, line],
    shown: {
      ...words,
      kind: o.type,
      people: [
        ...new Set([...step.owedTo, ...step.waitingOn, ...step.with]),
      ].map(world.nameOf),
      saidBy: world.nameOf(o.speaker),
      source: line,
      unit: o.unit,
    },
  };
}

/** One key per step, its id's digits as letters: the writer refuses a long number no source holds, keys included. */
const keyOfStep = (id: string) =>
  `owner-step:${id.replaceAll(/\d/g, (d) => "ghijklmnop"[Number(d)] ?? d)}`;

/** The `open` a follow verdict makes, cited by code: his steps' own records, so the matter holds them. */
function openActionOf(v: Follow, steps: readonly ShownStep[], now: Date) {
  const deadline =
    typeof v.deadline === "string" && Date.parse(v.deadline) > now.getTime()
      ? v.deadline
      : undefined;
  const people = steps.flatMap(({ step }) => [
    ...step.owedTo,
    ...step.waitingOn,
    ...step.with,
  ]);
  return ObserverAction.safeParse({
    action: "open",
    areas: [...new Set(steps.flatMap((s) => s.step.areas))].slice(0, 8),
    deadline,
    delivery: v.delivery ?? "private",
    evidence: "strong",
    goal: v.goal,
    impact: v.impact,
    matterKey: keyOfStep(steps[0]?.step.id ?? ""),
    nextStep: v.nextStep ?? undefined,
    people: [...new Set(people)].filter((p) => p.startsWith("person:")),
    primary: steps[0]?.refs.at(-1)?.ref,
    projects: [...new Set(steps.flatMap((s) => s.step.projects))].slice(0, 8),
    // Raw lines first: every event cites the first six.
    sources: [
      ...new Map(
        [
          ...steps.map((s) => s.refs.at(-1)),
          ...steps.map((s) => s.refs[0]),
        ].flatMap((r) => (r ? [[r.ref, r] as const] : []))
      ).values(),
    ].slice(0, 6),
    steps: steps.map(({ step }) => {
      const own = step.steps.find((s) => s.ref === step.id);
      return { due: own?.when, kind: own?.kind, ref: step.id };
    }),
    title: v.title,
    watch: v.watch ?? undefined,
  });
}

/** One verdict as a run prints it: words, for the terminal alone, never a log line. */
export interface OwnerStepVerdict {
  because?: string;
  matter?: string;
  steps: { ref: string; words: string }[];
  verdict: Verdict["verdict"];
  why?: Follow["why"];
}

export interface OwnerStepLook {
  calls: number;
  failed: number;
  /** Due and not reached: the reserve, `limit` or a failed call stopped the run. */
  left: number;
  /** Answers that were invalid, unproven, stale or refused: due again. */
  retried: number;
  tokens: { cached: number; input: number; output: number };
  /** Steps whose own source could not be read: never judged, due again. */
  unreadable: number;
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
}

/** Asks about `steps` in bounded rounds of reads; returns the final verdicts and what the run read. */
async function askVerdicts(
  steps: readonly ShownStep[],
  matters: readonly MatterNow[],
  instructions: string,
  fresh: Map<string, FreshRead>,
  look: Look
) {
  const reads: ObserverReadResult[] = [];
  for (let round = 1; ; round += 1) {
    const turn = Turn.safeParse(
      await look.ask(
        {
          instructions,
          matters: oneCallOf(matters, look.matterChars),
          now: look.now.toISOString(),
          reads: reads.map(({ payload, request, status }) => ({
            payload: payload ?? null,
            request,
            status,
          })),
          readsRemaining: MAX_READS - reads.length,
          roundsRemaining: MAX_OBSERVER_ROUNDS - round,
          steps: steps.map((s, i) => ({ id: `s${i + 1}`, ...s.shown })),
        },
        round
      )
    );
    const need = (turn.data?.need ?? [])
      .flatMap((r) => (r.kind === "matter" ? [] : [r]))
      .slice(0, MAX_READS - reads.length);
    if (need.length === 0 || round === MAX_OBSERVER_ROUNDS) {
      return { reads, verdicts: turn.data?.verdicts ?? [] };
    }
    for (const r of await Promise.all(
      need.map((q) => runRead(q, look.readers))
    )) {
      reads.push(r);
      for (const [ref, read] of Object.entries(r.fresh)) {
        fresh.set(ref, read);
      }
    }
  }
}

/** Whether `proof` was read in this run, raw, and is not a line that raised one of `steps`. */
async function isProven(
  proof: RawRef,
  steps: readonly ShownStep[],
  reads: readonly ObserverReadResult[],
  fresh: Map<string, FreshRead>,
  readers: ObserverReaders
) {
  const [cited] = await citeUnitRefs([proof], reads, readers.unit, fresh);
  if (!cited || steps.some((s) => s.refs.some((r) => r.ref === cited.ref))) {
    return false;
  }
  await rereadCitedRefs([cited], new Set(), fresh, readers.source);
  return fresh.has(cited.ref) && hasRawSupportOf([cited], fresh);
}

/** Opens the matter a follow verdict asks for: its title once it holds every step, else why it was refused. */
function openMatter(
  v: Follow,
  steps: readonly ShownStep[],
  policyHash: string,
  matters: readonly MatterNow[],
  fresh: ReadonlyMap<string, FreshRead>,
  look: Look
): { matter: string } | { refused: string } {
  const action = openActionOf(v, steps, look.now);
  if (!action.success) {
    return { refused: `form:${action.error.issues[0]?.path.join(".")}` };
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
    return { refused: built.rejection.reason };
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
    return { refused: written?.refused[0]?.reason ?? "step_not_held" };
  }
  if (look.dry) {
    look.drafted.push(opened);
  }
  return { matter: titleOfMatter(opened) };
}

/** Judges one call's steps and opens what must be followed; a step absent from `seen` got no usable answer. */
async function lookAtSteps(
  steps: readonly ShownStep[],
  world: World,
  fresh: Map<string, FreshRead>,
  look: Look
) {
  const matters = [...readOpenMatters(), ...look.drafted];
  const { reads, verdicts } = await askVerdicts(
    steps,
    matters,
    world.instructions,
    fresh,
    look
  );
  // He may have ticked, reworded or been given a matter for a step while the model read.
  const after = await readWorld(look.now);
  const isSame = (s: ShownStep) => {
    const live = after.ownerSteps.get(s.step.id);
    return live !== undefined && digestOf(live, after) === s.digest;
  };
  const shown = new Map(steps.map((s, i) => [`s${i + 1}`, s]));
  const at = look.now.toISOString();
  const seen: Seen = {};
  const printed: OwnerStepVerdict[] = [];
  for (const raw of verdicts) {
    const parsed = Verdict.safeParse(raw);
    const mine = [...new Set(parsed.data?.steps)].map((id) => shown.get(id));
    const known = mine.filter((s) => s !== undefined);
    if (
      !parsed.success ||
      known.length === 0 ||
      known.length !== mine.length ||
      known.some((s) => s.step.id in seen || !isSame(s))
    ) {
      continue;
    }
    const v = parsed.data;
    let matter: string | undefined;
    let coveredBy: string | undefined;
    let refused: string | undefined;
    if (v.verdict === "covered") {
      const m = matters[Number(/^m(\d+)$/.exec(v.matter)?.[1]) - 1];
      matter = m && titleOfMatter(m);
      coveredBy = m?.id;
    } else if (v.verdict === "follow") {
      const res = openMatter(v, known, after.policyHash, matters, fresh, look);
      if ("matter" in res) {
        ({ matter } = res);
      } else {
        ({ refused } = res);
      }
    }
    const isUsable =
      v.verdict === "done"
        ? await isProven(v.proof, known, reads, fresh, look.readers)
        : v.verdict === "noticed" || matter !== undefined;
    if (!isUsable) {
      log("owner-step.unusable", { refused, verdict: v.verdict });
      continue;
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
  return { printed, seen };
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
 * before each group of steps; a no leaves the rest for the next night. `dry`: the same calls, nothing written, prints what it would open.
 */
export async function lookAtOwnerSteps(opts: {
  ask?: OwnerStepAsk;
  dry?: boolean;
  limit?: number;
  mayStart: () => Promise<boolean>;
  now?: Date;
  readers?: ObserverReaders;
}): Promise<OwnerStepLook> {
  const now = opts.now ?? clock();
  const readers = opts.readers ?? defaultObserverReaders(now);
  const dry = opts.dry ?? false;
  const readSeen = () => readJson<Seen>(OWNER_STEP_SEEN) ?? {};
  const world = await readWorld(now);
  const due = dueSteps(world, readSeen());
  const result: OwnerStepLook = {
    calls: 0,
    failed: 0,
    left: due.length,
    retried: 0,
    tokens: { cached: 0, input: 0, output: 0 },
    unreadable: 0,
    verdicts: [],
  };
  const batches = chunks(due.slice(0, opts.limit ?? due.length), STEPS_A_CALL);
  if (batches.length === 0 || !(await opts.mayStart())) {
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
  for (const [n, batch] of batches.entries()) {
    if (n > 0 && !(await opts.mayStart())) {
      break;
    }
    const fresh = new Map<string, FreshRead>();
    const read = await Promise.all(
      batch.map((s) => readShown(s, world, readers, fresh))
    );
    const steps = read.filter((s) => s !== undefined);
    result.unreadable += batch.length - steps.length;
    result.left -= batch.length;
    if (steps.length === 0) {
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
      const { printed, seen } = await lookAtSteps(steps, world, fresh, {
        ask,
        dry,
        drafted,
        // Half of one call: the reads and the steps take the rest.
        matterChars: callCharsOf(step.llm) / 2,
        now,
        readers,
      });
      result.verdicts.push(...printed);
      result.retried += steps.length - Object.keys(seen).length;
      if (!dry) {
        const at = now.toISOString();
        writeJson(OWNER_STEP_SEEN, {
          // Only steps still his alone: one held by a matter, ended or gone needs no mark.
          ...Object.fromEntries(
            Object.entries(readSeen()).filter(([id]) =>
              world.ownerSteps.has(id)
            )
          ),
          ...Object.fromEntries(batch.map((s) => [s.id, { at }])),
          ...seen,
        });
      }
    } catch (error) {
      result.left += batch.length;
      result.failed += 1;
      log("run.error", { ...errorOf(error), step: "owner-step-look" });
      break;
    }
  }
  const spent = await readCallsOfRun(step.run);
  result.tokens = spent.tokens;
  step.end({
    calls: result.calls,
    dry,
    failed: result.failed,
    left: result.left,
    opened: new Set(
      result.verdicts.flatMap((v) => (v.verdict === "follow" ? [v.matter] : []))
    ).size,
    retried: result.retried,
    unreadable: result.unreadable,
  });
  return result;
}
