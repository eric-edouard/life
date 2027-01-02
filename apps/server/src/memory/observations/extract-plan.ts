import { packed } from "../../core/lists";
import type { Episode } from "../../records/episode";
import { SEARCHABLE_AT } from "../../records/unit";
import { isActivity } from "../../sources/shared/contract";
import type { VoiceConversation } from "../../voice-server/voice-turns";
import { readBy } from "../episodes/read-episodes";
import type { Source } from "../units/quote-check";
import { kindOf } from "../units/sources";
import type { Verdicts } from "../units/unit-verdicts";
import { verdictOf } from "../units/unit-verdicts";
import type { Built } from "../units/units";

// Pure planning helpers for `extract.ts`: conversation readiness, episode grouping, budget splitting, lane ordering.

/** Characters of unit text per call: whole episodes, as many as fit. */
export const BUDGET = 40_000;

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
export const peopleOf = (g: Group) => [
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
      !(
        (typeof b.unit.drop === "string" && b.unit.drop !== "") ||
        copied.has(id)
      ) &&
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
export const groupSize = (g: { sources: Source[] }) =>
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
  const rank = (lane: T[]) =>
    lane[0] !== undefined ? (index.get(lane[0]) ?? 0) : 0;
  return [...lanes].toSorted((a, b) => rank(a) - rank(b));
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
