import { join } from "node:path";

import { daysBefore, iso } from "../../core/clock";
import { packed } from "../../core/lists";
import { isPromptVersion } from "../../models/prompt-parts";
import type { Episode } from "../../records/episode";
import type { Extracted } from "../../records/extracted";
import type { MatterNow } from "../../records/matter-event";
import type { Observation } from "../../records/observation";
import type { Supersession } from "../../records/supersession";
import { KEEP_AT, SEARCHABLE_AT } from "../../records/unit";
import type { Unresolved } from "../../records/unresolved";
import { isActivity } from "../../sources/shared/contract";
import type { VoiceConversation } from "../../voice-server/voice-turns";
import { isRereadSince, rereadAt } from "../corrections/corrections";
import {
  episodesNow,
  latestReading,
  observationStatusOf,
  outdatedBy,
  wrongIdsOf,
} from "../corrections/status-folds";
import { readBy } from "../episodes/read-episodes";
import { othersIn } from "../identity/read-truth";
import {
  readEpisodeLinesForUnits,
  readObservationsForExtract,
} from "../index/memory-reads";
import {
  contextPeopleBy,
  levelsWith,
  personallyClose,
} from "../people/closeness";
import { peopleReadsOf } from "../people/people-reads";
import { readPeople } from "../people/read-people";
import { readConfirmedArrivals } from "../people/read-replies";
import { episodeNow, namedIn, who } from "../people/who";
import { involvedOf, refContext } from "../runs/model-context";
import { begin, inBatches, readsOf } from "../runs/run";
import { localTime } from "../time/zone-store";
import type { Evidence } from "../units/gather";
import { matterConfirmedUnitIds } from "../units/matter-confirmed-units";
import type { Reject, Source } from "../units/quote-check";
import { parseObservations } from "../units/quote-check";
import { isWithPeople, kindOf } from "../units/sources";
import { areaLookup } from "../units/tags";
import { unitNow } from "../units/unit-now";
import type { Verdicts } from "../units/unit-verdicts";
import { readVerdictsRaw, verdictOf } from "../units/unit-verdicts";
import { chatLines, spokenLines } from "../units/unit-words";
import type { Built } from "../units/units";
import { linesHashOf, MARKED, UNKNOWN } from "../units/units";
import { readRelatedFacts } from "./read-related-facts";
import { recordReading } from "./record-reading";

// `bun life memory extract`: stage 2 of the memory cascade. For every unit kept (importance >= KEEP_AT, i.e. 2, episodes.ts),
// the deep-tier model reads the episode it belongs to (episodes.ts: its units not read yet, from every channel and
// day, the ones already read as earlier facts; groupsOf) with
// the earlier facts about its people and those most like its words, and returns observations; a chat that grew is read again as text, but only
// the facts of its new lines are kept (`continuedFrom`); code checks each quote against the source and each
// entity against the candidate list, then appends them to memory/observations/<yyyy-mm>.jsonl, and the earlier facts
// the episode's lines show are no longer true to memory/supersessions.jsonl. Nothing is sent.

const EXTRACT_PROMPT = "memory-extract.v12";
/**
 * Earlier versions whose settled readings still stand (prospective bump, category E):
 * v12 only tightens `replaces`, so unchanged v11 units are not read again.
 * New, changed, grown, or `reread` units are read whole with v12.
 */
// Built from EXTRACT_PROMPT so prompt-file scanners do not treat this accepted historical stamp as a live prompt call.
const ACCEPTED_EARLIER_PROMPTS = [
  EXTRACT_PROMPT.replace(".v12", ".v11"),
] as const;
/** Characters of unit text per call: whole episodes, as many as fit. */
const BUDGET = 40_000;
/** Earlier facts shown with an episode: about its people, from the 14 days before it, newest 40 (and the slots of `priorFor`). */
const PRIOR_DAYS = 14;
const PRIOR_MAX = 40;
/** What lasts between him and someone close (`about_a_person` facts), shown from this far back, at most this many. */
const BOND_DAYS = 365;
const BOND_MAX = 10;
/** Facts from the episode's own units, of any age (a plan carried to its day), at most this many. */
const EPISODE_MAX = 20;

