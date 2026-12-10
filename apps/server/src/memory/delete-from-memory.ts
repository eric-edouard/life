import { join } from "node:path";
import { z } from "zod";
import { clock, daysBefore } from "../core/clock";
import { filesIn } from "../core/files";
import { digest } from "../core/hash";
import { oneAtATimeAcross } from "../core/lock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { LIFE_STATE_DIR } from "../core/paths";
import type { Correction, Cut } from "../records/correction";
import { sourcesOfMatter } from "../records/matter-event";
import type { Unit } from "../records/unit";
import { backendPrefix } from "../todo-list/backend";
import { openTodoItemsOf } from "../todo-list/todo-items-from-ledger";
import { readCorrections } from "./corrections/corrections";
import type {
  DeletionLayers,
  Dependents,
  HoldsDeleted,
} from "./corrections/deletions";
import {
  cutOf,
  deletionDigestOf,
  dependentsOf,
  isGone,
  NO_DELETIONS,
  refKeyOf,
  shownKeyOf,
  sourceRefOf,
} from "./corrections/deletions";
import { recordCorrection } from "./corrections/record-corrections";
import { hiddenFor } from "./corrections/visibility";
import { readAgentQuestionsForRefs } from "./decisions/agent-questions";
import { withdrawDeletedDecisions } from "./decisions/decision-ask";
import type { DeletionNamed } from "./deletion-targets";
import {
  extraUnitRefsOf,
  readLineText,
  readResolvedTarget,
} from "./deletion-targets";
import { readObservationsForRefs } from "./index/memory-reads";
import { readUnitQuoteDaysIndexed } from "./index/memory-store";
import { instructionsHolding } from "./ledger/instructions";
import { readLedgerForTodoPrefix } from "./ledger/ledger-store";
import { matterEventsReachedOf } from "./matters/matter-events";
import { readUnmergedMattersIndexed } from "./matters/matter-index-reads";
import { readShownSituations } from "./pages/situation-parts";
import { readPeople } from "./people/read-people";
import { lifeRefsOf, parseRef } from "./refs/refs";
import { reindex } from "./search/index-writer";
import { search } from "./search/search";
import { locked } from "./store/memory-lock";
import { SITUATIONS } from "./store/memory-paths";
import { gather } from "./units/gather";
import { locate } from "./units/quote-check";
import { readUnitDays } from "./units/read-units";
import { publishUnits } from "./units/unit-writer";
import { isFrozen } from "./units/units";

// A deletion's door (docs/glossary.md, "deletion"): what he would lose, as a preview he reads first, then the one write
// of it, which also reads the days it touched again. Nothing of the words goes in the record: a cut keeps its places and
// the digest of what was there. Read by the connector's `delete_from_memory`, the main session's door and the CLI.

/** A copy of his words a deletion blanks (a thread entry, an instruction line): its id and kind, never its words. */
export interface DeletionCopy {
  id: string;
  kind: "instruction" | "quiet line" | "thread entry";
}

/**
 * The thread's reads, which memory cannot make (the desk's store), given by the host's door: the entries holding what
 * goes (`holding`), and the words of one entry he still sees (`entryWords`), none when it is not there.
 */
export interface DeletionThreadReads {
  entryWords: (entry: number) => string | undefined;
  holding: (holds: HoldsDeleted) => DeletionCopy[];
}
const NO_THREAD: DeletionThreadReads = {
  entryWords: () => undefined,
  holding: () => [],
};

/** Add-on derived reads that `units` could have been shown; required so deletions hide off add-ons' files too. */
export type ShownDerivedReader = (
  units: readonly Unit[]
) => Promise<{ id: string; units: string[] }[]>;

/** Host-layer reads memory cannot make itself (personal add-on derived files, search worker, desk thread). */
export interface DeletionHostReads {
  addOnShownDerivedOf: ShownDerivedReader;
  searchAbout?: (words: string) => Promise<string>;
  thread?: DeletionThreadReads;
}

/** What goes alone when named, its own copy and nothing it rests on: his instruction line, his entry on the thread. */
const isAloneOf = (kind: string) =>
  kind === "instruction" || kind === "thread entry";

