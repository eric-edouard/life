import { z } from "zod";

import { daysBefore } from "../../core/clock";
import type { Episode } from "../../records/episode";
import { LocalTime } from "../../records/episode";
import { EpisodeId, UnitId } from "../../records/fields";
import type { RawRef } from "../../records/matter-event";
import { ObservationId } from "../../records/observation";
import { parseTurnRef } from "../../voice-server/voice-turns";
import { deletionsNow, readCorrections } from "../corrections/corrections";
import { isGone, sourceRefOf } from "../corrections/deletions";
import { episodesNow, hiding, outdatedBy } from "../corrections/status-folds";
import { readEpisodeFiles } from "../episodes/read-episodes";
import {
  findIndexedObservation,
  findTurn,
  findUnit,
} from "../lookups/find-refs";
import { readFetch } from "../lookups/words";
import type { FreshRead } from "../matters/matter-support";
import { isQuoteFound, isQuoteIn } from "../matters/matter-support";
import { readPeople } from "../people/read-people";
import { parseRef } from "../refs/refs";
import { localDate, localTime, time } from "../time/zone-store";
import { readMessageById } from "../units/message-by-id";
import { kindOf } from "../units/sources";
import { voiceUnitId } from "../units/unit-ids";
import { messageLine, unitLines } from "../units/unit-lines";
import { spokenLines } from "../units/unit-words";

// What the observer reads again before a write rests on it (`observer-cites-what-it-searched`): a unit it opens, and
// any record it cites, as it is now, his deletions applied.

const isoDay = z.iso.date();
const windowFields = { from: isoDay.optional(), to: isoDay.optional() };

