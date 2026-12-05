import { z } from "zod";
import { daysBefore } from "../core/clock";
import { type AttentionSource, LIFE_LINK } from "../records/attention";
import type { Episode } from "../records/episode";
import { EpisodeId, UnitId } from "../records/fields";
import { ObservationId } from "../records/observation";
import { type FreshRead, isQuoteIn } from "./attention-state";
import { sourceRefOf } from "./deletions";
import { findIndexedObservation, findMessage, findUnit } from "./find-refs";
import {
  episodesNow,
  hiding,
  readCorrections,
  readEpisodeFiles,
} from "./memory-files";
import { parseRef } from "./refs";
import { outdatedBy } from "./retirements";
import { kindOf } from "./sources";
import { readPeople } from "./who";
import { fetchOf, spokenLines, unitLines } from "./words";

// What the observer reads again before a write rests on it (case observer-cites-what-it-searched): a unit it opens, and
// any record it cites, as it is now, his deletions applied. Only an episode is a record verified by its id; every
// other source is text its quote must be found in.

const isoDay = z.iso.date();

export const ReadRequest = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("unit"), unitId: z.string().min(1) }).strict(),
  z
    .object({
      from: isoDay.optional(),
      kind: z.literal("search"),
      query: z.string().trim().min(1).max(200),
      to: isoDay.optional(),
    })
    .strict(),
  z
    .object({
      from: isoDay.optional(),
      kind: z.literal("payments"),
      query: z.string().trim().min(1).max(200).optional(),
      to: isoDay.optional(),
    })
    .strict(),
  z.object({ kind: z.literal("appointments") }).strict(),
  z
    .object({
      kind: z.literal("matter"),
      person: z.string().trim().min(1).max(200).optional(),
      query: z.string().trim().min(1).max(200).optional(),
    })
    .strict()
    .refine((r) => r.query !== undefined || r.person !== undefined),
]);
export type ReadRequest = z.infer<typeof ReadRequest>;

export interface ObserverReadResult {
  /** FreshRead entries verified by this read, keyed by canonical `sourceRef`. */
  fresh: Record<string, FreshRead>;
  payload?: unknown;
  request: ReadRequest;
  status: "ok" | "unavailable";
}

export const unavailable = (request: ReadRequest): ObserverReadResult => ({
  fresh: {},
  request,
  status: "unavailable",
});