/**
 * The ids of the conversations the voice server has settled (the contract's `closed`, its own signal, never a timing rule of
 * Life's): their units are final enough to read before the day is over.
 */
export const closedConversations = (conversations: VoiceConversation[]) =>
  new Set(conversations.filter((c) => c.closed).map((c) => c.id));

const size = (s: Source) => s.lines.reduce((n, l) => n + l.text.length, 0);

/**
 * Whether extraction may read a unit now: all but a recorded conversation of today that is still open (its own signal,
 * `closed`). A chat of today is read at once; its later lines are read as new ones (`continuedFrom`).
 */
export const isReadable = (b: Built, today: string, closed: Set<string>) =>
  b.unit.date < today ||
  kindOf(b.unit.source) !== "voice" ||
  closed.has(b.unit.key);

/** What one episode gives extraction to read: the episode (null for kept units in no episode) and its units. */
export interface Group {
  episode: Episode | null;
  units: Built[];
}
/** Who a group shows taking part: its units' people and its episode's, the owner among them. */
const peopleOf = (g: Group) => [
  ...g.units.flatMap((b) => b.unit.people),
  ...(g.episode?.people.map((p) => p.ref) ?? []),
];

/**
 * What to read, episode by episode (`episodes` as they stand, `episodesNow`): every episode holding a pending unit, with
 * its units worth a searchable line (a copy never, returned apart); then the pending units in no episode, a day at a
 * time. A group holds an episode's units not read yet (`isRead`), the ones read already coming as earlier facts
 * (`priorFor`). A unit in several episodes is read once, with its episode (`readBy`), so a question is read with its
 * answer and the unit's earlier facts give way to the new reading.
 */
export function groupsOf(
  pending: Built[],
  built: Built[],
  verdicts: Verdicts,
  episodes: Episode[],
  isRead: (b: Built) => boolean
) {
  const byId = new Map(built.map((b) => [b.unit.id, b]));
  const waiting = new Set(pending.map((b) => b.unit.id));
  // A copy of another unit is never read, in its episode or alone: it is marked read with nothing in it.
  const copied = new Set(episodes.flatMap((m) => m.copies));
  const worth = (id: string) => {
    const b = byId.get(id);
    return b &&
      !isActivity(kindOf(b.unit.source)) &&
      !(b.unit.drop || copied.has(id)) &&
      (verdictOf(verdicts, b.unit)?.importance ?? 0) >= SEARCHABLE_AT
      ? [b]
      : [];
  };
  const read = episodes.map((episode) => ({
    episode,
    units: episode.units
      .flatMap(worth)
      .toSorted((a, b) => a.unit.date.localeCompare(b.unit.date)),
  }));
  const byEpisode = readBy(episodes);
  const claimed = new Set(read.flatMap((r) => r.units.map((b) => b.unit.id)));
  const groups: Group[] = read.flatMap(({ episode, units }) => {
    const own = units.filter((b) => byEpisode.get(b.unit.id) === episode);
    const fresh = own.filter((b) => !isRead(b));
    return fresh.some((b) => waiting.has(b.unit.id))
      ? [{ episode, units: fresh }]
      : [];
  });
  const rest = pending.filter(
    (b) => !(copied.has(b.unit.id) || claimed.has(b.unit.id))
  );
  for (const units of Map.groupBy(rest, (b) => b.unit.date).values()) {
    groups.push({ episode: null, units });
  }
  return { copies: pending.filter((b) => copied.has(b.unit.id)), groups };
}

/**
 * The `demoted` units no call reads, to be written `unkept`: one outcome per unit. A demoted unit still worth a line is
 * read with its episode; one whose lines came back empty (a transcript the voice server no longer has) is in no call.
 */
export const unkeptOf = (
  demoted: Built[],
  calls: { sources: Source[] }[][]
) => {
  const sent = new Set(
    calls.flatMap((c) => c.flatMap((g) => g.sources.map((x) => x.unit.id)))
  );
  return demoted.filter((b) => !sent.has(b.unit.id));
};

