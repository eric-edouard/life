import { join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { clock, daysBefore } from "../core/clock";
import { filesIn } from "../core/files";
import { digest } from "../core/hash";
import { oneAtATimeAcross } from "../core/lock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { LIFE_STATE_DIR } from "../core/paths";
import { isPathInAppMachineDir, isPathInAppState } from "../core/platform";
import { withReadOnlyDb } from "../core/sqlite";
import type { Correction, Cut } from "../records/correction";
import type { MatterEvent } from "../records/matter-event";
import { sourcesOfMatter } from "../records/matter-event";
import type { Unit } from "../records/unit";
import { backendPrefix } from "../todo-list/backend";
import { openTodoItemsOf } from "../todo-list/todo-items-from-ledger";
import { readStylesHolding } from "./communication-styles/communication-style-read";
import { styleTargetOfChat } from "./communication-styles/style-targets";
import { readCorrections } from "./corrections/corrections";
import type {
  Dependents,
  DeletionLayers,
  HoldsDeleted,
} from "./corrections/deletions";
import {
  cutOf,
  deletionDigestOf,
  deletionsOf,
  dependentsOf,
  isGone,
  NO_DELETIONS,
  refKeyOf,
  shownKeyOf,
  sourceRefOf,
} from "./corrections/deletions";
import {
  recordCorrection,
  recordCorrections,
} from "./corrections/record-corrections";
import type { ResolvedTarget } from "./deletion-targets";
import { extraUnitRefsOf, readResolvedTarget } from "./deletion-targets";
import { loadTruth, OWNER } from "./identity/read-truth";
import {
  readEpisodeLinesForUnits,
  readObservationsForRefs,
} from "./index/memory-reads";
import { readUnitQuoteDaysIndexed } from "./index/memory-store";
import {
  entriesOfAsks,
  readLedgerAsksByIds,
  readLedgerForTodoPrefix,
} from "./ledger/ledger-store";
import { instructionsNow } from "./matters/instructions";
import { matterEventsReachedOf } from "./matters/matter-events";
import {
  readMergedInto,
  readUnmergedMatters,
} from "./matters/matter-index-reads";
import { withdrawRequestsForDeletedSources } from "./needs-owner/submit-owner-request";
import {
  cardLinesOf,
  cardsReachedOf,
} from "./owner-requests/cards-reached-by-deletion";
import { inOwnerRequestsTurn } from "./owner-requests/owner-requests-lock";
import { agentQuestionsNow } from "./owner-requests/submitted-requests";
import { readShownSituations } from "./pages/situation-parts";
import { pagedNow } from "./people/closeness";
import { readPeople } from "./people/read-people";
import { chatRefOf, parseThreadEntryRef } from "./refs/refs";
import { reindex } from "./search/index-writer";
import { commitMemory } from "./store/commit-memory";
import { locked, memoryLockPath } from "./store/memory-lock";
import { SITUATIONS } from "./store/memory-paths";
import { localDate } from "./time/zone-store";
import { contiguousDayWindows } from "./time/zone-time";
import { PERIOD_CURSORS, readChatPersonsEver } from "./units/changed-periods";
import type { VoiceArchiveSeqState } from "./units/computer-twin-deletions-read";
import {
  correctionsFileOf,
  findMissingPendantTwinRefs,
  readVoiceDeletionsIn,
} from "./units/computer-twin-deletions-read";
import { gather, readVoiceHashes } from "./units/gather";
import { holdsWholeWords, locate } from "./units/quote-check";
import { readUnitDays } from "./units/read-units";
import { isDirect, isWithPeople, kindOf } from "./units/sources";
import { isSavedLineRef } from "./units/told-life";
import { unitNow } from "./units/unit-now";
import { publishUnits } from "./units/unit-writer";
import { conversationKeyOf, isFrozen } from "./units/units";

// A deletion's door (docs/glossary.md, "deletion"): what he would lose, as a preview he reads first, then the one write
// of it, which also reads the days it touched again. Nothing of the words goes in the record: a cut keeps its places and
// the digest of what was there. Read by the connector's `delete_from_memory`, the main session's door and the CLI.

/** A copy of his words a deletion blanks (a thread entry, an instruction line): its id and kind, never its words. */
export interface DeletionCopy {
  id: string;
  kind: "instruction" | "quiet line" | "reminder" | "thread entry";
}

/**
 * The thread's reads, which memory cannot make (the agent service's store), given by the host's door: the entries holding what
 * goes (`holding`), and the words of one entry he still sees (`entryWords`), none when it is not there.
 */
export interface DeletionThreadReads {
  handedEntries?: Parameters<typeof entriesOfAsks>[1];
  entryWords: (entry: number) => string | undefined;
  holding: (holds: HoldsDeleted) => DeletionCopy[];
  reminderWords: (id: string) => string | undefined;
  /** Whether he said aloud the ask that saved line `ref`, and its own words hold `words`: a recording holds them too. */
  saidAloud: (ref: string, words: string) => boolean;
}
const NO_THREAD: DeletionThreadReads = {
  entryWords: () => undefined,
  holding: () => [],
  reminderWords: () => undefined,
  saidAloud: () => false,
};

/** Add-on derived reads that `units` could have been shown; required so deletions hide off add-ons' files too. */
export type ShownDerivedReader = (
  units: readonly Unit[]
) => Promise<{ id: string; units: string[] }[]>;

/** Host-layer reads memory cannot make itself (personal add-on derived files, agent service thread). */
export interface DeletionHostReads {
  addOnShownDerivedOf: ShownDerivedReader;
  /** His phone's app asks: the one caller that may remove a line he told Life. Never a field of the request, which callers fill in. */
  mayRemoveSavedLine?: boolean;
  /** Checked on the full planned refs (including cascading instruction lines) before preview or write. */
  onPlanned?: (refs: readonly string[]) => void;
  thread?: DeletionThreadReads;
}

/** The ids of the instructions in force whose words (`said`, `text`, `scope`, `understood`) hold what a deletion removes: the door's preview. */
const instructionsHolding = (holds: HoldsDeleted) =>
  instructionsNow().flatMap((i) =>
    holds([i.said, i.text, i.scope, i.understood ?? ""], []) ? [i.id] : []
  );

/** What goes alone when named, its own copy and nothing it rests on: his instruction line, his reminder, his entry on the thread, his screen's words. */
const isAloneOf = (kind: string) =>
  kind === "instruction" ||
  kind === "reminder" ||
  kind === "thread entry" ||
  kind === "screen words";

/** `HoldsDeleted` for `words` (the deleted words, found by `isIn`) and `refs` (the deleted refs, a turn however it is spelled). Pure. */
export function copyMatchOf(
  words: readonly string[],
  refs: readonly string[],
  isIn = (text: string, w: string) => locate(w, [text]) !== null
): HoldsDeleted {
  const gone = { ...NO_DELETIONS, refs: new Set(refs.map(refKeyOf)) };
  return (texts, cited) =>
    cited.some((r) => isGone(r, gone)) ||
    texts.some((t) => t !== null && t !== "" && words.some((w) => isIn(t, w)));
}

export const DeletionRequest = z
  .object({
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
        "Words to blank inside one line (a `msg:…` message, a `…@…` turn or one `screen-words:<number>`), by a quote of them"
      ),
    refs: z
      .array(z.string().min(1).max(400))
      .max(200)
      .default([])
      .describe(
        "What goes whole: a unit_…, an obs_…, an ep_…, a msg:<source>|<id>, a turn, a file:…, a matter, a card, a matching quiet:… or mev_… from retained, an instruction (ins_…), words seen on {{owner}}'s screen (one hit screen-words:<number>, a time span screen-words:<from>/<to>, or one app's screen-words:<from>/<to>/<app's bundle id>, instants with their offset, `to` not in the future), one of {{owner}}'s reminders (rem_…: it stops too), one of {{owner}}'s asks on the Life thread (thread:<id>: with the reminder it set; that entry and its files alone; a spoken ask's recording stays in memory)"
      ),
    said: z.string().trim().min(1).max(8000),
  })
  .strict();
