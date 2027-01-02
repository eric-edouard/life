import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { digest } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { callCharsOf } from "../../models/llm";
import { rethrowModelPause } from "../../models/runtime-auth";
import type { MatterNow } from "../../records/matter-event";
import { titleOfMatter } from "../../records/matter-event";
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
import { hasRawSupportOf } from "../matters/matter-support";
import { ownerStepsAgain, readMatterBookAndRecords } from "../matters/matters";
import { readPeople } from "../people/read-people";
import { begin, chunks, readsOf } from "../runs/run";
import { readCallsOfRun } from "../runs/run-log";
import { dayNow } from "../time/zone-store";
import { MAX_OBSERVER_ROUNDS } from "./matter-observer";
import type { ObserverReaders } from "./matter-observer-readers";
import { defaultObserverReaders } from "./matter-observer-readers";
import type { ObserverReadResult } from "./matter-reread";
import type {
  Judged,
  Look,
  OwnerStepAsk,
  OwnerStepLook,
  Refusal,
  Seen,
  OwnerShownStep,
  ShownSteps,
} from "./owner-step-look-parts";
import {
  askVerdicts,
  openMatterFor,
  ownerStepInputOf,
  proofProblemOf,
  said,
  Turn,
  Verdict,
} from "./owner-step-look-parts";

export type { OwnerStepAsk } from "./owner-step-look-parts";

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
): Promise<OwnerShownStep | Refusal> {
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
  steps: readonly OwnerShownStep[],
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
          ...ownerStepInputOf(left, mattersNow, instructions, reads, look),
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