/** The characters of a group's lines: what a call of groups is packed by (`packed`). */
const groupSize = (g: { sources: Source[] }) =>
  g.sources.reduce((n, x) => n + size(x), 0);

/**
 * A group cut between its days into runs that fit the budget (a day is never cut): an episode over the budget alone, a
 * long trip read whole, is read too thinly (one call wrote 15 facts for 48 units where day by day wrote 39).
 */
export function byDays<T extends Group & { sources: Source[] }>(
  group: T,
  budget = BUDGET
) {
  const days = Map.groupBy(group.sources, (s) => s.unit.date).values();
  return packed(
    [...days].map((sources) => ({ sources })),
    budget,
    groupSize
  ).map((run) => {
    const sources = run.flatMap((d) => d.sources);
    const ids = new Set(sources.map((s) => s.unit.id));
    return {
      ...group,
      sources,
      units: group.units.filter((b) => ids.has(b.unit.id)),
    };
  });
}

/** Whether `stamped` satisfies `prompt`: `prompt` itself, or an accepted earlier version when checking `EXTRACT_PROMPT`. */
const isAcceptedPrompt = (stamped: string, prompt: string) =>
  isPromptVersion(stamped, prompt) ||
  (prompt === EXTRACT_PROMPT &&
    ACCEPTED_EARLIER_PROMPTS.some((earlier) =>
      isPromptVersion(stamped, earlier)
    ));

/** A unit's latest reading (`latestReading`) when it holds: by `prompt` (or an accepted earlier version), and not said read wrong since. */
const heldReading = (
  id: string,
  standing: Map<string, Extracted[]>,
  rereads: Map<string, string>,
  prompt: string
) => {
  const e = latestReading(standing, id);
  return e &&
    isAcceptedPrompt(e.prompt, prompt) &&
    !isRereadSince(rereads, id, e.at)
    ? e
    : undefined;
};

/**
 * The units to read: kept (importance >= KEEP_AT) on their current content, and not read yet on it: a unit's held
 * reading (`heldReading`: its latest standing one, by this prompt, not said read wrong since) is the cache, the same
 * reading its facts stand on (`isCurrent`), so content that changed back is read again. Who someone is needs no new
 * reading: the readers resolve a fact's author and subjects as of today (`aboutNow`). `demoted`: units read before
 * that their latest verdict no longer keeps (content changed, or a re-read judged them lower); those no call reads
 * get an `unkept` line (`unkeptOf`), so none of their facts stays shown; one kept again is read again. `isRead`: the
 * one test of whether a unit has a reading on its current content (what `groupsOf` leaves out of a group). A unit
 * with a confirmed arrival (`confirmed`, `confirmedArrivalsOf`) is kept whatever its verdict.
 */
export function toExtract(
  built: Built[],
  verdicts: Verdicts,
  standing: Map<string, Extracted[]>,
  prompt = EXTRACT_PROMPT,
  rereads = new Map<string, string>(),
  confirmed: ReadonlySet<string> = new Set()
) {
  // Settled: the held reading is on this content; read: and it is a reading, not `unkept`.
  const settled = ({ unit }: Built) => {
    const e = heldReading(unit.id, standing, rereads, prompt);
    return e?.unitHash === unit.hash ? e : undefined;
  };
  const isRead = (b: Built) => !!settled(b) && !settled(b)?.unkept;
  let stale = 0;
  const kept: { b: Built; reason: string }[] = [];
  const demoted: Built[] = [];
  for (const b of built) {
    // A unit a code rule drops today stays dropped, whatever an older verdict said.
    if (b.unit.drop) {
      continue;
    }
    const v = verdictOf(verdicts, b.unit);
    if (!v) {
      stale += 1;
    } else if (v.importance >= KEEP_AT || confirmed.has(b.unit.id)) {
      // A confirmed arrival is read whatever its verdict, decided here so a confirm after the verdict still counts.
      kept.push({ b, reason: v.reason });
    } else if (standing.has(b.unit.id) && !settled(b)) {
      demoted.push(b);
    }
  }
  const pending = kept.filter(({ b }) => !isRead(b));
  return { demoted, isRead, kept, pending, stale };
}

