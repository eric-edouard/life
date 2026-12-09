import { z } from "zod";
import { daysBefore } from "../../core/clock";
import type { Episode } from "../../records/episode";
import { EpisodeId, UnitId } from "../../records/fields";
import {
  LIFE_LINK,
  type MatterResolve,
  type MatterSource,
  type MatterUpsert,
} from "../../records/matter-version";
import { ObservationId } from "../../records/observation";
import { parseTurnRef } from "../../sources/voice-server/voice-turns";
import { sourceRefOf } from "../deletions";
import { findIndexedObservation, findUnit } from "../find-refs";
import {
  episodesNow,
  hiding,
  readCorrections,
  readEpisodeFiles,
} from "../memory-files";
import { findMessage } from "../message-by-id";
import { parseRef } from "../refs";
import { outdatedBy } from "../retirements";
import { kindOf } from "../sources";
import { spokenLines } from "../unit-words";
import { readPeople } from "../who";
import { fetchOf, unitLines } from "../words";
import { type FreshRead, isQuoteFound, isQuoteIn } from "./matter-support";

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
    } else if (parseTurnRef(req.unitId)) {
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

/** An episode read as it stands: a record verified by its id, with Life's summary of it. */
const episodeRead = (ep: Episode): FreshRead => ({
  record: "derived",
  summary: `${ep.title}. ${ep.what}`,
});

/**
 * The record a cited source names, read again now; none when it is gone or unreadable. A message or voice turn from its
 * source and an observation through the unit it was read from (a quote may run across its lines), as text, with its
 * own text as Life's summary while it stands; an episode as it stands (`episodesNow`, on the days around `at`),
 * verified by its id. A source unreadable now (the voice server down) fails only the write citing it, never the look.
 */
export const readSourceAgain = (
  cited: Pick<MatterSource, "at" | "sourceRef">
): Promise<FreshRead | undefined> =>
  readSourceNow(cited).catch(() => undefined);

/** An observation through its unit's lines, with its own text as Life's summary while it stands; none when he deleted it or said it is wrong. */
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
  // Its own text while it stands, like an episode's summary; a retired or outdated one only through its unit's lines.
  const stands =
    o.superseded_by === null &&
    !outdatedBy(corrections).some((r) => r.observation === o.id);
  return {
    text: lines.map((l) => l.text).join("\n"),
    ...(stands && { summary: o.text }),
  };
}

async function readSourceNow({
  at,
  sourceRef,
}: Pick<MatterSource, "at" | "sourceRef">): Promise<FreshRead | undefined> {
  if (ObservationId.safeParse(sourceRef).success) {
    return readObservationNow(sourceRef);
  }
  if (EpisodeId.safeParse(sourceRef).success) {
    const ep = (await episodesAround(at)).find((e) => e.id === sourceRef);
    return ep ? episodeRead(ep) : undefined;
  }
  if (parseTurnRef(sourceRef)) {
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

/** What a cited unit can be cited as: a ref and its read. */
type Readable = [ref: string, read: FreshRead];
type ReadUnit = (
  req: Extract<ReadRequest, { kind: "unit" }>
) => Promise<ObserverReadResult>;
/** The writes of an observer turn, parsed: what `citeUnitLines` and `withoutLifeQuotes` rewrite. */
export interface CitingWrites {
  resolves: MatterResolve[];
  upserts: MatterUpsert[];
}

/**
 * What each unit the writes cite can be cited as, by its id: its lines (from the run's reads when it opened it, else
 * read now) and the episodes holding it around the source's `at` (a matter carried from the old store cites a unit with
 * its episode's words).
 */
async function citableOfUnits(
  sources: readonly MatterSource[],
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
  for (const { at, quote, sourceRef } of sources) {
    if (
      quote !== undefined &&
      UnitId.safeParse(sourceRef).success &&
      !readInRun.has(sourceRef)
    ) {
      cited.set(sourceRef, cited.get(sourceRef) ?? at);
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
  source: MatterSource,
  citable: ReadonlyMap<string, readonly Readable[]>,
  readInRun: Map<string, FreshRead>
): MatterSource {
  const { quote, sourceRef } = source;
  const found =
    quote !== undefined && !readInRun.has(sourceRef)
      ? citable.get(sourceRef)?.find(([, read]) => isQuoteFound(quote, read))
      : undefined;
  if (!found) {
    return source;
  }
  readInRun.set(...found);
  return { ...source, sourceRef: found[0] };
}

/** The writes with each source citing a whole unit given as what of it its quote is in (`citedAsOf`), an upsert's `primary` with it, before any check. */
export async function citeUnitLines(
  writes: CitingWrites,
  reads: readonly ObserverReadResult[],
  readUnit: ReadUnit,
  readInRun: Map<string, FreshRead>
): Promise<CitingWrites> {
  const citable = await citableOfUnits(
    [...writes.resolves, ...writes.upserts].flatMap((w) => w.sources),
    reads,
    readUnit,
    readInRun
  );
  const citedOf = (sources: MatterSource[]) =>
    sources.map((x) => citedAsOf(x, citable, readInRun));
  return {
    resolves: writes.resolves.map((r) => ({
      ...r,
      sources: citedOf(r.sources),
    })),
    upserts: writes.upserts.map((u) => {
      const sources = citedOf(u.sources);
      const i = u.sources.findIndex(
        (x, j) =>
          sources[j] !== x && x.sourceRef === u.primary?.replace(LIFE_LINK, "")
      );
      return {
        ...u,
        sources,
        ...(i >= 0 && { primary: sources[i]?.sourceRef }),
      };
    }),
  };
}

/**
 * The writes with each quote kept only where it is someone's own words as read in this run: a quote found only in
 * Life's summary (an episode's, an observation's text) is dropped, the source then resting on its record, read now as
 * it stands, by its ref alone (marked so in `readInRun`; .claude/rules/memory.md, "Reading"). Run after every cited
 * source is read and before the check.
 */
export function withoutLifeQuotes(
  writes: CitingWrites,
  readInRun: Map<string, FreshRead>
): CitingWrites {
  const kept = (s: MatterSource): MatterSource => {
    const read = readInRun.get(s.sourceRef);
    if (
      s.quote === undefined ||
      read?.summary === undefined ||
      (read.text !== undefined && isQuoteIn(s.quote, read.text)) ||
      !isQuoteIn(s.quote, read.summary)
    ) {
      return s;
    }
    readInRun.set(s.sourceRef, { ...read, record: "derived" });
    const { quote: _, ...source } = s;
    return source;
  };
  return {
    resolves: writes.resolves.map((r) => ({
      ...r,
      sources: r.sources.map(kept),
    })),
    upserts: writes.upserts.map((u) => ({
      ...u,
      sources: u.sources.map(kept),
    })),
  };
}