export const ReadRequest = z.discriminatedUnion("kind", [
  z.strictObject({
    /** A recording's part, in its local time. */
    from: LocalTime.optional(),
    kind: z.literal("unit"),
    to: LocalTime.optional(),
    unitId: z.string().min(1),
  }),
  z.strictObject({
    ...windowFields,
    kind: z.literal("search"),
    query: z.string().trim().min(1).max(200),
  }),
  z.strictObject({
    ...windowFields,
    kind: z.literal("payments"),
    query: z.string().trim().min(1).max(200).optional(),
  }),
  z.strictObject({ kind: z.literal("appointments") }),
  z
    .strictObject({
      kind: z.literal("matter"),
      person: z.string().trim().min(1).max(200).optional(),
      query: z.string().trim().min(1).max(200).optional(),
    })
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
  /^\((?:not found|nothing found|no words:|no conversation|no unit|\S+ is hidden: )/m;

/** What one read shows of a unit: hours of talk fit, a whole day's recording is read in parts (case matter-look-long-recording). */
const UNIT_READ_CHARS = 100_000;

/** A recording's `lines` between the read's `from` and `to`, up to what one read shows; `cutAt` says where it stopped. */
export function recordingPartOf(
  lines: readonly { at: string; line: string; ref: string }[],
  { from, to }: { from?: string; to?: string }
) {
  const part: { ref: string; text: string }[] = [];
  let used = 0;
  for (const l of lines) {
    const at = localTime(l.at);
    if (
      at < (from ?? "") ||
      (to !== undefined && at.slice(0, to.length) > to)
    ) {
      continue;
    }
    used += l.line.length + l.ref.length;
    if (used > UNIT_READ_CHARS) {
      return { cutAt: at, lines: part };
    }
    part.push({ ref: l.ref, text: l.line });
  }
  return { lines: part };
}

/** A unit's lines by their refs: a recording's turns (`spokenLines`), a chat's or mail's messages; none when gone. */
async function unitLinesNow(unitId: string) {
  const found = await findUnit(unitId);
  if ("why" in found || !found.unit) {
    return undefined;
  }
  const { unit } = found;
  const people = await readPeople();
  const isRecording = kindOf(unit.source) === "voice";
  const lines = isRecording
    ? (
        (await spokenLines([unit], people.resolve, people.truth)).get(
          unit.id
        ) ?? []
      ).map((l) => ({
        at: l.at,
        line: messageLine(time(l.at), people.nameOf(l.speaker), l.text),
        ref: l.ref,
        text: l.text,
      }))
    : (unitLines(unit, people)?.built.messages ?? []).map((m) => ({
        at: m.at,
        line: m.text,
        ref: sourceRefOf(unit.source, m.id),
        text: m.text,
      }));
  return { isRecording, lines: lines.filter((l) => l.ref.length > 0) };
}

/** The observer's `unit` read: a recording's lines each under its ref, any other unit's page as `fetch` shows it. */
export async function readUnitForObserver(
  req: Extract<ReadRequest, { kind: "unit" }>
): Promise<ObserverReadResult> {
  try {
    const unit = req.unitId.startsWith("unit_")
      ? await unitLinesNow(req.unitId)
      : undefined;
    if (unit?.isRecording === true) {
      return unit.lines.length === 0
        ? unavailable(req)
        : {
            // As shown, so words copied with their time and speaker are still found.
            fresh: Object.fromEntries(
              unit.lines.map((l) => [l.ref, { at: l.at, text: l.line }])
            ),
            payload: recordingPartOf(unit.lines, req),
            request: req,
            status: "ok",
          };
    }
    const text = await readFetch(req.unitId);
    if (FETCH_MISSING.test(text) || (!unit && req.unitId.startsWith("unit_"))) {
      return unavailable(req);
    }
    const fresh: Record<string, FreshRead> = {};
    for (const l of unit?.lines ?? []) {
      fresh[l.ref] = { at: l.at, text: l.text };
    }
    const turn = parseTurnRef(req.unitId);
    if (turn) {
      const found = await findTurn(req.unitId, turn);
      fresh[req.unitId] = { ...(found.found && { at: found.place.at }), text };
    }
    return {
      fresh,
      payload: {
        refs: Object.keys(fresh),
        text: text.slice(0, UNIT_READ_CHARS),
      },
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
  if (o === undefined || hiding(corrections, o.id).some((c) => !c.page)) {
    return undefined;
  }
  const lines = o.unit ? (await unitLinesNow(o.unit))?.lines : undefined;
  if (!(lines && lines.length > 0)) {
    return undefined;
  }
  const stands =
    o.superseded_by === null &&
    !outdatedBy(corrections).some((r) => r.observation === o.id);
  return {
    text: lines.map((l) => l.text).join("\n"),
    ...(stands && { summary: o.text }),
  };
}

/** A voice turn's own line, never the turns around it: its time is that line's alone. None once he deleted its recording's day. */
async function readTurnNow(
  ref: string,
  turn: NonNullable<ReturnType<typeof parseTurnRef>>
): Promise<FreshRead | undefined> {
  const found = await findTurn(ref, turn);
  if (!found.found) {
    return undefined;
  }
  const { at, conversation, offset } = found.place;
  if (isGone(voiceUnitId(conversation, localDate(at)), deletionsNow())) {
    return undefined;
  }
  const text = await readFetch(ref, offset, 1);
  return FETCH_MISSING.test(text) ? undefined : { at, text };
}

async function readSourceNow({
  at,
  ref,
}: Pick<RawRef, "at" | "ref">): Promise<FreshRead | undefined> {
  if (ObservationId.safeParse(ref).success) {
    return await readObservationNow(ref);
  }
  if (EpisodeId.safeParse(ref).success) {
    const ep = (await episodesAround(at)).find((e) => e.id === ref);
    return ep ? episodeRead(ep) : undefined;
  }
  // By `parseRef`'s kind, so mail refs with colons are never read as voice turns (`mail-source-read-as-voice-turn`).
  const key = parseRef(ref);
  if ("error" in key) {
    return undefined;
  }
  if (key.kind === "message") {
    const found = readMessageById(key);
    return found.found && found.kind === "message"
      ? { at: found.event.at, text: found.event.text }
      : undefined;
  }
  return key.kind === "turn" ? await readTurnNow(ref, key) : undefined;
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
