import type { Correction } from "../../records/correction";
import type { Episode } from "../../records/episode";
import type { Extracted } from "../../records/extracted";
import type { Observation } from "../../records/observation";
import type { Supersession } from "../../records/supersession";
import type { Deletions } from "./deletions";
import {
  deletionsOf,
  isHiddenUntilRedone,
  isObservationDeleted,
  NO_DELETIONS,
  shownKeyOf,
} from "./deletions";

// The status and deletion folds, pure: where an observation or an episode stands, from the ledgers a caller already
// holds. Every reader composes these; none copies a rule about `wrong`, `not-important`, `deleted` or `outdated`.
// When an observation stops being current: a newer one replaced it, or his word (an `outdated` correction) retired it,
// until his later Reopen of its matter (`matter-reopened`).

/** A correction that hides observations (`wrong`, `not-important`): everywhere, or on its `page` only. */
export const hides = (c: Correction) =>
  c.kind === "wrong" || c.kind === "not-important" ? c : null;

type Hider = NonNullable<ReturnType<typeof hides>>;

// ponytail: keyed by the list itself, so a list must not change after it is read (none does).
const hidersOf = new WeakMap<Correction[], Map<string, readonly Hider[]>>();

/** The owner's corrections hiding `id`, in his order: everywhere (no page), or on a page. Indexed once per list. */
export const hiding = (corrections: Correction[], id: string) => {
  let index = hidersOf.get(corrections);
  if (!index) {
    index = new Map();
    for (const h of corrections.flatMap((c) => hides(c) ?? [])) {
      for (const o of new Set(h.observations)) {
        index.set(o, [...(index.get(o) ?? []), h]);
      }
    }
    hidersOf.set(corrections, index);
  }
  return index.get(id) ?? [];
};

const RUN_TIME = /T(\d\d)-(\d\d)-(\d\d)/;
const runTimeOf = (run: string) => run.replace(RUN_TIME, "T$1:$2:$3");

/** Each episode as it stands: its line from the latest day that read it, with the units (and copies) of every day's line, in day order; never one the owner said is wrong or unimportant (an episode is on no page: any such correction hides it), nor one told from words deleted since it was built (unless `includeStale` is set for callers that strip its prose). */
export const episodesNow = (
  lines: Episode[],
  corrections: Correction[],
  { includeStale = false }: { includeStale?: boolean } = {}
) => {
  const deletions = deletionsOf(corrections);
  const gone = deletions.refs;
  return [...Map.groupBy(lines, (m) => m.id).values()].flatMap((ls) => {
    const m = ls.at(-1);
    if (m === undefined) {
      return [];
    }
    const all = (k: "copies" | "units") =>
      [...new Set(ls.flatMap((l) => l[k]))].filter((u) => !gone.has(u));
    const units = all("units");
    // Gone: he deleted the episode, every unit of it, or words its prose rests on (until redone after that deletion).
    return hiding(corrections, m.id).length > 0 ||
      gone.has(m.id) ||
      units.length === 0 ||
      (!includeStale &&
        isHiddenUntilRedone(
          shownKeyOf.episode(m.id),
          runTimeOf(m.madeBy.run),
          deletions
        ))
      ? []
      : [{ ...m, copies: all("copies"), units }];
  });
};

/** An observation as where it stands is decided (`isCurrent`), with its line in its month, blanks counted. */
export interface Origin extends Pick<Observation, "id" | "unit"> {
  madeBy: Pick<Observation["madeBy"], "run" | "unitHash">;
  n: number;
  /** The line it cites: a deletion of that line alone (a turn inside a chapter) reaches it. */
  source?: Observation["source"];
}

/**
 * True when `o`'s unit is live and `o` comes from one of that unit's standing readings (`standingReadings`), or
 * the unit has none: a unit read again, under another content hash or another prompt version, leaves its older facts
 * in the ledger, replaced; a unit gone (a conversation regrouped) or dropped (a code rule) leaves them all.
 */
export function isCurrent(
  { live, standing }: Pick<ObservationStatusInputs, "live" | "standing">,
  o: Pick<Origin, "madeBy" | "unit">
) {
  const l = standing.get(o.unit);
  return (
    live.has(o.unit) &&
    (!l ||
      l.some((e) => e.unitHash === o.madeBy.unitHash && e.run === o.madeBy.run))
  );
}

