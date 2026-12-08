import { join } from "node:path";
import { z } from "zod";
import { clock } from "../core/clock";
import { filesIn } from "../core/files";
import { digest } from "../core/hash";
import { oneAtATimeAcross } from "../core/lock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { LIFE_STATE_DIR } from "../core/paths";
import type { Correction, Cut } from "../records/observation";
import type { Unit } from "../records/unit";
import { openTodoItemKeysOf } from "../todo-list/todo-items-from-ledger";
import {
  agentQuestionsNow,
  withdrawDeletedDecisions,
} from "./decisions/agent-questions";
import {
  cutOf,
  type DeletionLayers,
  type Dependents,
  deletionDigestOf,
  dependentsOf,
  type HoldsDeleted,
  isDeleted,
  isGone,
  NO_DELETIONS,
  refKeyOf,
  shownKeyOf,
  sourceRefOf,
} from "./deletions";
import { findMessage, findTurn } from "./find-refs";
import { gather } from "./gather";
import { reindex } from "./index-writer";
import { instructionsHolding } from "./instructions";
import { matterEventsReachedOf } from "./matters/matter-events";
import { readMatterByIdIndexed } from "./matters/matter-index";
import {
  keptMatterVersionsOf,
  matterDeletionLayers,
  matterShownLayers,
  readMattersNow,
} from "./matters/matter-store";
import {
  deletionsNow,
  HISTORIES,
  PERSONAS,
  readCorrections,
  readEpisodes,
  readIndex,
  readLedger,
  readObservations,
  readUnit,
  readUnitsOf,
  recordCorrection,
  SITUATIONS,
} from "./memory-files";
import { locked } from "./memory-lock";
import { readFiles } from "./message-files";
import { locate } from "./quote-check";
import { deletionRefusalOf, lifeRefsOf, parseRef } from "./refs";
import { search } from "./search";
import { readShownSituations } from "./situation-parts";
import { dayUnitId, voiceUnitId } from "./unit-ids";
import { publishUnits } from "./unit-writer";
import { clip, isFrozen } from "./units";
import { readPeople } from "./who";
import { transcripts } from "./words";
import { localDate } from "./zones";

// A deletion's door (docs/glossary.md, "deletion"): what he would lose, as a preview he reads first, then the one write
// of it, which also reads the days it touched again. Nothing of the words goes in the record: a cut keeps its places and
// the digest of what was there. Read by the connector's `delete_from_memory`, the main session's door and the CLI.

/** One named ref as the preview shows it: what it is, one short line of it, and the day its words sat on. */
export interface DeletionNamed {
  day: string | null;
  id: string;
  kind: string;
  line: string;
}

/** A copy of his words a deletion blanks (a thread entry, an instruction line): its id and kind, never its words. */
export interface DeletionCopy {
  id: string;
  kind: "instruction" | "quiet line" | "thread entry";
}

/** The thread's finder, which memory cannot read (the desk's store): the entries `holds` names. Given by the host's door. */
export type ThreadEntriesHolding = (holds: HoldsDeleted) => DeletionCopy[];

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
  /** The matter versions it reaches that read on without what it drops (`keptMatterVersionsOf`); the rest are hidden. */
  keptMatterVersions: { dropped: string[]; key: string }[];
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
        "What goes whole: a unit_…, an obs_…, an ep_…, a msg:<source>|<id>, a turn, a file:…, a matter, a card"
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

interface ResolvedTarget {
  conversation?: string;
  named: DeletionNamed;
  turnAt?: string;
  unit?: string;
}

/** A turn as a deletion names it, its day and conversation-day unit from the store: refused unless still present. */
async function resolvedTurn(
  id: string,
  t: { jobId: string; turnIndex: number }
): Promise<ResolvedTarget> {
  const found = await findTurn(id, t);
  if (!found.found) {
    throw new Error(`Not done: ${found.why}.`);
  }
  const turnAt = id.slice(id.indexOf("@") + 1);
  const day = localDate(turnAt);
  return {
    conversation: found.place.conversation,
    named: {
      day,
      id,
      kind: "turn",
      line: clip(id, 120),
    },
    turnAt,
    unit: voiceUnitId(found.place.conversation, day),
  };
}

