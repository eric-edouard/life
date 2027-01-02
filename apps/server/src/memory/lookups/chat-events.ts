import { clock, DAY, daysBefore } from "../../core/clock";
import { isNextPageKnown } from "../../core/lists";
import { withSettingsSnapshot } from "../../core/settings";
import type { SourceEvent } from "../../records/source";
import { chatGroups, eventKey } from "../../records/source";
import type { Descriptor } from "../../sources/shared/contract";
import {
  chatHeldOf,
  isWithThemAlone,
  readChatUnitFiles,
  readPersonUnitFiles,
} from "../people/person-units";
import type { People } from "../people/read-people";
import type { TitledChat } from "../people/titled-chats";
import { readChatsTitled } from "../people/titled-chats";
import {
  dayRanges,
  localDate,
  readZones,
  wall,
  windowRanges,
} from "../time/zone-store";
import type { DayRange, InstantRange } from "../time/zone-time";
import { inRanges } from "../time/zone-time";
import type { SourceReader, Tables } from "../units/sources";
import {
  chatKeyNormalizerOf,
  enabledSources,
  sourceByName,
} from "../units/sources";
import { isLifeOutput, UNKNOWN } from "../units/units";

// Reading chat messages from their sources for `read_chat_history` (`readChatsPage`, words.ts): a range of days, or one person's.

/** How many messages a page of `read_chat_history` holds. */
export const PAGE = 200;

/** The messages from `start` to `end` (exclusive), Life's own output left out, oldest first. */
export const between = (events: SourceEvent[], start: Date, end: Date) =>
  withSettingsSnapshot(() => {
    const from = start.toISOString();
    const until = end.toISOString();
    return events
      .filter((e) => e.at >= from && e.at < until && !isLifeOutput(e))
      .sort((a, b) => a.at.localeCompare(b.at));
  });

/** Splits an optional `<source>:<chat>` continuation target into its bare chat key, source name, and single-source reader map. */
export const scopedChatTargetOf = (
  chat: string | undefined,
  sources: Partial<Tables["CHATS"]>
): {
  chat: string | undefined;
  source?: string;
  sources: Partial<Tables["CHATS"]>;
} => {
  const colon = chat?.indexOf(":") ?? -1;
  const source = colon > 0 && chat !== undefined ? chat.slice(0, colon) : "";
  if (chat === undefined || sourceByName(source) === undefined) {
    return { chat, sources };
  }
  const key = chat.slice(colon + 1);
  const reader = key === "" ? undefined : sources[source];
  return {
    chat: key,
    source,
    sources: reader === undefined ? {} : { [source]: reader },
  };
};

/** Source-backed chat reads: the explicit end is exclusive, including backward pagination. */
export function readChatHistory(
  range: DayRange,
  sources: Partial<Tables["CHATS"]>,
  days?: number,
  chat?: string
) {
  const end =
    typeof range.to === "string" && range.to !== ""
      ? new Date(range.to)
      : clock();
  const start =
    typeof range.from === "string" && range.from !== ""
      ? new Date(range.from)
      : new Date(
          days === undefined ? 0 : Math.max(0, end.getTime() - days * DAY)
        );
  const failed: string[] = [];
  const events = Object.entries(sources).flatMap(([name, read]) => {
    try {
      const scoped = chat === undefined ? undefined : read?.readChat;
      if (scoped !== undefined && chat !== undefined) {
        return scoped(chat, start, end);
      }
      return read?.(start, end) ?? [];
    } catch {
      failed.push(name);
      return [];
    }
  });
  return { end, events: between(events, start, end), failed, start };
}

const readTitledFallback = (
  o: { chat?: string; who?: string },
  known: string | undefined,
  first: ReturnType<typeof readChatHistory>,
  ctx: {
    activeSources: Partial<Tables["CHATS"]>;
    isHistoricalBefore: boolean;
    limit: Date;
    liveSources: readonly Descriptor[];
  }
): { discoveryFailed: Set<string>; titled: TitledChat[] } => {
  const discoveryFailed = new Set<string>();
  const titled =
    typeof o.who === "string" &&
    o.who !== "" &&
    (typeof known !== "string" || known === "") &&
    first.events.length === 0
      ? readChatsTitled(o.who, Object.keys(ctx.activeSources), o.chat, {
          before: ctx.limit,
          failed: discoveryFailed,
          isHistoricalBefore: ctx.isHistoricalBefore,
          liveSources: ctx.liveSources,
          sources: ctx.activeSources,
        })
      : [];
  return { discoveryFailed, titled };
};