/** The ledgers that decide where an observation stands: the owner's corrections, each unit's standing readings, the supersessions. */
export interface ObservationStatusInputs {
  corrections: Correction[];
  /** What he deleted, as the reads apply it (`deletionsOf`); left out, nothing was deleted. */
  deleted?: Deletions;
  /** Cited only by lines of a section whose add-on is off (`frozenOnlyOf`); left out, none. */
  frozenOnly?: ReadonlySet<string>;
  live: Set<string>;
  retired: Map<string, Retirement>;
  /** Each unit's readings that stand (`standingReadings`), the latest last. */
  standing: Map<string, Extracted[]>;
}

/**
 * Where an observation stands: the one rule the index, the pages and the status reads go by. First match wins: `hidden`
 * (the owner said wrong or not important, everywhere), `gone` (its unit no longer exists or a code rule drops it now),
 * `replaced` (its unit was read again and the newer extraction counts), `retired` (a newer observation superseded it, or he said it is outdated: `by` itself; still indexed, with `by`, and still cited on a page, never new
 * there), `active`. `hiddenOn`: the pages the owner hid it on; it stays indexed. An observation is a model's reading,
 * its quote checked against the source: `active` does not mean verified.
 */
export function observationStatusOf(
  o: Observation,
  s: ObservationStatusInputs
) {
  // He deleted its words: gone, before anything else says where it stands.
  if (isObservationDeleted(o, s.deleted ?? NO_DELETIONS)) {
    return { state: "deleted" as const };
  }
  const hid = hiding(s.corrections, o.id);
  const everywhere = hid.find(
    (c) => typeof c.page !== "string" || c.page === ""
  );
  if (everywhere) {
    return {
      at: everywhere.at,
      correction: everywhere.kind,
      note: everywhere.note ?? null,
      state: "hidden" as const,
    };
  }
  if (!s.live.has(o.unit)) {
    return { state: "gone" as const };
  }
  if (!isCurrent(s, o)) {
    const l = latestReading(s.standing, o.unit);
    return {
      at: l?.at ?? null,
      by: l?.run ?? null,
      state: "replaced" as const,
    };
  }
  const hiddenOn = hid.flatMap((c) =>
    typeof c.page === "string" && c.page !== "" ? [c.page] : []
  );
  const r = s.retired.get(o.id);
  if (r) {
    return {
      at: r.at,
      by: r.by,
      hiddenOn,
      page: r.page,
      state: "retired" as const,
      validTo: r.validTo,
      why: r.why,
    };
  }
  return { hiddenOn, state: "active" as const };
}

type ObservationStatus = ReturnType<typeof observationStatusOf>;

/** Whether an observation in that state shows: in the index (no page), or on `page`. */
export const shows = (s: ObservationStatus, page?: string) =>
  (s.state === "active" || s.state === "retired") &&
  !(typeof page === "string" && page !== "" && s.hiddenOn.includes(page));

/** Whether only a section whose add-on is off cites `o` (`frozenOnlyOf`): each reader hides it through this, the steps that compute never ask. */
export const isCitedOnlyByFrozen = (
  o: Observation,
  s: ObservationStatusInputs
) => Boolean(s.frozenOnly?.has(o.id));

/** The observations that show in the index: neither hidden everywhere nor replaced. */
export const shownOf = (
  list: Observation[],
  statusInputs: ObservationStatusInputs
) => list.filter((o) => shows(observationStatusOf(o, statusInputs)));

/** The readings of each unit that stand, the latest last: its last line, and each before it while the later one `continues`. */
export const standingReadings = (ledger: Extracted[]) => {
  const standing = new Map<string, Extracted[]>();
  for (const e of ledger) {
    standing.set(
      e.unit,
      e.continues ? [...(standing.get(e.unit) ?? []), e] : [e]
    );
  }
  return standing;
};

/** A unit's latest reading: the last of its standing ones. */
export const latestReading = (
  standing: Map<string, Extracted[]>,
  unit: string
) => standing.get(unit)?.at(-1);

/** A supersession as `observationStatusOf` reads it: a line of supersessions.jsonl, or one his `outdated` correction retires (`outdatedBy`). `why` is null when either observation was deleted. */
export type Retirement = Omit<Supersession, "madeBy" | "why"> & {
  dropped?: true;
  why: string | null;
};

/**
 * Observations a newer one replaced (memory/supersessions.jsonl), or he said are outdated (`by` itself): id -> the first
 * retirement recorded whose `by` is still current (a replacement re-read away no longer retires anything).
 */
export const retiredBy = (list: Retirement[], current: Set<string>) =>
  new Map(
    list
      .filter((s) => current.has(s.by))
      .toReversed() // the first recorded wins: a later entry overwrites
      .map((s): [string, Retirement] => [s.observation, s])
  );