/** `HoldsDeleted` for `words` (the deleted words) and `refs` (the deleted refs, a turn however it is spelled). Pure. */
export function copyMatchOf(
  words: readonly string[],
  refs: readonly string[]
): HoldsDeleted {
  const gone = { ...NO_DELETIONS, refs: new Set(refs.map(refKeyOf)) };
  return (texts, cited) =>
    cited.some((r) => isGone(r, gone)) ||
    texts.some(
      (t) => t !== null && t !== "" && words.some((w) => locate(w, [t]))
    );
}

/** What a deletion would do: the refs it names, the words it cuts, what it reaches, the days to read again and the digest of that set. */
export interface DeletionPlan {
  /** The digest of the exact set: the second call's `confirm`, so nothing is written that he did not see. */
  confirm: string;
  /** The copies of his words outside memory that hold them: named by the write's record; the thread entries listed, never digested. */
  copies: DeletionCopy[];
  cuts: Cut[];
  days: string[];
  /** The matter log's events it takes (`matterEventsReachedOf`), each alone: written among its refs. */
  matterEvents: string[];
  named: DeletionNamed[];
  /** The hashes of the units holding the deleted words, as they stand before it: what was read under them is gone, not replaced. */
  oldHashes: string[];
  reaches: Dependents;
  withSources: boolean;
}

/** What a caller asks for: refs, words to cut, or anything about `about`; with no `confirm`, a preview and no write. */
export const DeletionRequest = z
  .object({
    about: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Anything about this, found by `search` and previewed only: never written from it alone"
      ),
    confirm: z
      .string()
      .regex(/^[0-9a-f]{16}$/)
      .optional()
      .describe(
        "The `confirm` of the preview just read: that exact set is written; another one is previewed again"
      ),
    cuts: z
      .array(
        z
          .object({
            quote: z.string().min(1).max(600),
            ref: z.string().min(1).max(400),
          })
          .strict()
      )
      .max(50)
      .default([])
      .describe(
        "Words to blank inside one line (a `msg:…` message or a `…@…` turn), by a quote of them"
      ),
    refs: z
      .array(z.string().min(1).max(400))
      .max(200)
      .default([])
      .describe(
        "What goes whole: a unit_…, an obs_…, an ep_…, a msg:<source>|<id>, a turn, a file:…, a matter, a card, an instruction (ins_…), one of his asks on the Life thread (thread:<id>: that entry and its files alone; a spoken ask's recording stays in memory)"
      ),
    said: z.string().trim().min(1).max(300),
    withSources: z.boolean().default(false),
  })
  .strict();
export type DeletionRequest = z.infer<typeof DeletionRequest>;

/** Why a deletion asks for nothing: one names refs, cuts or `about`. */
export const deletionProblemOf = (ask: DeletionRequest) =>
  ask.about === undefined && ask.refs.length + ask.cuts.length === 0
    ? "a deletion names refs, cuts or about"
    : null;

/**
 * `quote`'s words in a line's `text` as a cut: where they sit and the digest of what was there, or null when they are not
 * in it. The quote check is extraction's (`locate`: no accents, case, quote style or spacing counted).
 */
export function cutInLine(text: string, quote: string, ref: string) {
  const found = locate(quote, [text]);
  const from = found ? text.indexOf(found.verbatim) : -1;
  return found && from >= 0
    ? cutOf(ref, text, from, from + found.verbatim.length)
    : null;
}

/** A search line's ref: the id it opens with (`index-rows.ts`). */
const LINE_ID = /^- (\S+) /;

/** The kinds a deletion names, one by one (`namedOf`); a search's person, conversation or voice lines are none of them. */
const DELETABLE = new Set([
  "decision",
  "episode",
  "file",
  "matter",
  "message",
  "observation",
  "turn",
  "unit",
]);

/**
 * The refs a search for `about` names, from its own lines' ids (each line opens with one): the preview's only answer to
 * it. The host passes `searchInWorker` so SQLite stays off the gateway's event loop.
 */