/**
 * What `readChatsPage` reads: `who`'s units (all history), or the days of `chat` and the like; a `who` no one is known by whose
 * units hold nothing falls back to the chats its words title, read across all indexed history (plus today's fresh window).
 * `chat` and the titles both narrow, never one for the other.
 */
export function readWhoChats(
  o: { chat?: string; who?: string },
  known: string | undefined,
  ref: string,
  asked: DayRange,
  before: string | undefined,
  sources: Partial<Tables["CHATS"]>,
  people: People,
  liveSources: readonly Descriptor[] = enabledSources()
) {
  const { chat, sources: activeSources } = scopedChatTargetOf(o.chat, sources);
  const now = clock();
  const isHistoricalBefore = before !== undefined && before < now.toISOString();
  const limit = isHistoricalBefore ? new Date(before) : now;
  const ranges = dayRanges(asked.from, asked.to, limit);
  const range = {
    from: ranges.length ? ranges[0]?.from : limit.toISOString(),
    to: ranges.at(-1)?.to ?? limit.toISOString(),
  };
  const keyOf = chatKeyNormalizerOf(liveSources);
  const keep = (
    r: ReturnType<typeof readChatHistory>,
    ok: (e: SourceEvent) => boolean
  ) => ({ ...r, events: r.events.filter(ok) });
  const isChosen = (e: SourceEvent) =>
    chat === undefined || keyOf(e.source, e.chat) === keyOf(e.source, chat);
  const first = keep(
    typeof o.who === "string" && o.who !== ""
      ? personChats(ref, range, ranges, activeSources, people, chat)
      : keep(
          readChatHistory(
            range,
            activeSources,
            typeof before === "string" && before !== "" ? undefined : 7,
            chat
          ),
          (e) => inRanges(e.at, ranges)
        ),
    isChosen
  );
  const { discoveryFailed, titled } = readTitledFallback(
    { chat, who: o.who },
    known,
    first,
    { activeSources, isHistoricalBefore, limit, liveSources }
  );
  const picked =
    titled.length === 0
      ? first
      : keep(
          titledChats(titled, {
            keyOf,
            liveSources,
            range,
            ranges,
            sources: activeSources,
          }),
          isChosen
        );
  return {
    ...picked,
    failed: [...new Set([...picked.failed, ...discoveryFailed])],
    isHistoricalBefore,
    person: titled.length === 0 && typeof o.who === "string" && o.who !== "",
    titled,
  };
}

/** Sources subset holding any chat in `titled`, so fresh-day reads never touch unrelated chat sources. */
const titledSourcesOf = (
  titled: readonly TitledChat[],
  sources: Partial<Tables["CHATS"]>
): Partial<Tables["CHATS"]> => {
  const subset: Partial<Tables["CHATS"]> = {};
  for (const t of titled) {
    const read = sources[t.source];
    if (read !== undefined) {
      subset[t.source] = read;
    }
  }
  return subset;
};

const isPageFullForDay = (
  events: ReadonlyMap<string, SourceEvent>,
  day: string
): boolean => {
  const keys = [...events.values()].map((e) => e.at);
  const edge = keys.toSorted((a, b) => a.localeCompare(b)).at(-PAGE);
  return (
    edge !== undefined &&
    isNextPageKnown(keys, PAGE) &&
    Date.parse(edge) >= Date.parse(day) + DAY
  );
};

const scopedChatReadOf = (
  read: SourceReader | undefined,
  key: string
): ((from: Date, to?: Date) => SourceEvent[]) | undefined => {
  if (read === undefined) {
    return undefined;
  }
  const { readChat } = read;
  if (readChat !== undefined) {
    return (from: Date, to?: Date): SourceEvent[] => readChat(key, from, to);
  }
  return read;
};