/** Resolves an observation by id from the index (falling back to observations files), refusing deleted ones. */
async function resolvedObservation(id: string): Promise<ResolvedTarget> {
  const indexed = readIndex((db) =>
    db
      .query<
        {
          channel: string;
          date: string;
          ref: string;
          text: string;
          unit: string;
        },
        [string]
      >("select date, text, channel, ref, unit from observations where id = ?")
      .get(id)
  );
  const fromFile = indexed
    ? undefined
    : (await readObservations()).find((x) => x.id === id);
  const o =
    indexed ??
    (fromFile && {
      channel: fromFile.source?.channel,
      date: fromFile.date,
      ref: fromFile.source?.ref ?? "",
      text: fromFile.text,
      unit: fromFile.unit,
    });
  if (
    !o ||
    isDeleted(
      { channel: o.channel, id, ref: o.ref, unit: o.unit },
      deletionsNow()
    )
  ) {
    throw new Error(`Not done: no observation ${id}.`);
  }
  return {
    named: { day: o.date, id, kind: "observation", line: clip(o.text, 120) },
    unit: o.unit,
  };
}

/** A ref's kind, short line, day, and resolved unit id when known. Throws when it is not there. */
async function resolvedTargetOf(id: string): Promise<ResolvedTarget> {
  const refusal = deletionRefusalOf(id);
  if (refusal) {
    throw new Error(`Not done: ${refusal}.`);
  }
  const ref = parseRef(id);
  if ("error" in ref) {
    throw new Error(`Not done: ${ref.error}.`);
  }
  const named = (
    kind: string,
    line: string,
    day: string | null = null,
    unit?: string
  ): ResolvedTarget => ({
    named: {
      day,
      id,
      kind,
      line: clip(line, 120),
    },
    unit,
  });
  switch (ref.kind) {
    case "unit": {
      const unit = await readUnit(id);
      if (!unit) {
        throw new Error(`Not done: no unit ${id}.`);
      }
      return named(
        "unit",
        `${unit.source}: ${unit.title}`,
        localDate(unit.start),
        id
      );
    }
    case "observation":
      return await resolvedObservation(id);
    case "episode": {
      const line = (await readEpisodes()).find((l) => l.id === id);
      if (!line) {
        throw new Error(`Not done: no episode ${id}.`);
      }
      return named("episode", line.day, line.day.slice(0, 10));
    }
    case "message": {
      const found = findMessage(ref);
      if (!found.found) {
        throw new Error(`Not done: ${found.why}.`);
      }
      return named(
        "message",
        found.event.text,
        localDate(found.event.at),
        dayUnitId(found.event)
      );
    }
    case "turn":
      return await resolvedTurn(id, ref);
    case "file": {
      const file = readFiles().get(ref.file);
      if (!file) {
        throw new Error(`Not done: no file ${ref.file}.`);
      }
      return named("file", file.description ?? file.text ?? ref.file);
    }
    case "matter":
      return named("matter", matterTitleOf(id));
    case "decision": {
      const card = agentQuestionsNow(clock(), { withTyped: true }).find(
        (d) => d.id === id
      );
      if (!card) {
        throw new Error(`Not done: no decision ${id}.`);
      }
      return named("decision", card.title);
    }
    default:
      throw new Error(
        `Not done: a deletion names no ${ref.kind}: its units, its messages or its turns instead.`
      );
  }
}

/** Matter `id`'s title as its readers read it (`readMattersNow`), else its goal in the log (a merged one). */
function matterTitleOf(id: string) {
  const title =
    readMattersNow().find((m) => m.id === id)?.title ??
    readMatterByIdIndexed(id)?.goal;
  if (title === undefined) {
    throw new Error(`Not done: no matter ${id}.`);
  }
  return title;
}