export async function refsAbout(
  about: string,
  searchAbout: (words: string) => Promise<string> = (words) =>
    // `refsAbout` keeps only `DELETABLE` ids (never situation parts); `host/acts/deletion-door.ts` passes `searchInWorker`.
    search(
      words,
      {},
      () => hiddenFor({ kind: "owner" }),
      () => []
    )
) {
  const found = await searchAbout(about);
  return found.split("\n").flatMap((line) => {
    const id = LINE_ID.exec(line)?.[1];
    const ref = id === undefined ? { error: "" } : parseRef(id);
    return id !== undefined && !("error" in ref) && DELETABLE.has(ref.kind)
      ? [id]
      : [];
  });
}

/**
 * Reads each folder's `*.json` files as `person:<id>` refs and maps every matching `(unit, person)` through `keyOf`
 * into sorted `{ id, units }` rows. Shared by `SITUATIONS` here and `personal/personal-add-ons.ts` (`PERSONAS`, `HISTORIES`).
 */
export async function collectShownDerived(
  units: readonly Unit[],
  folders: readonly {
    dir: string;
    keyOf: (ref: string, unit: Unit) => string;
  }[]
) {
  const sets = await Promise.all(
    folders.map(async ({ dir, keyOf }) => ({
      keyOf,
      refs: new Set(
        (await filesIn(dir, ".json")).map(
          (f) => `person:${f.slice(0, -".json".length)}`
        )
      ),
    }))
  );
  const shown = new Map<string, string[]>();
  const add = (key: string, unit: string) =>
    shown.set(key, [...new Set([...(shown.get(key) ?? []), unit])]);
  for (const u of units) {
    for (const ref of u.people) {
      for (const { keyOf, refs } of sets) {
        if (refs.has(ref)) {
          add(keyOf(ref, u), u.id);
        }
      }
    }
  }
  return [...shown]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, held]) => ({ id, units: held }));
}

/**
 * The derived reads the words of `units` could have been shown: each person's situation plus whatever personal add-on
 * derived reads (`addOnShownDerivedOf`) exist on disk, even if that add-on is currently off. The derived reads store no
 * list of the units they read, so this is who a unit could have reached: hiding one too many costs a redo, hiding one
 * too few shows words he deleted.
 */
async function readShownDerivedOf(
  units: readonly Unit[],
  addOnShownDerivedOf: ShownDerivedReader
) {
  const [situations, addOnShown] = await Promise.all([
    collectShownDerived(units, [
      { dir: SITUATIONS, keyOf: (ref) => shownKeyOf.situation(ref) },
    ]),
    addOnShownDerivedOf(units),
  ]);
  return [...situations, ...addOnShown].sort((a, b) =>
    a.id.localeCompare(b.id)
  );
}