const readUnitChatEvents = (
  u: ReturnType<typeof readChatUnitFiles>["units"][number],
  o: {
    failed: Set<string>;
    keyOf: (source: string, key: string) => string;
    sources: Partial<Tables["CHATS"]>;
  }
): SourceEvent[] => {
  const read = scopedChatReadOf(o.sources[u.source], u.key);
  const unitKey = o.keyOf(u.source, u.key);
  try {
    return (
      read?.(new Date(u.start), new Date(Date.parse(u.end) + 1)) ?? []
    ).filter(
      (e) =>
        e.source === u.source &&
        o.keyOf(e.source, e.chat) === unitKey &&
        e.at <= u.end &&
        localDate(e.at) === u.date
    );
  } catch {
    o.failed.add(u.source);
    return [];
  }
};

const readScopedWindow = (
  t: TitledChat,
  r: DayRange,
  readChat: NonNullable<SourceReader["readChat"]>,
  failed: string[]
): SourceEvent[] => {
  const end = r.to !== undefined && r.to !== "" ? new Date(r.to) : clock();
  const start = new Date(r.from ?? 0);
  try {
    return between(readChat(t.key, start, end), start, end);
  } catch {
    failed.push(t.source);
    return [];
  }
};

const readFreshFallback = (
  fallback: readonly TitledChat[],
  windows: readonly DayRange[],
  sources: Partial<Tables["CHATS"]>
): { events: SourceEvent[]; failed: string[] } => {
  const freshSources = titledSourcesOf(fallback, sources);
  if (Object.keys(freshSources).length === 0) {
    return { events: [], failed: [] };
  }
  const reads = windows.map((r) => readChatHistory(r, freshSources));
  return {
    events: reads.flatMap((r) => r.events),
    failed: reads.flatMap((r) => r.failed),
  };
};

const readFreshScoped = (
  titled: readonly TitledChat[],
  windows: readonly DayRange[],
  sources: Partial<Tables["CHATS"]>
): { events: SourceEvent[]; failed: string[]; fallback: TitledChat[] } => {
  const events: SourceEvent[] = [];
  const failed: string[] = [];
  const fallback: TitledChat[] = [];
  for (const t of titled) {
    const readChat = sources[t.source]?.readChat;
    if (readChat === undefined) {
      fallback.push(t);
    } else {
      events.push(
        ...windows.flatMap((r) => readScopedWindow(t, r, readChat, failed))
      );
    }
  }
  return { events, failed, fallback };
};

const freshTitledOf = (
  titled: readonly TitledChat[],
  end: Date,
  sources: Partial<Tables["CHATS"]>
): {
  events: SourceEvent[];
  failed: string[];
  spans: [string, string][];
} => {
  const endIso = end.toISOString();
  const today = localDate(new Date(end.getTime() - 1).toISOString());
  const windows = windowRanges({ from: today, to: today }, readZones()).filter(
    ({ from }) => from !== undefined && from < endIso
  );
  const scoped = readFreshScoped(titled, windows, sources);
  const fallback = readFreshFallback(scoped.fallback, windows, sources);
  return {
    events: [...scoped.events, ...fallback.events],
    failed: [...scoped.failed, ...fallback.failed],
    spans: windows.map((r) => [r.from ?? "", r.to < endIso ? r.to : endIso]),
  };
};

const makeTitledKeeper = (
  titled: readonly TitledChat[],
  span: { end: Date; ranges: InstantRange[]; start: Date },
  events: Map<string, SourceEvent>,
  keyOf: (source: string, key: string) => string
): ((list: SourceEvent[]) => void) => {
  const matched = new Set(
    titled.map((t) => `${t.source}\0${keyOf(t.source, t.key)}`)
  );
  return (list: SourceEvent[]): void => {
    for (const e of between(list, span.start, span.end)) {
      if (
        inRanges(e.at, span.ranges) &&
        matched.has(`${e.source}\0${keyOf(e.source, e.chat)}`)
      ) {
        events.set(eventKey(e), e);
      }
    }
  };
};

/**
 * Titled chats' messages in `range`, oldest first: today's fresh window plus bounded backward walk over indexed chat
 * units (`readChatUnitFiles`) until a full page and next-page cursor are known.
 */