/** A line's own words, for the cuts on it: a message's text, a turn's words, as the reads give them. */
async function textOf(ref: string): Promise<string> {
  const parsed = parseRef(ref);
  if (!("error" in parsed) && parsed.kind === "message") {
    const found = findMessage(parsed);
    if (found.found) {
      return found.event.text;
    }
    throw new Error(`Not done: ${found.why}.`);
  }
  if (!("error" in parsed) && parsed.kind === "turn") {
    const lines = await transcripts([{ jobId: parsed.jobId }]);
    const line = lines.get(parsed.jobId)?.[parsed.turnIndex];
    if (line) {
      return line.text;
    }
    throw new Error(`Not done: the voice server has no turn ${parsed.id}.`);
  }
  throw new Error(
    `Not done: a cut names a message (msg:<source>|<id>) or a turn, never ${ref}.`
  );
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

/** The refs a search for `about` names, from its own lines' ids (each line opens with one): the preview's only answer to it. */
export async function refsAbout(about: string) {
  const found = await search(about);
  return found.split("\n").flatMap((line) => {
    const id = LINE_ID.exec(line)?.[1];
    const ref = id === undefined ? { error: "" } : parseRef(id);
    return id !== undefined && !("error" in ref) && DELETABLE.has(ref.kind)
      ? [id]
      : [];
  });
}

/** The refs of the derived reads that exist now, one folder's files: `person:<id>` each. */
const readRefsInFolder = async (dir: string) =>
  new Set(
    (await filesIn(dir, ".json")).map(
      (f) => `person:${f.slice(0, -".json".length)}`
    )
  );

/**
 * The derived reads the words of `units` could have been shown: a persona, a history's month and a situation of each
 * person the unit holds (`Unit.people`), which is who they read it for. The derived reads store no list of the units they
 * read, so this is who a unit could have reached, never what one was handed: hiding one too many costs a redo, hiding one
 * too few shows words he deleted.
 */
async function readShownDerivedOf(units: readonly Unit[]) {
  const [personas, histories, situations] = await Promise.all([
    readRefsInFolder(PERSONAS),
    readRefsInFolder(HISTORIES),
    readRefsInFolder(SITUATIONS),
  ]);
  const shown = new Map<string, string[]>();
  const add = (key: string, unit: string) =>
    shown.set(key, [...new Set([...(shown.get(key) ?? []), unit])]);
  for (const u of units) {
    for (const ref of u.people) {
      if (personas.has(ref)) {
        add(shownKeyOf.persona(ref), u.id);
      }
      if (histories.has(ref)) {
        add(shownKeyOf.history(ref, u.date.slice(0, 7)), u.id);
      }
      if (situations.has(ref)) {
        add(shownKeyOf.situation(ref), u.id);
      }
    }
  }
  return [...shown]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, held]) => ({ id, units: held }));
}

/** Maps resolved interior messages and turns to their unit id (and matching frozen voice chapters). */
function extraUnitRefsOf(
  resolved: readonly ResolvedTarget[],
  units: readonly Unit[]
) {
  const extra = new Map<string, string[]>();
  const add = (unitId: string, refId: string) =>
    extra.set(unitId, [...(extra.get(unitId) ?? []), refId]);
  const frozen = units.filter(isFrozen);
  for (const r of resolved) {
    if (
      (r.named.kind === "message" || r.named.kind === "turn") &&
      r.unit !== undefined
    ) {
      add(r.unit, r.named.id);
    }
    if (r.named.kind === "turn" && r.conversation && r.turnAt) {
      for (const u of frozen) {
        if (
          u.key === r.conversation &&
          u.start <= r.turnAt &&
          r.turnAt <= u.end
        ) {
          add(u.id, r.named.id);
        }
      }
    }
  }
  return extra;
}

