import { z } from "zod";
import { daysBefore } from "../core/clock";
import { type AttentionSource, LIFE_LINK } from "../records/attention";
import { EpisodeId } from "../records/fields";
import { ObservationId } from "../records/observation";
import { type FreshRead, isQuoteIn } from "./attention-state";
import { sourceRefOf } from "./deletions";
import { findIndexedObservation, findMessage, findUnit } from "./find-refs";
import { episodesNow, readCorrections, readEpisodeFiles } from "./memory-files";
import { parseRef } from "./refs";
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

/**
 * The record a cited source names, read again now; none when it is gone or unreadable. A message or voice turn from its
 * source and an observation through the unit it was read from (a quote may run across its lines), as text; an episode
 * as it stands (`episodesNow`) on the days around `at`, verified by its id. A source unreadable now (the voice server
 * down) fails only the write citing it, never the look.
 */
export const readSourceAgain = (
  cited: Pick<AttentionSource, "at" | "sourceRef">
): Promise<FreshRead | undefined> =>
  readSourceNow(cited).catch(() => undefined);

async function readSourceNow({
  at,
  sourceRef,
}: Pick<AttentionSource, "at" | "sourceRef">): Promise<FreshRead | undefined> {
  if (ObservationId.safeParse(sourceRef).success) {
    const unitId = findIndexedObservation(sourceRef)?.unit;
    const lines = unitId ? await unitLinesNow(unitId) : undefined;
    return lines && lines.length > 0
      ? { text: lines.map((l) => l.text).join("\n") }
      : undefined;
  }
  if (EpisodeId.safeParse(sourceRef).success) {
    const day = at.slice(0, 10);
    const lines = await readEpisodeFiles([
      daysBefore(day, 1),
      day,
      daysBefore(day, -1),
    ]);
    const ep = episodesNow(
      lines.map((l) => l.line),
      readCorrections()
    ).find((e) => e.id === sourceRef);
    return ep
      ? { text: `${ep.title}. ${ep.what}`, verifiedRecord: true }
      : undefined;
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

/** The lines of each unit the run opened (`reads`), by its id. */
const openedUnitsOf = (reads: readonly ObserverReadResult[]) =>
  new Map(
    reads.flatMap((r) =>
      r.request.kind === "unit" && r.status === "ok"
        ? [[r.request.unitId, Object.entries(r.fresh)] as const]
        : []
    )
  );

/**
 * A source citing a whole unit the run opened (never a stored source: units are rebuilt) as the line of it its quote is
 * in, that line read into `readInRun`; else as given. An item it was handed by its unit stays as given.
 */
function lineCitedOf(
  source: unknown,
  opened: ReturnType<typeof openedUnitsOf>,
  readInRun: Map<string, FreshRead>
) {
  const s = source as { quote?: unknown; sourceRef?: unknown } | null;
  const ref =
    typeof s?.sourceRef === "string" ? s.sourceRef.replace(LIFE_LINK, "") : "";
  const quote = s?.quote;
  const line =
    typeof quote === "string" && !readInRun.has(ref)
      ? opened
          .get(ref)
          ?.find(([, f]) => f.text !== undefined && isQuoteIn(quote, f.text))
      : undefined;
  if (!line) {
    return source;
  }
  readInRun.set(...line);
  return { ...s, sourceRef: line[0] };
}

/** The model's writes with each source citing a whole unit it opened given as its line (`lineCitedOf`), an upsert's `primary` with it, before any check. */
export function citeUnitLines<
  T extends { resolves?: unknown[]; upserts?: unknown[] },
>(
  turn: T | undefined,
  reads: readonly ObserverReadResult[],
  readInRun: Map<string, FreshRead>
): T | undefined {
  const opened = openedUnitsOf(reads);
  const withLines = (writes: unknown[] | undefined) =>
    writes?.map((write) => {
      const w = write as { primary?: unknown; sources?: unknown } | null;
      if (!Array.isArray(w?.sources)) {
        return write;
      }
      const sources = w.sources.map((x) => lineCitedOf(x, opened, readInRun));
      const linkOf = (r: unknown) =>
        typeof r === "string" ? r.replace(LIFE_LINK, "") : undefined;
      const primary = w.sources.findIndex(
        (x, i) =>
          sources[i] !== x &&
          linkOf((x as { sourceRef: string }).sourceRef) === linkOf(w.primary)
      );
      return {
        ...w,
        sources,
        ...(primary >= 0 && {
          primary: (sources[primary] as { sourceRef: string }).sourceRef,
        }),
      };
    });
  return (
    turn && {
      ...turn,
      resolves: withLines(turn.resolves),
      upserts: withLines(turn.upserts),
    }
  );
}
