import { z } from "zod";
import { daysBefore } from "../../core/clock";
import type { Episode } from "../../records/episode";
import { EpisodeId, UnitId } from "../../records/fields";
import type { RawRef } from "../../records/matter-event";
import { ObservationId } from "../../records/observation";
import { parseTurnRef } from "../../sources/voice-server/voice-turns";
import { readCorrections } from "../corrections/corrections";
import { sourceRefOf } from "../corrections/deletions";
import { episodesNow, hiding, outdatedBy } from "../corrections/status-folds";
import { readEpisodeFiles } from "../episodes/read-episodes";
import { readPeople } from "../people/read-people";
import { findIndexedObservation, findUnit } from "../reads/find-refs";
import { readFetch } from "../reads/words";
import { parseRef } from "../refs/refs";
import { findMessage } from "../units/message-by-id";
import { kindOf } from "../units/sources";
import { unitLines } from "../units/unit-lines";
import { spokenLines } from "../units/unit-words";
import type { FreshRead } from "./matter-support";
import { isQuoteFound, isQuoteIn } from "./matter-support";

// What the observer reads again before a write rests on it (`observer-cites-what-it-searched`): a unit it opens, and
// any record it cites, as it is now, his deletions applied.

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
  /** FreshRead entries verified by this read, keyed by canonical ref. */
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

/** A unit's lines by their refs: a recording's turns (`spokenLines`), a chat's or mail's messages; none when gone. */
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
    const text = await readFetch(req.unitId);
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
      payload: { refs: Object.keys(fresh), text: text.slice(0, 12_000) },
      request: req,
      status: "ok",
    };
  } catch {
    return unavailable(req);
  }
}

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
  record: "derived",
  summary: `${ep.title}. ${ep.what}`,
});

/** Reads a cited record again now; none when gone or unreadable (fails only the write citing it). */
export const readSourceAgain = (
  cited: Pick<RawRef, "at" | "ref">
): Promise<FreshRead | undefined> =>
  readSourceNow(cited).catch(() => undefined);

async function readObservationNow(id: string): Promise<FreshRead | undefined> {
  const corrections = readCorrections();
  const o = findIndexedObservation(id);
  if (!o || hiding(corrections, o.id).some((c) => !c.page)) {
    return;
  }
  const lines = o.unit ? await unitLinesNow(o.unit) : undefined;
  if (!(lines && lines.length > 0)) {
    return;
  }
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
  ref,
}: Pick<RawRef, "at" | "ref">): Promise<FreshRead | undefined> {
  if (ObservationId.safeParse(ref).success) {
    return readObservationNow(ref);
  }
  if (EpisodeId.safeParse(ref).success) {
    const ep = (await episodesAround(at)).find((e) => e.id === ref);
    return ep ? episodeRead(ep) : undefined;
  }
  // Parse ref before voice-turn fallback so mail refs with colons are never read as voice turns (`mail-source-read-as-voice-turn`).
  const parsed = parseRef(ref);
  if (!("error" in parsed)) {
    if (parsed.kind !== "message") {
      return;
    }
    const found = findMessage(parsed);
    return found.found && found.kind === "message"
      ? { text: found.event.text }
      : undefined;
  }
  if (parseTurnRef(ref)) {
    const read = await readUnitForObserver({ kind: "unit", unitId: ref });
    const text = read.fresh[ref]?.text;
    return text === undefined ? undefined : { text };
  }
}

type Readable = [ref: string, read: FreshRead];
type ReadUnit = (
  req: Extract<ReadRequest, { kind: "unit" }>
) => Promise<ObserverReadResult>;

async function citableOfUnits(
  refs: readonly RawRef[],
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
  for (const { at, quote, ref } of refs) {
    if (
      quote !== undefined &&
      UnitId.safeParse(ref).success &&
      !readInRun.has(ref)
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

/** Rewrites whole-unit citations (`unit_…`) to the specific line or episode whose text holds the quote (`observer-cites-a-unit`). */
export async function citeUnitRefs(
  refs: readonly RawRef[],
  reads: readonly ObserverReadResult[],
  readUnit: ReadUnit,
  readInRun: Map<string, FreshRead>
): Promise<RawRef[]> {
  const citable = await citableOfUnits(refs, reads, readUnit, readInRun);
  return refs.map((s) => {
    const found =
      s.quote !== undefined && !readInRun.has(s.ref)
        ? citable
            .get(s.ref)
            ?.find(([, read]) => isQuoteFound(s.quote as string, read))
        : undefined;
    if (!found) {
      return s;
    }
    readInRun.set(...found);
    return { ...s, ref: found[0] };
  });
}

/** Strips any quote found only in Life's summary, marking the read `derived` (`summary-quote-not-raw`). */
export function withoutLifeQuotesOn(
  refs: readonly RawRef[],
  readInRun: Map<string, FreshRead>
): RawRef[] {
  return refs.map((s) => {
    const read = readInRun.get(s.ref);
    if (
      s.quote === undefined ||
      read?.summary === undefined ||
      (read.text !== undefined && isQuoteIn(s.quote, read.text)) ||
      !isQuoteIn(s.quote, read.summary)
    ) {
      return s;
    }
    readInRun.set(s.ref, { ...read, record: "derived" });
    const { quote: _, ...rest } = s;
    return rest;
  });
}

/** Re-reads any cited ref not yet in `readInRun` via `readSource` (`observer-cites-what-it-searched`, `attention-closure-on-stored-text`). */
export async function rereadCitedRefs(
  refs: readonly RawRef[],
  skipStored: ReadonlySet<string>,
  readInRun: Map<string, FreshRead>,
  readSource: (
    cited: Pick<RawRef, "at" | "ref">
  ) => Promise<FreshRead | undefined>
) {
  const todo = new Map<string, RawRef>();
  for (const s of refs) {
    if (!(readInRun.has(s.ref) || skipStored.has(s.ref))) {
      todo.set(s.ref, s);
    }
  }
  const results = await Promise.all(
    [...todo.values()].map(async (s) => [s.ref, await readSource(s)] as const)
  );
  for (const [ref, fresh] of results) {
    if (fresh) {
      readInRun.set(ref, fresh);
    }
  }
}
