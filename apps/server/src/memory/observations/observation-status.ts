import { join } from "node:path";
import { linesOf } from "../../core/file-lines";
import { keptReader } from "../../core/file-read-cache";
import { filesIn } from "../../core/files";
import type { Correction } from "../../records/correction";
import { Extracted } from "../../records/extracted";
import { Observation } from "../../records/observation";
import { Supersession } from "../../records/supersession";
import { hiding } from "../corrections/corrections";
import {
  type Deletions,
  deletionsOf,
  isObservationDeleted,
  NO_DELETIONS,
} from "../corrections/deletions";
import { outdatedBy, type Retirement, retiredBy } from "../index/retirements";
import { runId } from "../runs/run-ids";
import { readAppendedList } from "../store/appended-reads";
import { EXTRACTED, OBSERVATIONS, SUPERSESSIONS } from "../store/memory-paths";
import {
  latestReading,
  readLiveUnits,
  standingReadings,
} from "../units/read-units";

/** Every observation, oldest month first (append-only files, read once per process, then their new lines: never mutate a row). */
export const readObservations = async () =>
  (await filesIn(OBSERVATIONS)).flatMap((n) =>
    readAppendedList(join(OBSERVATIONS, n), Observation)
  );

/** An observation as where it stands is decided (`isCurrent`), with its line in its month, blanks counted. */
export interface Origin extends Pick<Observation, "id" | "unit"> {
  madeBy: Pick<Observation["madeBy"], "run" | "unitHash">;
  n: number;
}

const originsIn = keptReader((path): Origin[] =>
  linesOf(path).flatMap((line, n) => {
    if (!line) {
      return [];
    }
    const { id, madeBy, unit } = Observation.parse(JSON.parse(line));
    return [
      { id, madeBy: { run: madeBy.run, unitHash: madeBy.unitHash }, n, unit },
    ];
  })
);

/** Each observation month's origins, by its file name: a month is read again only once it changed (`keptReader`). */
export const readOrigins = async () =>
  new Map(
    (await filesIn(OBSERVATIONS)).map((m) => [
      m,
      originsIn(join(OBSERVATIONS, m)),
    ])
  );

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

/**
 * Whether an observation is new since `at` (none: all are): no observation of `all` made by then cites its source line
 * (the exact message or transcript turn). A re-read (a prompt bump, a re-summarized chapter) cites the same lines, so
 * nothing in it is new; a chat-day that grew, or a recording transcribed again, has new lines.
 */
export function newSince(all: Observation[], at?: string) {
  const run = at ? runId(new Date(at)) : "";
  const cited = new Set(
    all.flatMap((o) => (o.madeBy.run <= run ? [o.source.ref] : []))
  );
  return (o: Observation) => !cited.has(o.source.ref);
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
 * The extraction, unit and supersession ledgers (with what his `outdated` corrections retire after them), with the
 * corrections (and the observations, else their origins) the caller already holds.
 */
export async function readObservationStatusInputs(
  corrections: Correction[],
  read?: Promise<Observation[]>
): Promise<ObservationStatusInputs> {
  const [live, observations] = await Promise.all([
    readLiveUnits(),
    read ?? readOrigins().then((months) => [...months.values()].flat()),
  ]);
  return observationStatusInputsOf({
    corrections,
    extracted: readAppendedList(EXTRACTED, Extracted),
    live,
    observations,
    supersessions: readAppendedList(SUPERSESSIONS, Supersession),
  });
}

/** One projection of the status ledgers, whether read from stored lines or the derived index. */
export function observationStatusInputsOf({
  corrections,
  extracted,
  live,
  observations,
  supersessions,
}: {
  corrections: Correction[];
  extracted: Extracted[];
  live: Set<string>;
  observations: Pick<Origin, "id" | "madeBy" | "unit">[];
  supersessions: Supersession[];
}): ObservationStatusInputs {
  const standing = standingReadings(extracted);
  const current = new Set(
    observations.flatMap((o) =>
      isCurrent({ live, standing }, o) ? [o.id] : []
    )
  );
  return {
    corrections,
    deleted: deletionsOf(corrections),
    live,
    retired: retiredBy([...supersessions, ...outdatedBy(corrections)], current),
    standing,
  };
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
  const everywhere = hid.find((c) => !c.page);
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
  const hiddenOn = hid.flatMap((c) => (c.page ? [c.page] : []));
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
  !(page && s.hiddenOn.includes(page));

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