/**
 * What his `outdated` corrections retire (true then, not anymore), as extraction retires a fact later evidence closed:
 * kept as history, not wrong. `by` is the observation itself (no successor: readers of `by` skip it); `why` his words.
 * One his later `matter-reopened` pins is lifted (`reopenedAtOf`): the latest of his words on it wins.
 */
export const outdatedBy = (corrections: Correction[]): Retirement[] => {
  const reopened = reopenedAtOf(corrections);
  return corrections.flatMap((c) =>
    c.kind === "outdated"
      ? c.observations
          .filter(
            (id) => !(Date.parse(reopened.get(id) ?? "") > Date.parse(c.at))
          )
          .map((id) => ({
            at: c.at,
            by: id,
            observation: id,
            schemaVersion: 1 as const,
            validTo: c.at.slice(0, 10), // his word's UTC day (a local day needs zones.ts, which imports this file)
            why: c.note ?? "outdated",
            ...(c.outcome === "dropped" ? { dropped: true as const } : {}),
          }))
      : []
  );
};

/** When he last reopened each step (`matter-reopened`), by its ref: the latest of his Reopens pinning it. Pure. */
export const reopenedAtOf = (corrections: readonly Correction[]) =>
  new Map(
    corrections
      .flatMap((c) => {
        if (c.kind === "matter-reopened") {
          return c.steps.map((ref): [string, string] => [ref, c.at]);
        }
        if (c.kind === "observations-restored") {
          return c.observations.map((ref): [string, string] => [ref, c.at]);
        }
        return [];
      })
      .toSorted((a, b) => Date.parse(a[1]) - Date.parse(b[1])) // the latest last: it overwrites
  );

/** What an agent's report says: `agent:<name>`, or a mail from his agents' report senders (`isReportSender`, by handle). */
export const isAgentReportSpeaker =
  (isReportSender: (handle: string) => boolean) => (speaker: string) =>
    speaker.startsWith("agent:") ||
    (speaker.startsWith("unknown:") &&
      isReportSender(speaker.slice("unknown:".length)));

/**
 * His agents' reports are never a step he owes (his ruling of 5 Dec 2026): each to-do, promise or wait read from one is
 * retired as of its own instant, so its matter's card never asks it. Pure.
 */
export const agentReportsRetiredOf = (
  observations: readonly {
    at: string;
    id: string;
    speaker: string;
    type: string;
  }[],
  isReport: (speaker: string) => boolean
): Retirement[] =>
  observations
    .filter(
      (o) =>
        ["to_do", "promise", "waiting_on_someone"].includes(o.type) &&
        isReport(o.speaker)
    )
    .map((o) => ({
      at: o.at,
      by: o.id,
      observation: o.id,
      schemaVersion: 1 as const,
      validTo: o.at.slice(0, 10),
      why: "His agents' report: never a step he owes.",
    }));

/** The ids he hid (`wrong`, `not-important`, on any page) or deleted whole (`deleted` refs, by `refKeyOf`): the one "hidden" fold of episodes. */
export const hiddenIdsOf = (corrections: readonly Correction[]) =>
  new Set([
    ...corrections.flatMap((c) => hides(c)?.observations ?? []),
    ...deletionsOf(corrections).refs,
  ]);

/** The ids he said are wrong: the episodes a `wrong` points at, which `rereadAt` reads again. */
export const wrongIdsOf = (corrections: readonly Correction[]) =>
  corrections.flatMap((c) => (c.kind === "wrong" ? c.observations : []));

/**
 * The one builder of where observations stand, over the rows a caller read: his corrections, the live units, the
 * extraction ledger (oldest first), the supersessions, and the origins of the observations whose `by` may retire another.
 */
export function statusInputsOf({
  corrections,
  extracted,
  live,
  origins,
  supersessions,
}: {
  corrections: Correction[];
  extracted: Extracted[];
  live: Set<string>;
  origins: Pick<Origin, "id" | "madeBy" | "unit">[];
  supersessions: Supersession[];
}): ObservationStatusInputs {
  const standing = standingReadings(extracted);
  const current = new Set(
    origins.flatMap((o) => (isCurrent({ live, standing }, o) ? [o.id] : []))
  );
  return {
    corrections,
    deleted: deletionsOf(corrections),
    live,
    retired: retiredBy([...supersessions, ...outdatedBy(corrections)], current),
    standing,
  };
}