export type DeletionRequest = z.infer<typeof DeletionRequest>;

export function deletionProblemOf(
  ask: DeletionRequest,
  mayRemoveSavedLine = false
) {
  if (!ask.refs.length && !ask.cuts.length) {
    return "a deletion names refs or cuts";
  }
  if ([...ask.refs, ...ask.cuts.map((c) => c.ref)].some(isSavedLineRef)) {
    if (!mayRemoveSavedLine) {
      return "a line he told Life is removed in the iPhone app only";
    }
    if (ask.refs.length !== 1 || ask.cuts.length > 0) {
      return "a line he told Life is removed alone and whole";
    }
  }
  const whole = new Set(ask.refs.map(refKeyOf));
  return ask.cuts.some((c) => whole.has(refKeyOf(c.ref)))
    ? "a target cannot be both whole and partial"
    : null;
}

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

/**
 * Reads each folder's `*.json` files as `person:<id>` refs and maps every matching `(unit, person)` through `keysOf`
 * into sorted `{ id, units }` rows. Shared by `SITUATIONS` here and `personal/personal-add-ons.ts` (`PERSONAS`, `HISTORIES`).
 */
export async function collectShownDerived(
  units: readonly Unit[],
  folders: readonly {
    dir: string;
    keysOf: (ref: string, unit: Unit) => readonly string[];
  }[]
) {
  const sets = await Promise.all(
    folders.map(async ({ dir, keysOf }) => ({
      keysOf,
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
      for (const { keysOf, refs } of sets) {
        if (refs.has(ref)) {
          for (const key of keysOf(ref, u)) {
            add(key, u.id);
          }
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
 * derived reads (`addOnShownDerivedOf`) exist on disk, even if that add-on is currently off, and each communication style. A page or a story can hold
 * words of units no situation lists (`readShownSituations`), so this is who a unit could have reached: hiding one too many costs a redo, hiding one
 * too few shows words he deleted.
 */
async function readShownDerived(
  units: readonly Unit[],
  addOnShownDerivedOf: ShownDerivedReader
) {
  const [situations, addOnShown, styles] = await Promise.all([
    collectShownDerived(units, [
      { dir: SITUATIONS, keysOf: (ref) => [shownKeyOf.situation(ref)] },
    ]),
    addOnShownDerivedOf(units),
    readStylesHolding(units),
  ]);
  return [...[...situations, ...addOnShown].map((s) => s.id), ...styles].sort(
    (a, b) => a.localeCompare(b)
  );
}

/**
 * `units` with everyone whose stored text their words could be in: who each names, as they are now (`unitNow`: a stored
 * unit names its people as its source does), and who its 1:1 chat or thread is or was with, which a day only he wrote
 * doesn't say. A chat the makers have not read yet could be anyone's with a page: hiding one too many costs its calls, one too
 * few shows words he deleted. A `saved` line's day is told instead by the people of the facts that go with it: it is no
 * one's chat, and a page's text rests on facts its situation does not list.
 */
async function readUnitsWithWhom(
  units: readonly Unit[],
  saved?: { people: readonly string[]; unit?: string }
) {
  if (units.length === 0) {
    return [];
  }
  const people = await readPeople();
  const withWhom = withReadOnlyDb(
    PERIOD_CURSORS,
    (db) => readChatPersonsEver(db, people.resolve),
    new Map<string, string[]>()
  );
  const paged = await pagedNow(people);
  const stylePeople = () =>
    Promise.resolve({ paged: new Set(paged), resolve: people.resolve });
  return await Promise.all(
    units.map(async (u) => {
      const now = unitNow(u, people.refOf);
      if (u.id === saved?.unit) {
        return {
          ...now,
          people: [
            ...new Set([
              ...now.people,
              ...saved.people.map((p) => people.refOf(p)),
            ]),
          ],
        };
      }
      if (!isWithPeople(kindOf(u.source))) {
        return now;
      }
      // A chat the makers know with no one they know (a group, a shop) is in no one's text.
      const who = withWhom.get(conversationKeyOf(u));
      const styleTarget =
        kindOf(u.source) === "chat"
          ? await styleTargetOfChat(chatRefOf(u.source, u.key), stylePeople)
          : undefined;
      const styled =
        styleTarget !== undefined && styleTarget.startsWith("person:")
          ? [styleTarget]
          : [];
      const isUnsaid =
        !who &&
        isDirect(u.source, u.key, 0) &&
        !u.people.some((p) => p !== OWNER);
      return {
        ...now,
        people: [
          ...new Set([
            ...now.people,
            ...(who ?? []),
            ...styled,
            ...(isUnsaid ? paged : []),
          ]),
        ],
      };
    })
  );
}

/** How many later days' records are shown a day's own (`dayRecords`, `earlier`), so may repeat its words; one shown only those is not followed. */
const RECORDS_AFTER = 3;

/** The records of `days`, and of the days after each that were shown it. */
const dayRecordKeysOf = (days: readonly string[]) =>
  days.flatMap((day) =>
    Array.from({ length: RECORDS_AFTER + 1 }, (_, n) =>
      shownKeyOf.dayRecord(daysBefore(day, -n))
    )
  );

/** The hash each of these voice units would have once its day is read again after this deletion (`readVoiceHashes`); none for one no longer built. */
async function readHashesAfter(
  units: readonly Unit[],
  refs: string[],
  cuts: Cut[]
): Promise<ReadonlyMap<string, string>> {
  if (units.length === 0) {
    return new Map();
  }
  const after = deletionsOf([
    ...readCorrections(),
    {
      at: clock().toISOString(),
      cuts,
      kind: "deleted",
      oldHashes: [],
      refs,
      said: "planned",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  const truth = await loadTruth();
  return readVoiceHashes(units, truth, after);
}

/** Whether `event` cites the day of the `saved` line by words only that line holds: all it can cite, as a saved line can't be linked by id. */
const isUnitQuoteOf = (saved: ResolvedTarget, event: MatterEvent) =>
  [
    ...("refs" in event ? event.refs : []),
    ...(event.kind === "opened" ? [event.primary] : []),
  ].some(
    ({ quote, ref }) =>
      ref === saved.unit &&
      quote !== undefined &&
      locate(quote, saved.savedLine?.words ?? []) !== null &&
      locate(quote, saved.savedLine?.others ?? []) === null
  );

/**
 * The matters a deletion reaches, as folded now, each with when its oldest deleted source was said (ms): a card asked
 * before then can't have been written from it. One he names (`named`) reaches every card on it. Words alone never link a draft.
 */
function deletedMattersOf(
  named: readonly string[],
  events: readonly MatterEvent[],
  reachedRefs: ReadonlySet<string>,
  matterNow: (id: string) => string
): ReadonlyMap<string, number> {
  const oldest = new Map<string, number>();
  const add = (matter: string, at: number) => {
    const id = matterNow(matter);
    oldest.set(id, Math.min(at, oldest.get(id) ?? Number.POSITIVE_INFINITY));
  };
  for (const id of named) {
    add(id, Number.NEGATIVE_INFINITY);
  }
  for (const e of events) {
    const refs = [
      ...("refs" in e ? e.refs : []),
      ...(e.kind === "opened" ? [e.primary] : []),
    ];
    for (const r of refs) {
      if (
        reachedRefs.has(refKeyOf(r.ref)) ||
        reachedRefs.has(refKeyOf(sourceRefOf(r.channel, r.ref)))
      ) {
        add(e.matterId, Date.parse(r.at));
      }
    }
  }
  return oldest;
}

/** What a deletion would reach: its refs read, its cuts made, the stored layers holding them, the days to read again. */
async function planDeletion(ask: DeletionRequest, host: DeletionHostReads) {
  const thread = host.thread ?? NO_THREAD;
  const problem = deletionProblemOf(ask, host.mayRemoveSavedLine);
  if (problem) {
    throw new Error(`Not done: ${problem}.`);
  }
  // Event and quiet-line ids are selectable only among matches of these cuts.
  const selectors = ask.refs.filter(
    (r) => r.startsWith("mev_") || r.startsWith("quiet:")
  );
  const wholeRefs = ask.refs.filter((r) => !selectors.includes(r));
  const wanted = [...new Set([...wholeRefs, ...ask.cuts.map((c) => c.ref)])];
  const resolved = await Promise.all(
    wanted.map((id) => readResolvedTarget(id, thread))
  );
  const named = resolved.map((r) => r.named);
  // One line he told Life goes alone (`deletionProblemOf`), with its question; its day's other lines share its unit, which stays.
  const saved = resolved.find((r) => r.savedLine);
  const questionRefs = saved?.holds ?? [];
  const cuts = ask.cuts.map(({ quote, ref }) => {
    const text = resolved.find((r) => r.named.id === ref)?.text;
    const cut = cutInLine(text ?? "", quote, ref);
    if (!cut) {
      throw new Error(`Not done: those words are not in ${ref}.`);
    }
    return cut;
  });
  const days = [
    ...new Set(named.flatMap((n) => (n.day ? [n.day] : []))),
  ].sort();
  // His instructions, thread entries and screen's words go alone: none is a record anything rests on, so none cascades (`citedOf`,
  // `matter-events.ts`).
  const rules = new Set(
    named.flatMap((n) => (isAloneOf(n.kind) ? [n.id] : []))
  );
  const asked = new Set(
    [...wanted, ...questionRefs].filter((r) => !rules.has(r))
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
  const askedKeys = new Set([...asked].map(refKeyOf));
  const extraUnitRefs = extraUnitRefsOf(resolved, units);
  const unitRefs = new Map(
    units.map((u) => [
      u.id,
      [
        ...u.refs.map((r) => sourceRefOf(u.source, r)),
        ...(extraUnitRefs.get(u.id) ?? []),
      ],
    ])
  );
  const isNamedIn = (u: Unit) =>
    (unitRefs.get(u.id) ?? []).some((r) => askedKeys.has(refKeyOf(r)));
  // The voice units holding a turn he named, not those he named whole.
  const holding = units.filter(
    (u) => kindOf(u.source) === "voice" && !asked.has(u.id) && isNamedIn(u)
  );
  const hashesAfter = await readHashesAfter(holding, wholeRefs, cuts);
  // One whose hash stays is not read again, the words hidden or gone from it already: its other facts would never come
  // back, so only what cites the turn goes. One that is no longer built is retired if he named a turn of it.
  const staying = new Set(
    holding
      .filter((u) => (hashesAfter.get(u.id) ?? null) === u.hash)
      .map((u) => u.id)
  );
  if (saved?.unit !== undefined) {
    staying.add(saved.unit);
  }
  const reached = [...asked];
  const observations = readObservationsForRefs({
    ids: [...asked],
    sourceRefs: [...asked],
    unitIds: units.map((u) => u.id),
  });
  const unmerged = readUnmergedMatters();
  const matters = unmerged.map((m) => {
    const sources = sourcesOfMatter(m);
    const refs = [
      ...m.steps.flatMap((s) => (s.refs[0] ? [s.refs[0].ref] : [s.id])),
      ...sources.flatMap((r) => [r.ref, sourceRefOf(r.channel, r.ref)]),
      ...(m.closed?.refs ?? m.closingRefs ?? []).map((r) => r.ref),
      ...(m.rejectedClosures ?? []),
    ].filter((r): r is string => Boolean(r));
    return { id: m.id, steps: [...new Set(refs)] };
  });
  const prefix = backendPrefix();
  const layers: DeletionLayers = {
    matters,
    observations: observations.map((o) => ({
      id: o.id,
      source: sourceRefOf(o.source?.channel, o.source?.ref ?? ""),
      unit: o.unit,
    })),
    shown: await readShownSituations(),
    // Only this install's list app's items: his list may be asked to remove only those.
    todoItems: prefix
      ? openTodoItemsOf(readLedgerForTodoPrefix(prefix), prefix).map(
          (it) => it.key
        )
      : [],
    units: units.map((u) => ({
      id: u.id,
      quotes: u.quotes?.map((r) => sourceRefOf(u.source, r)),
      refs: (unitRefs.get(u.id) ?? []).filter(
        (r) => !staying.has(u.id) || !askedKeys.has(refKeyOf(r))
      ),
    })),
  };
  // Only reached units contribute to derived reads.
  const reaches: Dependents & { cards: string[] } = {
    ...dependentsOf(reached, layers),
    cards: [],
  };
  // A fact deleted alone reaches what its unit could have been shown to as well.
  const told = new Set([
    ...reaches.units,
    ...holding.map((u) => u.id),
    ...[saved?.unit ?? []].flat(),
    ...observations.flatMap((o) =>
      reaches.facts.includes(o.id) ? [o.unit] : []
    ),
  ]);
  const shown = await readShownDerived(
    await readUnitsWithWhom(
      units.filter((u) => told.has(u.id)),
      saved && {
        people: observations.flatMap((o) =>
          reaches.facts.includes(o.id) ? [o.about ?? [], o.subjects].flat() : []
        ),
        unit: saved.unit,
      }
    ),
    host.addOnShownDerivedOf
  );
  const episodes = readEpisodeLinesForUnits({ unitIds: [...told] });
  const reachedMatters = new Set([...reaches.matters, ...asked]);
  const recordDays = [
    ...days,
    ...episodes.map((m) => m.day),
    ...unmerged.flatMap((m) =>
      reachedMatters.has(m.id)
        ? [...sourcesOfMatter(m), ...m.steps.flatMap((s) => s.refs)].map(
            (ref) => localDate(ref.at)
          )
        : []
    ),
  ];
  const reachedRefs = new Set(
    reached.map(refKeyOf).concat(reaches.units, reaches.facts)
  );
  reaches.shown = [
    ...new Set([
      ...shown,
      ...dayRecordKeysOf([...new Set(recordDays)]),
      // His own page is shown everything; an episode's words are told from all its units at once.
      ...(told.size > 0 ? [shownKeyOf.situation(OWNER)] : []),
      ...episodes.map((m) => shownKeyOf.episode(m.id)),
      ...layers.shown.flatMap((s) =>
        saved?.unit !== undefined && s.units.includes(saved.unit) ? [s.id] : []
      ),
      ...reaches.shown,
    ]),
  ];
  const whole = named.filter((n) => wholeRefs.includes(n.id));
  const words = resolved.flatMap((r) =>
    r.text !== undefined &&
    r.text !== "" &&
    r.isKnownByRefAlone !== true &&
    wholeRefs.includes(r.named.id)
      ? [r.text]
      : []
  );
  // Word-only copies of facts reached by cuts need selection, even in a mixed request.
  const wholeTargets = wholeRefs.filter((r) => asked.has(r));
  const wholeFacts = new Set(
    cuts.length && wholeTargets.length
      ? dependentsOf(wholeTargets, layers).facts
      : cuts.length
        ? []
        : reaches.facts
  );
  const partial = ask.cuts.map((c) => c.quote);
  const wholeWords = [...words];
  const partialWords = [...partial];
  for (const o of observations) {
    if (reachedRefs.has(o.id)) {
      (wholeFacts.has(o.id) ? wholeWords : partialWords).push(o.quote);
    }
  }
  const matchesWhole = copyMatchOf(wholeWords, []);
  const matchesPartial = copyMatchOf(partialWords, []);
  const eventCandidates: { id: string; kind: string }[] = [];
  const reachedEvents = matterEventsReachedOf(
    (r) => reachedRefs.has(refKeyOf(r)),
    (texts, refs, event) => {
      if (saved) {
        return isUnitQuoteOf(saved, event);
      }
      if (matchesWhole(texts, refs)) {
        return true;
      }
      if (matchesPartial(texts, refs)) {
        eventCandidates.push({
          id: event.id,
          kind:
            event.kind === "opened"
              ? "matter opening (hides matter)"
              : "matter event",
        });
      }
      return false;
    }
  );
  const matterEvents = reachedEvents.map((e) => e.id);
  const entries = new Set(
    [...wanted, ...questionRefs].flatMap((id) => parseThreadEntryRef(id) ?? [])
  );
  const matterNow = readMergedInto();
  const goneMatters = deletedMattersOf(
    unmerged.map((m) => m.id).filter((id) => asked.has(id)),
    reachedEvents,
    reachedRefs,
    matterNow
  );
  const readCards = () => {
    const cards = agentQuestionsNow(clock(), {
      includeOwnerComposedMessages: true,
    });
    const ids = cards.flatMap((d) => d.answersAsk ?? []);
    const asks = entriesOfAsks(
      ids.length ? readLedgerAsksByIds(ids) : [],
      thread.handedEntries
    );
    return { cards, asks };
  };
  const cardsOf = ({ cards, asks }: ReturnType<typeof readCards>) =>
    cardsReachedOf(cards, {
      asks: new Set(
        [...asks].flatMap(([id, entry]) => (entries.has(entry) ? [id] : []))
      ),
      matters: goneMatters,
      refs: reachedRefs,
    });
  const copiesOf = (match: HoldsDeleted): DeletionCopy[] => [
    ...thread.holding(match),
    ...instructionsHolding(match).map((id) => ({
      id,
      kind: "instruction" as const,
    })),
  ];
  // A reached card can lead to a thread copy, and that entry's ask can lead to another card.
  const snapshot = readCards();
  let read = cardsOf(snapshot);
  let found: DeletionCopy[];
  for (;;) {
    const related = [
      ...reachedRefs,
      ...(saved ? [] : [...read.reached.map((d) => d.id), ...reaches.matters]),
      ...resolved.flatMap((r) => r.holds ?? []),
    ];
    found = copiesOf(
      copyMatchOf(words, related, saved ? holdsWholeWords : undefined)
    );
    // Saved-line copies are listed only.
    const size = entries.size;
    for (const copy of saved ? [] : found) {
      const entry = parseThreadEntryRef(copy.id);
      if (entry !== undefined) {
        entries.add(entry);
      }
    }
    if (entries.size === size) {
      break;
    }
    const next = cardsOf(snapshot);
    if (next.reached.length === read.reached.length) {
      break;
    }
    read = next;
  }
  const copies = saved ? [] : found;
  const cards = { ...read, unlinked: asked.size > 0 ? read.unlinked : [] };
  reaches.cards = cards.withdrawn.map((d) => d.id);
  const reachedIds = cards.reached.map((d) => d.id);
  reaches.shown.push(...reachedIds.map(shownKeyOf.draft));

  const candidates: { id: string; kind: string }[] = [
    ...(cuts.length ? copiesOf(copyMatchOf(partial, [])) : saved ? found : []),
    ...eventCandidates,
  ];
  // A matter whose opening goes is hidden, and its open to-do items leave his list, as for one he names.
  const opened = new Set(
    reachedEvents.flatMap((e) => (e.kind === "opened" ? [e.matterId] : []))
  );
  const going = saved ? matters.filter((m) => opened.has(m.id)) : [];
  if (going.length > 0) {
    const steps = new Set(going.flatMap((m) => m.steps));
    reaches.todoItems = layers.todoItems.filter((t) => steps.has(t));
  }
  if (selectors.some((id) => !candidates.some((c) => c.id === id))) {
    throw new Error("Not done: select only matching copies from the preview.");
  }
  const refs = [
    ...new Set([
      ...ask.refs,
      ...questionRefs,
      ...copies.map((c) => c.id),
      ...matterEvents,
    ]),
  ];
  const retained = candidates.filter((c) => !refs.includes(c.id));
  // Frozen chapters keep their hashes, so unrelated facts stay visible.
  const oldHashes = units
    .filter((u) => !isFrozen(u) && reaches.units.includes(u.id))
    .map((u) => u.hash);
  const confirm = deletionDigestOf({
    refs,
    cuts,
    retained: retained.map((c) => c.id),
    oldHashes,
    reaches,
  });
  return {
    refs,
    cuts,
    days,
    oldHashes,
    reaches,
    confirm,
    retained,
    named,
    cardsChanged: () => {
      const current = cardsOf(readCards());
      return (
        !isDeepStrictEqual(
          current.withdrawn.map((d) => d.id),
          reaches.cards
        ) ||
        !isDeepStrictEqual(
          current.reached.map((d) => d.id),
          reachedIds
        )
      );
    },
    preview: {
      askAgain:
        "nothing is deleted yet: repeat the same call with `confirm` to write it",
      cardLines: cardLinesOf(cards),
      confirm,
      copies,
      cuts: cuts.map(({ from, ref, to }) => ({ from, ref, to })),
      days,
      matterEvents,
      reaches,
      refs: [
        ...whole.map((n) => (cuts.length ? { ...n, line: n.id } : n)),
        ...candidates
          .filter((c) => selectors.includes(c.id))
          .map((c) => ({ ...c, day: null, line: c.id })),
      ],
      retained,
      // Named, never withdrawn: nothing they recorded says what they were written from. Not in the digest.
      unlinkedDrafts: cards.unlinked.map((d) => d.id),
      ...(saved && {
        matters: going.map((m) => m.id),
        saidAloud: thread.saidAloud(saved.named.id, saved.text ?? ""),
      }),
    },
  };
}

/** One confirmed deletion append at a time across processes, separate from `.nightly.lock`. */
const confirming = oneAtATimeAcross(
  join(LIFE_STATE_DIR, "deletion-confirm.lock"),
  20
);

/** Whether `corrections` already holds a `deleted` line covering every ref, cut of this write. */
function findAlreadyDeleted(
  refs: readonly string[],
  cuts: readonly Cut[],
  corrections: readonly Correction[]
) {
  const sameRef = (a: string, b: string) => refKeyOf(a) === refKeyOf(b);
  return corrections.findLast(
    (c) =>
      c.kind === "deleted" &&
      refs.every((r) => c.refs.some((id) => sameRef(id, r))) &&
      cuts.every((x) =>
        c.cuts.some(
          (y) =>
            sameRef(x.ref, y.ref) &&
            x.from === y.from &&
            x.to === y.to &&
            x.digest === y.digest
        )
      )
  );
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
      const runs = contiguousDayWindows(days);
      if (runs.length > 0) {
        const people = await readPeople();
        for (const run of runs) {
          await publishUnits(await gather(run, people));
          published.push(
            ...days.filter((day) => day >= run.from && day <= run.to)
          );
        }
      }
    } catch (error) {
      // The deletion stands: a day that could not be read again is the next night's.
      const err = errorOf(error);
      log("run.error", { ...err, step: "delete.publish" });
      publishError = `publish failed: ${err.error ?? (error as Error).message}`;
    }
    let reindexed = false;
    let reindexError: string | undefined;
    try {
      await reindex();
      reindexed = true;
    } catch (error) {
      const err = errorOf(error);
      log("run.error", { ...err, step: "delete.index" });
      reindexError = `reindex failed: ${err.error ?? (error as Error).message}`;
    }
    return { publishError, published, reindexError, reindexed };
  });
}

/**
 * His refs deleted: the preview, or, with its `confirm`, the one write: the record (refs, the instruction lines holding
 * the words, cuts' places and digests, the units' hashes before it), the open cards it reaches withdrawn,
 * then its days read again and the index rebuilt. Anything but the preview's exact set is previewed again, never
 * written. The thread entries it reaches (found by the host's `thread.holding`) go in the record too.
 */
export async function deleteFromMemory(ask: unknown, host: DeletionHostReads) {
  const request = DeletionRequest.parse(ask);
  const plan = await planDeletion(request, host);
  host.onPlanned?.(plan.refs);
  // A repeat of one already recorded says so again: its cards have gone, so its digest is no longer the preview's.
  const isRepeat =
    request.confirm !== undefined &&
    findAlreadyDeleted(plan.refs, plan.cuts, readCorrections()) !== undefined;
  if (request.confirm !== plan.confirm && !isRepeat) {
    return plan.preview;
  }

  // The cards' turn is taken before the record: busy, it refuses with nothing written, and a retry finds the line still there.
  const written = await confirming(() =>
    inOwnerRequestsTurn(async () => {
      const existing = findAlreadyDeleted(
        plan.refs,
        plan.cuts,
        readCorrections()
      );
      // His Send, or a new card, since the preview: the set he confirmed is no longer the one that goes. Whichever is
      // written first under this lock wins.
      if (!existing && plan.cardsChanged()) {
        return undefined;
      }
      // What goes whole is what he named: a cut's ref keeps its line, with only its own words blanked.
      const line =
        existing ??
        (await recordCorrection({
          at: clock().toISOString(),
          cuts: plan.cuts,
          kind: "deleted",
          oldHashes: plan.oldHashes,
          // An instruction line or a thread entry holding the words goes whole, applied at read (`instructionsFor`,
          // `readLifeConversation`); the agent service blanks the entry on its tick, and the instructions' file is never rewritten.
          refs: plan.refs,
          // His words could quote what he deleted: the record keeps their digest, never them.
          said: digest("sha256", request.said, 16),
          schemaVersion: 1,
          shown: plan.reaches.shown,
          withSources: false,
        }));
      return {
        deleted: line,
        // A repeat takes back nothing he was not shown.
        withdrawn: await withdrawRequestsForDeletedSources(
          request.confirm === plan.confirm ? plan.reaches.cards : []
        ),
      };
    })
  );
  if (written === undefined) {
    return (await planDeletion(request, host)).preview;
  }
  const { deleted, withdrawn } = written;
  // His instructions, thread entries and screen's words are in no day and no index: deleting only them reads nothing again.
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
    refs: request.refs.length,
    reindexed: rebuild?.reindexed ?? false,
    requestsForOwner: withdrawn.length,
  });
  return {
    at: deleted.at,
    days: plan.days,
    published: rebuild?.published ?? [],
    ...(rebuildError ? { rebuildError } : {}),
    refs: request.refs,
    retained: plan.retained,
    reindexed: rebuild?.reindexed ?? false,
    // His list's own: the host layer removes them (`deleteFromMemoryAndTodoItems`).
    todoItems: plan.reaches.todoItems,
    withdrawn,
  };
}

/**
 * Forward migration run by `startup-admission.ts` before `watch/voice.sqlite` refolds to v5 and before the
 * voice server purges `computer:*` recordings: appends any overlapping Pendant twin turn refs of previously
 * deleted computer turns, cuts, or conversation-days into `memory/corrections.jsonl` so deleted speech never
 * reappears. Lives in the deletion door so every `deleted` correction is built here alone.
 */
export async function preserveComputerCallTwinDeletions(o: {
  archivePath?: string;
  archiveState?: VoiceArchiveSeqState;
  commit: boolean;
  dataDir: string;
  machineDir?: string;
  now: () => number;
  stateDir: string;
}): Promise<number> {
  if (!readVoiceDeletionsIn(o.dataDir)) {
    return 0;
  }
  if (isPathInAppState(o.stateDir) || isPathInAppMachineDir(o.dataDir)) {
    throw new Error(
      "Refusing to mutate Life.app's live memory or voice state from a git checkout"
    );
  }
  const initial = findMissingPendantTwinRefs(o);
  if (initial.length === 0) {
    return 0;
  }
  const lockPath = memoryLockPath(o.dataDir);
  const appended = await oneAtATimeAcross(lockPath)(() => {
    const refs = findMissingPendantTwinRefs(o);
    if (refs.length === 0) {
      return Promise.resolve(0);
    }
    recordCorrections(
      [
        {
          at: new Date(o.now()).toISOString(),
          cuts: [],
          kind: "deleted",
          oldHashes: [],
          refs,
          said: "preserved-computer-twin-deletions",
          schemaVersion: 1,
          shown: [],
          withSources: false,
        },
      ],
      correctionsFileOf(o.dataDir)
    );
    return Promise.resolve(refs.length);
  });
  if (appended > 0 && o.commit) {
    try {
      await commitMemory(
        [relative(o.dataDir, correctionsFileOf(o.dataDir))],
        "Preserve deleted speech copies before removing computer call recordings",
        o.dataDir
      );
    } catch (error) {
      log("run.error", {
        ...errorOf(error),
        step: "computer-twin-deletions.commit",
      });
    }
  }
  return appended;
}

export {
  needsComputerTwinDeletionPreservation,
  type VoiceArchiveSeqState,
} from "./units/computer-twin-deletions-read";