/** What a deletion would reach: its refs read, its cuts made, the stored layers holding them, the days to read again. */
export async function planDeletion(
  ask: DeletionRequest,
  host: DeletionHostReads
): Promise<DeletionPlan> {
  const thread = host.thread ?? NO_THREAD;
  const problem = deletionProblemOf(ask);
  if (problem) {
    throw new Error(`Not done: ${problem}.`);
  }
  const wanted = [
    ...new Set([...ask.refs, ...ask.cuts.map((c) => c.ref)]),
    ...(ask.about ? await refsAbout(ask.about, host.searchAbout) : []),
  ];
  const resolved = await Promise.all(
    wanted.map((id) => readResolvedTarget(id, thread.entryWords))
  );
  const named = resolved.map((r) => r.named);
  const cuts = await Promise.all(
    ask.cuts.map(async ({ quote, ref }) => {
      const cut = cutInLine(await readLineText(ref), quote, ref);
      if (!cut) {
        throw new Error(`Not done: those words are not in ${ref}.`);
      }
      return cut;
    })
  );
  const days = [
    ...new Set(named.flatMap((n) => (n.day ? [n.day] : []))),
  ].sort();
  // His instructions and thread entries go alone: neither is a record anything rests on, so none cascades (`citedOf`,
  // `matter-events.ts`).
  const rules = new Set(
    named.flatMap((n) => (isAloneOf(n.kind) ? [n.id] : []))
  );
  const asked = new Set(
    [...ask.refs, ...cuts.map((c) => c.ref)].filter((r) => !rules.has(r))
  );
  // The layers the cascade is worked out over: the days' units, every fact (the ones he names or whose unit he does, it
  // picks), the matters' steps, the cards' subjects and his open to-do items. Interior messages and turns resolve to
  // their unit by deterministic unit id (or frozen chapter span) even though stored `Unit.refs` keeps only endpoints.
  // A quoted message reaches reaction units on later days, including units not yet indexed.
  const quoted = days[0]
    ? readUnitDays(readUnitQuoteDaysIndexed([...asked])).filter((u) =>
        u.quotes?.some((r) => asked.has(sourceRefOf(u.source, r)))
      )
    : [];
  const units = [
    ...new Map(
      [...readUnitDays(days), ...quoted].map((u) => [u.id, u])
    ).values(),
  ];
  days.push(
    ...new Set(quoted.map((u) => u.date).filter((d) => !days.includes(d)))
  );
  days.sort();
  const extraUnitRefs = extraUnitRefsOf(resolved, units);
  const observations = readObservationsForRefs({
    ids: [...asked],
    sourceRefs: [...asked],
    unitIds: units.map((u) => u.id),
  });
  const matters = readUnmergedMattersIndexed().map((m) => {
    const sources = sourcesOfMatter(m);
    const refs = [
      ...m.steps.flatMap((s) => (s.refs[0] ? [s.refs[0].ref] : [s.id])),
      ...sources.flatMap((r) => [r.ref, sourceRefOf(r.channel, r.ref)]),
      ...(m.closed?.refs ?? m.closingRefs ?? []).map((r) => r.ref),
      ...(m.rejectedClosures ?? []),
    ].filter((r): r is string => Boolean(r));
    return { id: m.id, steps: [...new Set(refs)] };
  });
  const cardRefs = [...asked, ...observations.map((o) => o.id)];
  const prefix = backendPrefix();
  const layers: DeletionLayers = {
    cards: [
      ...readAgentQuestionsForRefs(cardRefs, clock(), { withTyped: true }),
    ].map((d) => ({
      id: d.id,
      refs: lifeRefsOf(d.context ?? ""),
      ...(d.subject === undefined ? {} : { subject: d.subject }),
    })),
    matters,
    observations: observations.map((o) => ({
      id: o.id,
      source: sourceRefOf(o.source?.channel, o.source?.ref ?? ""),
      unit: o.unit,
    })),
    shown: [],
    // Only this install's list app's items: his list may be asked to remove only those.
    todoItems: prefix
      ? openTodoItemsOf(readLedgerForTodoPrefix(prefix), prefix).map(
          (it) => it.key
        )
      : [],
    units: units.map((u) => ({
      id: u.id,
      quotes: u.quotes?.map((r) => sourceRefOf(u.source, r)),
      refs: [
        ...u.refs.map((r) => sourceRefOf(u.source, r)),
        ...(extraUnitRefs.get(u.id) ?? []),
      ],
    })),
  };
  // The derived reads are settled over the units it reaches, in a second pass: those are the only ones whose words go.
  const first = dependentsOf([...asked], layers);
  const shown = await readShownDerivedOf(
    units.filter((u) => first.units.includes(u.id)),
    host.addOnShownDerivedOf
  );
  const reaches = dependentsOf([...asked], {
    ...layers,
    shown: [...shown, ...(await readShownSituations())],
  });
  // The copies of his words outside memory: the ones holding the words he deletes (a cut's, a message's or a turn's
  // whole), or citing what goes or what it reaches.
  const whole = await Promise.all(
    named
      .filter((n) => n.kind === "message" || n.kind === "turn")
      .map((n) => readLineText(n.id).catch(() => ""))
  );
  const holds = copyMatchOf(
    [...ask.cuts.map((c) => c.quote), ...whole.filter((w) => w !== "")],
    [
      ...named.flatMap((n) => (rules.has(n.id) ? [] : [n.id])),
      ...reaches.cards,
      ...reaches.facts,
      ...reaches.matters,
      ...reaches.units,
    ]
  );
  // Events holding deleted words or a reached fact's quote go by id.
  const gone = new Set(
    [...asked, ...reaches.facts, ...reaches.units].map(refKeyOf)
  );
  const holdsWords = copyMatchOf(
    [
      ...ask.cuts.map((c) => c.quote),
      ...whole.filter((w) => w !== ""),
      ...observations.flatMap((o) => (gone.has(o.id) ? [o.quote] : [])),
    ],
    []
  );
  const isReached = (ref: string) => gone.has(refKeyOf(ref));
  // A matter event goes alone, never its whole matter (unless it is its opening).
  const matterEvents = matterEventsReachedOf(isReached, holdsWords);
  const copies: DeletionCopy[] = [
    ...thread.holding(holds),
    ...instructionsHolding(holds).map((id) => ({
      id,
      kind: "instruction" as const,
    })),
  ];
  return {
    // The thread entries stay out of the digest: an answer to the preview quoting the words is a new match at confirm.
    confirm: deletionDigestOf({
      copies: copies.filter((c) => c.kind === "instruction"),
      cuts,
      matters: matterEvents,
      named,
      reaches: {
        cards: reaches.cards,
        todoItems: reaches.todoItems,
        units: reaches.units,
      },
      withSources: ask.withSources,
    }),
    copies,
    cuts,
    days,
    matterEvents,
    named,
    // A chapter unit is never read again (.claude/rules/memory.md): its hash in `oldHashes` would hide every fact of it for good.
    oldHashes: units
      .filter((u) => !isFrozen(u) && reaches.units.includes(u.id))
      .map((u) => u.hash),
    reaches,
    withSources: ask.withSources,
  };
}