const FETCH_MISSING =
  /^\((?:not found|nothing found|no words:|no conversation|no unit)/m;

const isTurnRef = (id: string) => id.includes(":") && id.includes("@");

/** A unit's lines by their refs, as extraction reads them: a recording's turns (`spokenLines`), a chat's or mail's messages; none when it is gone. */
async function unitLinesNow(unitId: string) {
  const found = await findUnit(unitId);
  if ("why" in found || !found.unit) {
    return;
  }
  const { unit } = found;
  const people = await readPeople();
  const lines =
    kindOf(unit.source) === "voice"
      ? ((await spokenLines([unit], people.resolve, people.truth)).get(
          unit.id
        ) ?? [])
      : (unitLines(unit, people)?.built.messages ?? []).map((m) => ({
          ref: sourceRefOf(unit.source, m.id),
          text: m.text,
        }));
  return lines.filter((l) => l.ref.length > 0);
}

/** The observer's `unit` read: its page as `fetch` shows it, and each of its lines read fresh under its ref. */
export async function readUnitForObserver(
  req: Extract<ReadRequest, { kind: "unit" }>
): Promise<ObserverReadResult> {
  try {
    const text = await fetchOf(req.unitId);
    if (FETCH_MISSING.test(text)) {
      return unavailable(req);
    }
    const fresh: Record<string, FreshRead> = {};
    if (req.unitId.startsWith("unit_")) {
      const lines = await unitLinesNow(req.unitId);
      if (!lines) {
        return unavailable(req);
      }
      for (const l of lines) {
        fresh[l.ref] = { text: l.text };
      }
    } else if (isTurnRef(req.unitId)) {
      fresh[req.unitId] = { text };
    }
    return {
      fresh,
      payload: { sourceRefs: Object.keys(fresh), text: text.slice(0, 12_000) },
      request: req,
      status: "ok",
    };
  } catch {
    return unavailable(req);
  }
}

/** The episodes as they stand (`episodesNow`, his deletions and corrections applied) on the days around `at`. */
async function episodesAround(at: string) {
  const day = at.slice(0, 10);
  const lines = await readEpisodeFiles([
    daysBefore(day, 1),
    day,
    daysBefore(day, -1),
  ]);
  return episodesNow(
    lines.map((l) => l.line),
    readCorrections()
  );
}

const episodeRead = (ep: Episode): FreshRead => ({
  text: `${ep.title}. ${ep.what}`,
  verifiedRecord: true,
});

/**
 * The record a cited source names, read again now; none when it is gone or unreadable. A message or voice turn from its
 * source and an observation through the unit it was read from (a quote may run across its lines) and, while it
 * stands, its own words, as text; an episode
 * as it stands (`episodesNow`) on the days around `at`, verified by its id. A source unreadable now (the voice server
 * down) fails only the write citing it, never the look.
 */
export const readSourceAgain = (
  cited: Pick<AttentionSource, "at" | "sourceRef">
): Promise<FreshRead | undefined> =>
  readSourceNow(cited).catch(() => undefined);

/** An observation through its unit's lines and, while it stands, its own words; none when he deleted it or said it is wrong. */
async function readObservationNow(id: string): Promise<FreshRead | undefined> {
  // His corrections read live: the index lags them until its next rebuild.
  const corrections = readCorrections();
  const o = findIndexedObservation(id);
  if (!o || hiding(corrections, o.id).some((c) => !c.page)) {
    return;
  }
  const lines = o.unit ? await unitLinesNow(o.unit) : undefined;
  if (!(lines && lines.length > 0)) {
    return;
  }
  // Its own words too while it stands, like an episode's; a retired or outdated one only through its unit's lines.
  const stands =
    o.superseded_by === null &&
    !outdatedBy(corrections).some((r) => r.observation === o.id);
  const own = stands ? [o.text] : [];
  return { text: [...own, ...lines.map((l) => l.text)].join("\n") };
}

async function readSourceNow({
  at,
  sourceRef,
}: Pick<AttentionSource, "at" | "sourceRef">): Promise<FreshRead | undefined> {
  if (ObservationId.safeParse(sourceRef).success) {
    return readObservationNow(sourceRef);
  }
  if (EpisodeId.safeParse(sourceRef).success) {
    const ep = (await episodesAround(at)).find((e) => e.id === sourceRef);
    return ep ? episodeRead(ep) : undefined;
  }
  if (isTurnRef(sourceRef)) {
    const read = await readUnitForObserver({ kind: "unit", unitId: sourceRef });
    const text = read.fresh[sourceRef]?.text;
    return text === undefined ? undefined : { text };
  }
  const ref = parseRef(sourceRef);
  if ("error" in ref || ref.kind !== "message") {
    return;
  }
  const found = findMessage(ref);
  return found.found && found.kind === "message"
    ? { text: found.event.text }
    : undefined;
}

type Readable = [ref: string, read: FreshRead];
type ReadUnit = (
  req: Extract<ReadRequest, { kind: "unit" }>
) => Promise<ObserverReadResult>;
interface UnitCited {
  at?: unknown;
  quote?: unknown;
  sourceRef?: unknown;
}

/** A source's ref without a card link's `life:`. */
const refOf = (source: unknown) => {
  const r = (source as UnitCited | null)?.sourceRef;
  return typeof r === "string" ? r.replace(LIFE_LINK, "") : undefined;
};

/**
 * What each unit the writes cite can be cited as, by its id: its lines (from the run's reads when it opened it, else
 * read now) and the episodes holding it around the source's `at` (a matter carried from the old store cites a unit with
 * its episode's words).
 */
async function citableOfUnits(
  sources: readonly unknown[],
  reads: readonly ObserverReadResult[],
  readUnit: ReadUnit,
  readInRun: ReadonlyMap<string, FreshRead>
): Promise<Map<string, readonly Readable[]>> {
  const opened = new Map(
    reads.flatMap((r) =>
      r.request.kind === "unit" && r.status === "ok"
        ? [[r.request.unitId, r] as const]
        : []
    )
  );
  const cited = new Map<string, string>();
  for (const x of sources) {
    const ref = refOf(x);
    const { at, quote } = (x ?? {}) as UnitCited;
    if (
      ref &&
      UnitId.safeParse(ref).success &&
      !readInRun.has(ref) &&
      typeof at === "string" &&
      typeof quote === "string"
    ) {
      cited.set(ref, cited.get(ref) ?? at);
    }
  }
  const citable = await Promise.all(
    [...cited].map(async ([unitId, at]) => {
      const [read, episodes] = await Promise.all([
        opened.get(unitId) ?? readUnit({ kind: "unit", unitId }),
        episodesAround(at).catch(() => []),
      ]);
      return [
        unitId,
        [
          ...Object.entries(read.fresh),
          ...episodes
            .filter((e) => e.units.includes(unitId))
            .map((e): Readable => [e.id, episodeRead(e)]),
        ],
      ] as const;
    })
  );
  return new Map(citable);
}

/**
 * A source citing a whole unit (never a stored source: units are rebuilt) as what of it its quote is in, its line or
 * its episode (`citableOfUnits`), that read into `readInRun`; else as given. An item it was handed by its unit stays
 * as given.
 */
function citedAsOf(
  source: unknown,
  citable: ReadonlyMap<string, readonly Readable[]>,
  readInRun: Map<string, FreshRead>
) {
  const s = source as UnitCited | null;
  const ref = refOf(source) ?? "";
  const quote = s?.quote;
  const found =
    typeof quote === "string" && !readInRun.has(ref)
      ? citable
          .get(ref)
          ?.find(([, f]) => f.text !== undefined && isQuoteIn(quote, f.text))
      : undefined;
  if (!found) {
    return source;
  }
  readInRun.set(...found);
  return { ...s, sourceRef: found[0] };
}

/** The model's writes with each source citing a whole unit given as what of it its quote is in (`citedAsOf`), an upsert's `primary` with it, before any check. */
export async function citeUnitLines<
  T extends { resolves?: unknown[]; upserts?: unknown[] },
>(
  turn: T | undefined,
  reads: readonly ObserverReadResult[],
  readUnit: ReadUnit,
  readInRun: Map<string, FreshRead>
): Promise<T | undefined> {
  const writes = [...(turn?.resolves ?? []), ...(turn?.upserts ?? [])];
  const sourcesOf = (w: unknown) => {
    const x = (w as { sources?: unknown } | null)?.sources;
    return Array.isArray(x) ? (x as unknown[]) : undefined;
  };
  const citable = await citableOfUnits(
    writes.flatMap((w) => sourcesOf(w) ?? []),
    reads,
    readUnit,
    readInRun
  );
  const withCited = (list: unknown[] | undefined) =>
    list?.map((write) => {
      const given = sourcesOf(write);
      if (!given) {
        return write;
      }
      const w = write as { primary?: unknown };
      const sources = given.map((x) => citedAsOf(x, citable, readInRun));
      const primary = given.findIndex(
        (x, i) =>
          sources[i] !== x &&
          typeof w.primary === "string" &&
          refOf(x) === w.primary.replace(LIFE_LINK, "")
      );
      return {
        ...w,
        sources,
        ...(primary >= 0 && { primary: refOf(sources[primary]) }),
      };
    });
  return (
    turn && {
      ...turn,
      resolves: withCited(turn.resolves),
      upserts: withCited(turn.upserts),
    }
  );
}