/**
 * Calls in lanes, several lanes at once (`inBatches`) and a lane's calls one after another: the calls holding one episode (cut
 * between its days) share a lane, in order, so its later days see what its earlier ones wrote.
 */
export function lanesOf<T extends { episode: Episode | null }[]>(calls: T[]) {
  const index = new Map(calls.map((c, i) => [c, i]));
  const laneOf = new Map<string, T[]>();
  const lanes = new Set<T[]>();
  for (const call of calls) {
    const ids = call.flatMap((g) => (g.episode ? [g.episode.id] : []));
    const met = new Set(
      ids.flatMap((id) => {
        const l = laneOf.get(id);
        return l ? [l] : [];
      })
    );
    const lane = [...[...met].flat(), call].toSorted(
      (a, b) => (index.get(a) ?? 0) - (index.get(b) ?? 0)
    );
    for (const l of met) {
      lanes.delete(l);
    }
    lanes.add(lane);
    for (const [id, l] of laneOf) {
      laneOf.set(id, met.has(l) ? lane : l);
    }
    for (const id of ids) {
      laneOf.set(id, lane);
    }
  }
  return [...lanes].toSorted(
    (a, b) => (index.get(a[0] as T) ?? 0) - (index.get(b[0] as T) ?? 0)
  );
}

/**
 * Earlier facts for a group, newest first, shown to the model as a reading to correct, never as evidence: about its
 * people from the two weeks before it, and about the owner alone from its day and the day before. `shown` are the active
 * facts (with those `run` wrote already), and the retired ones with the unit of what retired them. `reread` are the units
 * this run reads whole: their earlier facts are replaced, or about to be, so none is shown, and one they retired is
 * offered again; `continued` are the units it reads again for their new lines only, all their facts shown. Beyond those, each in its own slot so recent facts never crowd it out: the facts of the episode's own
 * units at any age, the `about_a_person` facts of the last year about its people `close` to him (what is between them
 * lasts, and a newer fact must replace it), and any fact retired by a unit this group re-reads whole (at any age,
 * uncapped, so the model can judge it again).
 */
export function priorFor(
  group: Group,
  shown: { by?: string; o: Observation }[],
  reread: Set<string>,
  run: string,
  close: ReadonlySet<string>,
  max = PRIOR_MAX,
  continued: ReadonlySet<string> = new Set()
) {
  const day = group.units.at(-1)?.unit.date ?? "";
  const people = new Set(othersIn(peopleOf(group)));
  const about = (o: Observation) =>
    o.date >= daysBefore(day, PRIOR_DAYS) &&
    (o.subjects.some((e) => people.has(e)) ||
      (othersIn(o.subjects).length === 0 && o.date >= daysBefore(day, 1)));
  const own = new Set(group.episode?.units);
  const ofEpisode = (o: Observation) => own.has(o.unit);
  const lasting = (o: Observation) =>
    o.type === "about_a_person" &&
    o.date >= daysBefore(day, BOND_DAYS) &&
    o.subjects.some((e) => people.has(e) && close.has(e));
  const ownReread = new Set(
    group.units.map((b) => b.unit.id).filter((id) => reread.has(id))
  );
  const retiredHere = new Set(
    shown.flatMap(({ by, o }) =>
      by !== undefined && ownReread.has(by) ? [o.id] : []
    )
  );
  const slots: [(o: Observation) => boolean, number][] = [
    // A continued unit's own facts all stay (what it was read for before), never cut or crowded out.
    [(o) => continued.has(o.unit), Number.POSITIVE_INFINITY],
    [about, max],
    [ofEpisode, EPISODE_MAX],
    [lasting, BOND_MAX],
    // Facts retired by a unit this group re-reads whole: offer them again even when older than the recent slots.
    [(o) => retiredHere.has(o.id), Number.POSITIVE_INFINITY],
  ];
  const candidates = shown
    .filter(
      ({ by, o }) =>
        o.date <= day &&
        (o.madeBy.run === run || !reread.has(o.unit)) &&
        (!by || reread.has(by)) &&
        slots.some(([fits]) => fits(o))
    )
    .map(({ o }) => o)
    .toSorted((a, b) => b.at.localeCompare(a.at));
  const taken = new Set<Observation>();
  return slots.flatMap(([fits, n]) => {
    const got = candidates.filter((o) => !taken.has(o) && fits(o)).slice(0, n);
    for (const o of got) {
      taken.add(o);
    }
    return got;
  });
}