/** A plan as a caller reads it: what it names and reaches, with the digest to repeat, and nothing written. */
const previewOf = (plan: DeletionPlan) => ({
  askAgain:
    "nothing is deleted yet: repeat the same call with `confirm` to write it",
  confirm: plan.confirm,
  copies: plan.copies,
  cuts: plan.cuts.map((c) => ({ from: c.from, ref: c.ref, to: c.to })),
  days: plan.days,
  matterEvents: plan.matterEvents,
  reaches: plan.reaches,
  refs: plan.named,
  withSources: plan.withSources,
});

/** One confirmed deletion append at a time across processes, separate from `.nightly.lock`. */
const confirming = oneAtATimeAcross(
  join(LIFE_STATE_DIR, "deletion-confirm.lock"),
  20
);

/** Whether `corrections` already holds a `deleted` line covering every ref, cut, and `withSources` of this write. */
function findAlreadyDeleted(
  refs: readonly string[],
  cuts: readonly Cut[],
  withSources: boolean,
  corrections: readonly Correction[]
) {
  const wantRefs = new Set(refs.map(refKeyOf));
  const wantCuts = new Set(
    cuts.map((c) => `${refKeyOf(c.ref)}|${c.from}|${c.to}|${c.digest}`)
  );
  return corrections.findLast((c) => {
    if (c.kind !== "deleted" || (withSources && !c.withSources)) {
      return false;
    }
    const hasRefs = new Set(c.refs.map(refKeyOf));
    const hasCuts = new Set(
      c.cuts.map((x) => `${refKeyOf(x.ref)}|${x.from}|${x.to}|${x.digest}`)
    );
    return (
      [...wantRefs].every((r) => hasRefs.has(r)) &&
      [...wantCuts].every((k) => hasCuts.has(k))
    );
  });
}

interface RebuildOutcome {
  publishError?: string;
  published: string[];
  reindexError?: string;
  reindexed: boolean;
}