const titledChats = (
  titled: readonly TitledChat[],
  o: {
    keyOf: (source: string, key: string) => string;
    liveSources: readonly Descriptor[];
    range: DayRange;
    ranges: InstantRange[];
    sources: Partial<Tables["CHATS"]>;
  }
): { end: Date; events: SourceEvent[]; failed: string[]; start: Date } => {
  const end =
    typeof o.range.to === "string" && o.range.to !== ""
      ? new Date(o.range.to)
      : clock();
  const start = new Date(o.range.from ?? 0);
  if (o.ranges.length === 0 || start >= end) {
    return { end, events: [], failed: [], start };
  }
  const events = new Map<string, SourceEvent>();
  const keep = makeTitledKeeper(
    titled,
    { end, ranges: o.ranges, start },
    events,
    o.keyOf
  );
  const failed = collectAllTitled(
    titled,
    { end, ranges: o.ranges, start },
    {
      events,
      keep,
      keyOf: o.keyOf,
      liveSources: o.liveSources,
      sources: o.sources,
    }
  );
  return {
    end,
    events: [...events.values()].sort((a, b) => a.at.localeCompare(b.at)),
    failed: [...failed],
    start,
  };
};

const newerRetainedAtsOf = (
  events: ReadonlyMap<string, SourceEvent>,
  t: TitledChat,
  floorAt: string,
  keyOf: (source: string, key: string) => string
): string[] => {
  const targetKey = keyOf(t.source, t.key);
  return [...events.values()]
    .filter(
      (e) =>
        e.source === t.source &&
        keyOf(e.source, e.chat) === targetKey &&
        e.at >= floorAt
    )
    .map((e) => e.at);
};

const nextUnindexedCursorOf = (
  batch: readonly { at: string; id: string }[],
  cursor: { at: string; id: string },
  events: ReadonlyMap<string, SourceEvent>,
  o: {
    keyOf: (source: string, key: string) => string;
    startIso: string;
    t: TitledChat;
  }
): { at: string; id: string } | undefined => {
  const oldest = batch.at(-1);
  if (
    batch.length <= PAGE ||
    oldest === undefined ||
    oldest.at < o.startIso ||
    (oldest.at === cursor.at && oldest.id === cursor.id) ||
    isNextPageKnown(newerRetainedAtsOf(events, o.t, oldest.at, o.keyOf), PAGE)
  ) {
    return undefined;
  }
  return { at: oldest.at, id: oldest.id };
};

const laterOf = (a: string, b: string): string =>
  a.localeCompare(b) > 0 ? a : b;

const uncoveredSpansOf = (
  fromIso: string,
  toIso: string,
  covered: readonly [string, string][]
): [string, string][] => {
  const out: [string, string][] = [];
  let cur = fromIso;
  const sorted = covered
    .filter(([s, e]) => e > fromIso && s < toIso)
    .toSorted((a, b) => a[0].localeCompare(b[0]));
  for (const [s, e] of sorted) {
    if (s > cur) {
      out.push([cur, s]);
    }
    cur = laterOf(e, cur);
  }
  return cur < toIso ? [...out, [cur, toIso]] : out;
};

const addCoveredSpan = (
  coveredSpans: Map<string, [string, string][]>,
  key: string,
  span: [string, string]
): void => {
  const list = coveredSpans.get(key);
  if (list === undefined) {
    coveredSpans.set(key, [span]);
    return;
  }
  list.push(span);
};

const readBatchInterval = (
  t: TitledChat,
  bounds: { oldestAt: string | undefined; startIso: string; upperIso: string },
  read: (from: Date, to?: Date) => SourceEvent[],
  ctx: {
    coveredSpans: ReadonlyMap<string, readonly [string, string][]>;
    keep: (list: SourceEvent[]) => void;
    keyOf: (source: string, key: string) => string;
  }
): string => {
  if (bounds.oldestAt === undefined) {
    return bounds.upperIso;
  }
  const fromIso = laterOf(bounds.oldestAt, bounds.startIso);
  if (fromIso >= bounds.upperIso) {
    return bounds.upperIso;
  }
  const targetKey = ctx.keyOf(t.source, t.key);
  const spans = uncoveredSpansOf(
    fromIso,
    bounds.upperIso,
    ctx.coveredSpans.get(`${t.source}\0${targetKey}`) ?? []
  );
  for (const [s, e] of spans) {
    ctx.keep(
      read(new Date(s), new Date(e)).filter(
        (ev) =>
          ev.source === t.source && ctx.keyOf(ev.source, ev.chat) === targetKey
      )
    );
  }
  return fromIso;
};