/** What a deletion would reach: its refs read, its cuts made, the stored layers holding them, the days to read again. */
export async function planDeletion(
  ask: DeletionRequest,
  threadEntriesHolding: ThreadEntriesHolding = () => []
): Promise<DeletionPlan> {
  const problem = deletionProblemOf(ask);
  if (problem) {
    throw new Error(`Not done: ${problem}.`);
  }
  const wanted = [
    ...new Set([...ask.refs, ...ask.cuts.map((c) => c.ref)]),
    ...(ask.about ? await refsAbout(ask.about) : []),
  ];
  const resolved = await Promise.all(wanted.map(resolvedTargetOf));
  const named = resolved.map((r) => r.named);
  const cuts = await Promise.all(
    ask.cuts.map(async ({ quote, ref }) => {
      const cut = cutInLine(await textOf(ref), quote, ref);
      if (!cut) {
        throw new Error(`Not done: those words are not in ${ref}.`);
      }
      return cut;
    })
  );
  const days = [
    ...new Set(named.flatMap((n) => (n.day ? [n.day] : []))),
  ].sort();
  const asked = new Set([...ask.refs, ...cuts.map((c) => c.ref)]);
  // The layers the cascade is worked out over: the days' units, every fact (the ones he names or whose unit he does, it
  // picks), the matters' steps, the cards' subjects and his open to-do items. Interior messages and turns resolve to
  // their unit by deterministic unit id (or frozen chapter span) even though stored `Unit.refs` keeps only endpoints.
  const units = readUnitsOf(days);
  const extraUnitRefs = extraUnitRefsOf(resolved, units);
  const observations = await readObservations();
  const matterLayers = new Map(
    matterDeletionLayers().map((m) => [m.id, m.steps])
  );
  const layers: DeletionLayers = {
    cards: [...agentQuestionsNow(clock(), { withTyped: true })].map((d) => ({
      id: d.id,
      refs: lifeRefsOf(d.context ?? ""),
      ...(d.subject === undefined ? {} : { subject: d.subject }),
    })),
    matters: [...matterLayers].map(([id, steps]) => ({ id, steps })),
    observations: observations.map((o) => ({
      id: o.id,
      source: sourceRefOf(o.source?.channel, o.source?.ref ?? ""),
      unit: o.unit,
    })),
    shown: [],
    todoItems: openTodoItemKeysOf(await readLedger()),
    units: units.map((u) => ({
      id: u.id,
      refs: [
        ...u.refs.map((r) => sourceRefOf(u.source, r)),
        ...(extraUnitRefs.get(u.id) ?? []),
      ],
    })),
  };
  // The derived reads are settled over the units it reaches, in a second pass: those are the only ones whose words go.
  const first = dependentsOf([...asked], layers);
  const shown = await readShownDerivedOf(
    units.filter((u) => first.units.includes(u.id))
  );
  const reaches = dependentsOf([...asked], {
    ...layers,
    shown: [...shown, ...(await readShownSituations()), ...matterShownLayers()],
  });
  // The copies of his words outside memory: the ones holding the words he deletes (a cut's, a message's or a turn's
  // whole), or citing what goes or what it reaches.
  const whole = await Promise.all(
    named
      .filter((n) => n.kind === "message" || n.kind === "turn")
      .map((n) => textOf(n.id).catch(() => ""))
  );
  const holds = copyMatchOf(
    [...ask.cuts.map((c) => c.quote), ...whole.filter((w) => w !== "")],
    [
      ...named.map((n) => n.id),
      ...reaches.cards,
      ...reaches.facts,
      ...reaches.matters,
      ...reaches.units,
    ]
  );
  // A matter version reads on without what goes, unless its own words hold the deleted words or a fact's quote of them.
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
  const kept = keptMatterVersionsOf(reaches.shown, holdsWords, isReached);
  // A matter event goes alone, never its whole matter (unless it is its opening).
  const matterEvents = matterEventsReachedOf(isReached, holdsWords);
  const keptKeys = new Set(kept.map((k) => k.key));
  const copies: DeletionCopy[] = [
    ...threadEntriesHolding(holds),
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
      matters: [
        ...kept.map((k) => `${k.key}>${k.dropped.toSorted().join(",")}`),
        ...reaches.shown.filter(
          (k) => k.startsWith("matter:") && !keptKeys.has(k)
        ),
        ...matterEvents,
      ],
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
    keptMatterVersions: kept,
    matterEvents,
    named,
    // A chapter unit is never read again (.claude/rules/memory.md): its hash in `oldHashes` would hide every fact of it for good.
    oldHashes: units
      .filter((u) => !isFrozen(u) && reaches.units.includes(u.id))
      .map((u) => u.hash),
    reaches: {
      ...reaches,
      shown: reaches.shown.filter((k) => !keptKeys.has(k)),
    },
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
  keptMatters: plan.keptMatterVersions.map((k) => k.key),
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
    let published: string[] = [];
    let publishError: string | undefined;
    try {
      if (days.length > 0) {
        await publishUnits(
          await gather(
            { from: days[0] as string, to: days.at(-1) as string },
            await readPeople()
          )
        );
        published = [...days];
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
 * written. The thread entries it reaches (found by the host's `threadEntriesHolding`) go in the record too.
 */
export async function deleteFromMemory(
  ask: unknown,
  threadEntriesHolding?: ThreadEntriesHolding
) {
  const request = DeletionRequest.parse(ask);
  const plan = await planDeletion(request, threadEntriesHolding);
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
        keptMatterVersions:
          plan.keptMatterVersions.length > 0
            ? plan.keptMatterVersions
            : undefined,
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
  const rebuild = await readDaysAgain(plan.days);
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