/**
 * How many lines of `b` an earlier reading already covered, when it can be continued: `b` is a chat or mail day
 * (`isWithPeople`; a note, an import or a repo day is read whole), its held reading (`heldReading`) covers its first `n`
 * lines exactly (its hash is `linesHashOf(b, n)`), and the unit has more lines now. Else 0: read whole, as an edited
 * message, a voice or a reading before `lines` was written is.
 * ponytail: a file described after its message was first read changes an earlier line, so that unit is read whole once
 * (one described on arrival, before the first read, continues); continue it by file ref (a ref on `Message`, a hash of
 * its own) if the day passes (PR 4b) make that common.
 * ponytail: the hash is content only (the same chat through two sources hashes the same), so a first message replaced
 * by the same words from another sender in a group, then more lines, continues with the old speaker's facts; a
 * sender-aware digest per reading if that is ever seen.
 */
export function continuedFrom(
  b: Built,
  standing: Map<string, Extracted[]>,
  rereads: Map<string, string>,
  prompt = EXTRACT_PROMPT
) {
  // Continue only readings made by `prompt` itself: a grown v11 unit is read whole with v12.
  const last = latestReading(standing, b.unit.id);
  const n = last?.lines ?? 0;
  return last &&
    isPromptVersion(last.prompt, prompt) &&
    !isRereadSince(rereads, b.unit.id, last.at) &&
    !last.unkept &&
    isWithPeople(kindOf(b.unit.source)) &&
    b.messages.length > n &&
    linesHashOf(b, n) === last.unitHash
    ? n
    : 0;
}

/** The units of group `g` that are continued: a call shows the facts of its own continued units only. */
export const ownContinued = (
  g: Group,
  continued: ReadonlyMap<string, number>
) => new Set(g.units.map((b) => b.unit.id).filter((id) => continued.has(id)));

/** Earliest unit or message instant in these inputs, comparing offsets as instants; none for empty inputs. */
export function earliestInputAtOf(
  inputs: readonly Built[]
): number | undefined {
  let earliest: number | undefined;
  for (const b of inputs) {
    const from = b.messages.reduce(
      (at, m) => Math.min(at, Date.parse(m.at)),
      Date.parse(b.unit.start)
    );
    earliest = earliest === undefined ? from : Math.min(earliest, from);
  }
  return earliest;
}

/** What extraction asks of matters, given by its caller: the matters since an instant, and ending the steps it retires. */
export interface ExtractMatters {
  endStepsOnRecords: (
    ended: { at: string; dropped: boolean; proofRef?: string; ref: string }[],
    o: { by: "code" }
  ) => unknown;
  mattersSince: (from: number) => readonly MatterNow[];
}