const readUnindexedBatches = (
  messaging: NonNullable<Descriptor["messaging"]>,
  t: TitledChat,
  read: (from: Date, to?: Date) => SourceEvent[],
  ctx: {
    coveredSpans: ReadonlyMap<string, readonly [string, string][]>;
    events: ReadonlyMap<string, SourceEvent>;
    keep: (list: SourceEvent[]) => void;
    keyOf: (source: string, key: string) => string;
    span: { end: Date; ranges: InstantRange[]; start: Date };
  }
): void => {
  const startIso = ctx.span.start.toISOString();
  let upperIso = ctx.span.end.toISOString();
  let cursor: { at: string; id: string } | undefined = {
    at: upperIso,
    id: "",
  };
  while (cursor !== undefined) {
    const batch = messaging.page(t.key, { before: cursor }, PAGE + 1);
    upperIso = readBatchInterval(
      t,
      { oldestAt: batch.at(-1)?.at, startIso, upperIso },
      read,
      ctx
    );
    cursor = nextUnindexedCursorOf(batch, cursor, ctx.events, {
      keyOf: ctx.keyOf,
      startIso,
      t,
    });
  }
};

const readUnindexedChatDays = (
  t: TitledChat,
  span: { end: Date; ranges: InstantRange[]; start: Date },
  ctx: {
    coveredSpans: ReadonlyMap<string, readonly [string, string][]>;
    desc: Descriptor;
    events: ReadonlyMap<string, SourceEvent>;
    failed: Set<string>;
    keep: (list: SourceEvent[]) => void;
    keyOf: (source: string, key: string) => string;
    sources: Partial<Tables["CHATS"]>;
  }
): void => {
  const read = scopedChatReadOf(ctx.sources[t.source], t.key);
  if (ctx.desc.messaging === undefined || read === undefined) {
    return;
  }
  try {
    readUnindexedBatches(ctx.desc.messaging, t, read, { ...ctx, span });
  } catch {
    ctx.failed.add(t.source);
  }
};

const collectUnindexedTitled = (
  titled: readonly TitledChat[],
  span: { end: Date; ranges: InstantRange[]; start: Date },
  ctx: {
    coveredSpans: ReadonlyMap<string, readonly [string, string][]>;
    events: ReadonlyMap<string, SourceEvent>;
    failed: Set<string>;
    keep: (list: SourceEvent[]) => void;
    keyOf: (source: string, key: string) => string;
    liveSources: readonly Descriptor[];
    sources: Partial<Tables["CHATS"]>;
  }
): void => {
  const byName = new Map(ctx.liveSources.map((s) => [s.name, s]));
  for (const t of titled) {
    const desc = byName.get(t.source);
    if (desc !== undefined) {
      readUnindexedChatDays(t, span, { ...ctx, desc });
    }
  }
};

const collectAllTitled = (
  titled: readonly TitledChat[],
  span: { end: Date; ranges: InstantRange[]; start: Date },
  ctx: {
    events: ReadonlyMap<string, SourceEvent>;
    keep: (list: SourceEvent[]) => void;
    keyOf: (source: string, key: string) => string;
    liveSources: readonly Descriptor[];
    sources: Partial<Tables["CHATS"]>;
  }
): Set<string> => {
  const fresh = freshTitledOf(titled, span.end, ctx.sources);
  const failed = new Set(fresh.failed);
  ctx.keep(fresh.events);
  const coveredSpans = new Map<string, [string, string][]>(
    titled.map((t) => [
      `${t.source}\0${ctx.keyOf(t.source, t.key)}`,
      [...fresh.spans],
    ])
  );
  collectTitledUnits(titled, span, { ...ctx, coveredSpans, failed });
  collectUnindexedTitled(titled, span, { ...ctx, coveredSpans, failed });
  return failed;
};

const UTC_END_MARGIN_DAYS = -2;