/** The days a deletion touched read again and the index rebuilt, under memory's lock. `null`: another run held it. */
async function readDaysAgain(
  days: readonly string[]
): Promise<RebuildOutcome | null> {
  return await locked(async () => {
    const published: string[] = [];
    let publishError: string | undefined;
    try {
      const runs: { from: string; to: string }[] = [];
      for (const day of [...new Set(days)].sort()) {
        const last = runs.at(-1);
        if (last && daysBefore(day, 1) === last.to) {
          last.to = day;
        } else {
          runs.push({ from: day, to: day });
        }
      }
      if (runs.length > 0) {
        const people = await readPeople();
        await runs.reduce(async (previous, run) => {
          await previous;
          await publishUnits(await gather(run, people));
          published.push(
            ...days.filter((day) => day >= run.from && day <= run.to)
          );
        }, Promise.resolve());
      }
    } catch (e) {
      // The deletion stands: a day that could not be read again is the next night's.
      const err = errorOf(e);
      log("run.error", { ...err, step: "delete.publish" });
      publishError = `publish failed: ${err.error ?? (e as Error).message}`;
    }
    let reindexed = false;
    let reindexError: string | undefined;
    try {
      await reindex();
      reindexed = true;
    } catch (e) {
      const err = errorOf(e);
      log("run.error", { ...err, step: "delete.index" });
      reindexError = `reindex failed: ${err.error ?? (e as Error).message}`;
    }
    return { publishError, published, reindexError, reindexed };
  });
}

/**
 * His refs deleted: the preview, or, with its `confirm`, the one write: the record (refs, the instruction lines holding
 * the words, cuts' places and digests, the units' hashes before it, `withSources`), the open cards it reaches withdrawn,
 * then its days read again and the index rebuilt. Anything but the preview's exact set is previewed again, never
 * written. The thread entries it reaches (found by the host's `thread.holding`) go in the record too.
 */
export async function deleteFromMemory(ask: unknown, host: DeletionHostReads) {
  const request = DeletionRequest.parse(ask);
  const plan = await planDeletion(request, host);
  if (request.confirm !== plan.confirm) {
    return previewOf(plan);
  }
  if (request.refs.length + request.cuts.length === 0) {
    throw new Error(
      "Not done: `about` only previews what it finds: name the refs it shows, or the words to cut."
    );
  }
  const refsToWrite = [
    ...request.refs,
    ...plan.copies.map((c) => c.id),
    ...plan.matterEvents,
  ];
  const { deleted, withdrawn } = await confirming(async () => {
    const existing = findAlreadyDeleted(
      refsToWrite,
      plan.cuts,
      plan.withSources,
      readCorrections()
    );
    // What goes whole is what he named: a cut's ref keeps its line, with only its own words blanked.
    const written =
      existing ??
      (await recordCorrection({
        at: clock().toISOString(),
        cuts: plan.cuts,
        kind: "deleted",
        oldHashes: plan.oldHashes,
        // An instruction line or a thread entry holding the words goes whole, applied at read (`instructionsFor`,
        // `readThread`); the desk blanks the entry on its tick, and the instructions' file is never rewritten.
        refs: refsToWrite,
        // His words could quote what he deleted: the record keeps their digest, never them.
        said: digest("sha256", request.said, 16),
        schemaVersion: 1,
        shown: plan.reaches.shown,
        withSources: plan.withSources,
      }));
    return {
      deleted: written,
      withdrawn: withdrawDeletedDecisions(plan.reaches.cards),
    };
  });
  // His instructions and thread entries are in no day and no index: deleting only them reads nothing again.
  const rebuild: RebuildOutcome | null = plan.named.every((n) =>
    isAloneOf(n.kind)
  )
    ? { published: [], reindexed: false }
    : await readDaysAgain(plan.days);
  const rebuildError =
    rebuild === null
      ? "memory lock held; rebuild deferred"
      : [rebuild.publishError, rebuild.reindexError]
          .filter((s): s is string => Boolean(s))
          .join("; ") || undefined;
  log("memory.deleted", {
    days: plan.days.length,
    decisions: withdrawn.length,
    refs: request.refs.length,
    reindexed: rebuild?.reindexed ?? false,
  });
  return {
    at: deleted.at,
    days: plan.days,
    published: rebuild?.published ?? [],
    ...(rebuildError ? { rebuildError } : {}),
    refs: request.refs,
    reindexed: rebuild?.reindexed ?? false,
    // His list's own: the host layer removes them (`deleteFromMemoryAndTodoItems`).
    todoItems: plan.reaches.todoItems,
    withdrawn,
  };
}