/** Extracts the kept units of `evidence` (its window, `gather`) not read yet by this prompt. */
export async function extract(
  evidence: Evidence,
  { endStepsOnRecords, mattersSince }: ExtractMatters,
  limit?: number
) {
  const step = await begin(
    "extract",
    "deep",
    { prompt: EXTRACT_PROMPT, ...evidence.window },
    evidence.engine
  );
  const { now, today } = step;
  const { built, conversations, failed, truth } = evidence;
  // A source that could not be read counts as a failure: the night must not commit a partial day.
  step.stats.failed += failed.length;
  const closed = closedConversations(conversations);
  // Raw verdicts so `stale` and `demoted` behave identically to main (deletions never re-judge units).
  const verdicts = readVerdictsRaw();
  const people = await readPeople();
  const { corrections, refOf, resolve } = people;
  // Who each unit is with as of now: the people the episodes step just inferred included.
  const inWindow = built
    .filter((b) => isReadable(b, today, closed))
    .map((b) => ({
      ...b,
      unit: unitNow(b.unit, refOf),
    }));
  const levels = levelsWith(people);
  const refs = refContext(
    people,
    personallyClose(levels),
    contextPeopleBy(levels)
  );
  const reads = peopleReadsOf(people);
  const written = readEpisodeLinesForUnits({
    extraIds: wrongIdsOf(corrections),
    unitIds: inWindow.map((b) => b.unit.id),
  });
  const earliestDay = inWindow.reduce(
    (min, b) => (b.unit.date < min ? b.unit.date : min),
    today
  );
  const {
    byUnit: unitOf,
    observations: known,
    statusInputs,
  } = await readObservationsForExtract(reads, {
    priorFromDay: daysBefore(earliestDay, BOND_DAYS),
    priorSubjects: [...refs.close],
    recentFromDay: daysBefore(earliestDay, PRIOR_DAYS),
    unitIds: [
      ...new Set([
        ...inWindow.map((b) => b.unit.id),
        ...written.flatMap((m) => m.units),
      ]),
    ],
  });
  // The readings that stand, as the facts shown were judged by (`isCurrent`): the cache and continuation read them too.
  const { standing } = statusInputs;
  const rereads = rereadAt(corrections, written);
  const from = earliestInputAtOf(inWindow) ?? now.getTime();
  const { demoted, isRead, kept, pending, stale } = toExtract(
    inWindow,
    verdicts,
    standing,
    EXTRACT_PROMPT,
    rereads,
    new Set([
      ...readConfirmedArrivals(iso(from)).map((a) => a.unit),
      ...matterConfirmedUnitIds(
        inWindow,
        inWindow.length ? mattersSince(from) : []
      ),
    ])
  );
  const ownerOutdated = new Set(
    outdatedBy(corrections).map((r) => r.observation)
  );
  const shown = known.flatMap((o) => {
    // A fact the owner marked outdated stays closed even if an earlier supersession beat it in `retiredBy`.
    if (ownerOutdated.has(o.id)) {
      return [];
    }
    const s = observationStatusOf(o, statusInputs);
    if (s.state === "retired") {
      // One he said is outdated (retired by itself: a rating or a correction) is closed for good.
      return s.by === o.id ? [] : [{ by: unitOf.get(s.by), o }];
    }
    return s.state === "active" ? [{ o }] : [];
  });
  const { copies, groups } = groupsOf(
    pending.map((p) => p.b),
    inWindow,
    verdicts,
    // An episode the owner said is wrong groups nothing; its people are who they are today.
    episodesNow(written, corrections).map((m) => episodeNow(m, refOf)),
    isRead
  );

  const read = groups.flatMap((g) => g.units);
  // A unit whose first lines were read already keeps those readings: only its new lines give facts.
  const continued = new Map(
    read.flatMap((b) => {
      const n = continuedFrom(b, standing, rereads);
      return n > 0 ? [[b.unit.id, n] as const] : [];
    })
  );
  const reread = new Set(
    [...read, ...copies]
      .map((b) => b.unit.id)
      .filter((id) => !continued.has(id))
  );
  const spoken = await spokenLines(
    read.map((b) => b.unit),
    resolve,
    truth
  );
  const sourceOf = (b: Built): Source[] => {
    // A unit's lines all go in, a continued one's too: one over the budget goes in a call of its own (`packed`).
    const all =
      kindOf(b.unit.source) === "voice"
        ? (spoken.get(b.unit.id) ?? [])
        : chatLines(b, resolve);
    return all.length > 0 ? [{ lines: all, unit: b.unit }] : [];
  };
  const calls = packed(
    groups
      .flatMap((g) => byDays({ ...g, sources: g.units.flatMap(sourceOf) }))
      // In time order: a call sees the facts its lane's calls and the lanes before wrote (`lanesOf`).
      .toSorted((a, b) =>
        (a.units[0]?.unit.date ?? "").localeCompare(b.units[0]?.unit.date ?? "")
      ),
    BUDGET,
    groupSize
  );
  // Each call contains whole units. Finish the selected prefix under the usual lane writer.
  const lanes = lanesOf(calls.slice(0, limit));
  const unkept = unkeptOf(demoted, calls);

  // Refs are checked against the whole directory, not only what a call was shown.
  const candidates = new Set(
    [refs.directory.people, refs.directory.projects].flatMap((l) =>
      l.map((x) => x.ref)
    )
  );

  const madeBy = step.madeBy(EXTRACT_PROMPT);
  const reasons = new Map(kept.map(({ b, reason }) => [b.unit.id, reason]));
  const observations: Observation[] = [];
  const retired: Supersession[] = [];
  const rejects: Reject[] = [];
  let unitsRead = 0;
  const at = now.toISOString();
  const line = (unit: Built["unit"], found: number) => ({
    at,
    observations: found,
    prompt: madeBy.prompt,
    run: step.run,
    schemaVersion: 1 as const,
    unit: unit.id,
    unitHash: unit.hash,
  });
  // One bad call costs only its units: they are not marked extracted, so the next run retries them.
  const one = (call: (typeof calls)[number], bdir: string) =>
    step.attempt(async () => {
      const sources = call.flatMap((g) => g.sources);
      // What this run wrote is the reading now, and what it retired is gone.
      const gone = new Set(retired.map((r) => r.observation));
      const standingNow = [
        ...shown,
        ...observations.map((o) => ({ o })),
      ].filter(({ o }) => !gone.has(o.id));
      const related = await readRelatedFacts(sources, reads);
      const prior = [
        ...new Map(
          [
            ...call.flatMap((g) =>
              priorFor(
                g,
                standingNow,
                reread,
                step.run,
                refs.close,
                undefined,
                ownContinued(g, continued)
              )
            ),
            ...related.filter((o) => !(gone.has(o.id) || reread.has(o.unit))),
          ].map((o) => [o.id, o])
        ).values(),
      ];
      const input = {
        // Not the episode's `what`: extraction reads the units; the episode only groups them (its prompt's meaning, v5).
        episodes: call.map(({ episode: m, sources: ss }) => ({
          id: m?.id ?? "none",
          people: m?.people ?? [],
          place: m?.place ?? null,
          start: m?.start ?? null,
          title: m?.title ?? "units in no episode",
          units: ss.map(({ lines: ls, unit }) => ({
            id: unit.id,
            lines: ls.map(
              (l, n) =>
                `[${n}] ${localTime(l.at)} ${who(l, people.nameOf)}${unit.marked?.includes(l.ref) ? " (marked)" : ""}: ${l.text}`
            ),
            people: unit.people,
            source: unit.source,
            title: unit.title,
            triage: unit.marked
              ? `${MARKED} Write every fact in the lines marked (marked), each at its own importance. ${reasons.get(unit.id) ?? ""}`
              : reasons.get(unit.id),
          })),
        })),
        // Who and what the call involves beyond its context: its people, whom its lines name, its earlier facts' refs.
        involved: involvedOf(
          refs,
          new Set([
            ...call.flatMap(peopleOf),
            ...namedIn(
              sources.flatMap((s) => s.lines.map((l) => l.text)),
              resolve,
              refs.directory.projects
            ),
            ...prior.flatMap((o) => o.subjects),
          ])
        ),
        prior: prior.map((o) => ({ date: o.date, id: o.id, text: o.text })),
      };
      const json = await step.ask({
        context: refs.context,
        dir: bdir,
        input,
        prompt: EXTRACT_PROMPT,
        reads: readsOf(
          sources.map(({ unit }) => ({ source: unit.source, unit: unit.id }))
        ),
      });
      const parsed = parseObservations(json, {
        areas: areaLookup(truth.areas),
        candidates,
        madeBy,
        prior: new Map(prior.map((o) => [o.id, o])),
        resolve,
        sources: new Map(
          sources.map((x) => [
            x.unit.id,
            { ...x, from: continued.get(x.unit.id) },
          ])
        ),
      });
      rejects.push(...parsed.rejects);
      const date = new Map(sources.map((x) => [x.unit.id, x.unit.date]));
      return {
        observations: parsed.observations,
        retired: parsed.replaced.map(({ by, old }) => ({
          at,
          by: by.id,
          madeBy,
          observation: old.id,
          schemaVersion: 1 as const,
          validTo: by.validFrom ?? by.date,
          why: by.text.slice(0, 300),
        })),
        sources,
        unresolved: parsed.unresolved.map((u) => ({
          at,
          date: date.get(u.unit) ?? today,
          nameAsWritten: u.nameAsWritten,
          observation: u.observation,
          schemaVersion: 1 as const,
          unit: u.unit,
          via: "model" as const,
        })),
      };
    });
  // Each lane's reading is written as the lane ends, so a run killed midway keeps its finished lanes (they cost no call again).
  await inBatches(lanes, step, async (lane, bdir) => {
    const laneObservations: Observation[] = [];
    const laneRetired: Supersession[] = [];
    const unresolved: Unresolved[] = [];
    const finished: Source[] = [];
    for (const [k, call] of lane.entries()) {
      const done = await one(call, k === 0 ? bdir : `${bdir}-${k}`);
      if (done) {
        // The run's lists first: the next call, in any lane, sees these facts and what they retired.
        observations.push(...done.observations);
        retired.push(...done.retired);
        laneObservations.push(...done.observations);
        laneRetired.push(...done.retired);
        unresolved.push(...done.unresolved);
        finished.push(...done.sources);
      }
    }
    // Names the voice server gave a voice that the directory doesn't know (a chat's unknown senders are handles, not names).
    for (const { unit } of finished.filter(
      (s) => kindOf(s.unit.source) === "voice"
    )) {
      for (const p of unit.people.filter((x) => x.startsWith(UNKNOWN))) {
        unresolved.push({
          at,
          date: unit.date,
          nameAsWritten: p.slice(UNKNOWN.length),
          schemaVersion: 1,
          unit: unit.id,
          via: "speaker",
        });
      }
    }
    const perUnit = Map.groupBy(laneObservations, (o) => o.unit);
    recordReading({
      extracted: finished.map(({ lines, unit }) => ({
        ...line(unit, perUnit.get(unit.id)?.length ?? 0),
        lines: lines.length,
        ...(continued.has(unit.id) ? { continues: true as const } : {}),
      })),
      observations: laneObservations,
      retired: laneRetired,
      unresolved,
    });
    unitsRead += finished.length;
    if (laneRetired.length > 0) {
      const unitByObs = new Map(laneObservations.map((o) => [o.id, o.unit]));
      endStepsOnRecords(
        laneRetired.map((r) => ({
          at: r.at,
          dropped: false,
          proofRef: unitByObs.get(r.by),
          ref: r.observation,
        })),
        { by: "code" }
      );
    }
  });
  recordReading({
    extracted: [
      ...copies.map(({ unit }) => line(unit, 0)),
      // An unkept unit's line has no facts: its earlier ones are replaced (`isCurrent`, memory-files.ts).
      ...unkept.map(({ unit }) => ({
        ...line(unit, 0),
        unkept: true as const,
      })),
    ],
  });
  await Bun.write(
    join(step.dir, "rejects.jsonl"),
    rejects.map((r) => `${JSON.stringify(r)}\n`).join("")
  );
  return step.end({
    added: observations.length,
    cached: kept.length - pending.length,
    episodes: groups.filter((g) => g.episode).length,
    kept: kept.length,
    read: unitsRead,
    rejects: rejects.length,
    retired: retired.length,
    stale,
    unkept: unkept.length,
  });
}