const collectTitledUnits = (
  titled: readonly TitledChat[],
  span: { end: Date; start: Date },
  ctx: {
    coveredSpans: Map<string, [string, string][]>;
    events: ReadonlyMap<string, SourceEvent>;
    failed: Set<string>;
    keep: (list: SourceEvent[]) => void;
    keyOf: (source: string, key: string) => string;
    sources: Partial<Tables["CHATS"]>;
  }
): void => {
  const oldest = daysBefore(wall(span.start.toISOString(), "UTC").day, 1);
  let day: string | undefined = daysBefore(
    wall(span.end.toISOString(), "UTC").day,
    UTC_END_MARGIN_DAYS
  );
  while (
    typeof day === "string" &&
    day !== "" &&
    day > oldest &&
    !isPageFullForDay(ctx.events, day)
  ) {
    const { listed, units } = readChatUnitFiles(titled, {
      before: day,
      count: ROUND,
    });
    for (const u of units) {
      addCoveredSpan(
        ctx.coveredSpans,
        `${u.source}\0${ctx.keyOf(u.source, u.key)}`,
        [u.start, new Date(Date.parse(u.end) + 1).toISOString()]
      );
      ctx.keep(readUnitChatEvents(u, ctx));
    }
    day = listed.at(-1)?.date;
  }
};

/** How many of a person's chat units one round reads from the index: whole days, until a page is full. */
const ROUND = 40;

/**
 * A person's chat messages in `range` (of `chat` alone when given), oldest first: their one-to-one chat-days whole,
 * their own words in a group's. The range's last day is read whole once (what the index has not listed yet is in it);
 * earlier days through their units (`readPersonUnitFiles`), each span read once, until the next page is known.
 */
function personChats(
  ref: string,
  range: DayRange,
  ranges: InstantRange[],
  sources: Partial<Tables["CHATS"]>,
  people: People,
  chat?: string
) {
  const { refOf } = people;
  const end =
    typeof range.to === "string" && range.to !== ""
      ? new Date(range.to)
      : clock();
  const start = new Date(range.from ?? 0);
  const isTheirs = (e: SourceEvent) =>
    !e.fromMe && refOf(`${UNKNOWN}${e.sender}`, e.source) === ref;
  const wanted = (list: SourceEvent[]) =>
    between(list, start, end).filter(
      (e) =>
        inRanges(e.at, ranges) &&
        (typeof chat !== "string" || chat === "" || e.chat === chat)
    );
  const today = localDate(new Date(end.getTime() - 1).toISOString());
  // The end's day is read whole, so who a chat is with is known before it is cut to the range asked.
  const fresh = windowRanges({ from: today, to: today }, readZones())
    .filter(
      ({ from }) =>
        typeof from === "string" && from !== "" && from < end.toISOString()
    )
    .map((r) => readChatHistory(r, sources));
  const failed = new Set(fresh.flatMap((r) => r.failed));
  // That day's chats: one with them alone whole (`isWithThemAlone`), another their own words.
  const events = new Map<string, SourceEvent>();
  const keep = (list: SourceEvent[]) => {
    for (const event of wanted(list)) {
      events.set(eventKey(event), event);
    }
  };
  for (const list of chatGroups(fresh.flatMap((r) => r.events)).values()) {
    keep(
      isWithThemAlone(chatHeldOf(list), ref, people)
        ? list
        : list.filter(isTheirs)
    );
  }
  // A cursor is an instant. A later local date can have messages before that instant after a westbound cut.
  // UTC's two-day margins bound all possible local dates and guarantee when the remaining dates are older.
  const utcDay = (at: Date) => wall(at.toISOString(), "UTC").day;
  const oldest = daysBefore(utcDay(start), 1);
  let day: string | undefined = daysBefore(utcDay(end), -2);
  while (typeof day === "string" && day !== "" && day > oldest) {
    const keys = [...events.values()].map((e) => e.at);
    const edge = keys.toSorted().at(-PAGE);
    if (
      typeof edge === "string" &&
      edge !== "" &&
      isNextPageKnown(keys, PAGE) &&
      Date.parse(edge) >= Date.parse(day) + DAY
    ) {
      break;
    }
    const { listed, units } = readPersonUnitFiles([ref], {
      before: day,
      count: ROUND,
      kinds: ["chat"],
    });
    for (const { direct, unit: u } of units) {
      const read = sources[u.source];
      try {
        keep(
          (read?.(new Date(u.start), new Date(Date.parse(u.end) + 1)) ?? [])
            .filter(
              (e) =>
                e.chat === u.key && e.at <= u.end && localDate(e.at) === u.date
            )
            .filter((e) => direct || isTheirs(e))
        );
      } catch {
        failed.add(u.source);
      }
    }
    day = listed.at(-1)?.date;
  }
  return {
    end,
    events: [...events.values()].toSorted((a, b) => a.at.localeCompare(b.at)),
    failed: [...failed],
    start,
  };
}
