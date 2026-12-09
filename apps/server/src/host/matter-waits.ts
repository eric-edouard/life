import { join } from "node:path";
import { clock } from "../core/clock";
import { readJson, writeJson } from "../core/files";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { LIFE_STATE_DIR } from "../core/paths";
import {
  EVENT_CHANNELS,
  type EventChannel,
  isOnOrAfter,
  SEEN_FOR,
} from "../events/event-channels";
import { type Matchable, matcherOf } from "../events/event-match";
import {
  type ListenedSource,
  messageMatchableOf,
  readMessageEvents,
} from "../events/events";
import { MAX_PAGE } from "../memory/changes";
import { sourceRefOf } from "../memory/deletions";
import { readIsDirect } from "../memory/matters/matter-direct";
import { appendMatterEvent } from "../memory/matters/matter-events";
import {
  MATTER_INDEX,
  readOpenMattersIndexed,
} from "../memory/matters/matter-index";
import { deletionsNow, MATTER_LOG } from "../memory/memory-files";
import { type People, readPeople } from "../memory/who";
import { type MatterNow, MatterWatch } from "../records/matter-event";
import type { MatterSource } from "../records/matter-version";
import type { EventFilter } from "../records/registered-agent";

// The one watch loop (#2443, docs/glossary.md "matter watch"): on the watcher's minute, new messages and event-channel
// events (payments, conversations) are tested against every open matter's watch in the matter log by the one shared
// matcher (`matcherOf`). A narrow ending match (`ends: true` validated by `MatterWatch`) closes the matter by code
// (`appendMatterEvent`); any other match or a watch's `until` passing emits one facts-only `matter.woke` wake (never
// message words), none while he holds the matter (`control === "owner"`). Nothing leaves the Mac.

export const MATTER_WOKE = "matter.woke";

/** Facts-only wake emitted for an open matter (`watch` match, `until` expiry, or observer `news`), never message words. */
export interface MatterWake {
  at: string;
  eventId: string;
  matter: string;
  source?: {
    at: string;
    channel?: string;
    sourceRef: string;
  };
  until?: string;
  why: "news" | "until" | "watch";
}

const CURSOR = join(LIFE_STATE_DIR, "watch", "matter-waits.json");
/**
 * What the watcher keeps: the message cursor, each matter and event/expiry it handled (`seenKeyOf`), payments claimed
 * by a code close across beats, and recent facts-only `matter.woke` wakes for the desk to route.
 */
interface Cursor {
  claimed?: Record<string, string>;
  cursor: string | null;
  seen?: Record<string, string>;
  wakes?: MatterWake[];
}

/** A matter and an event or expiry it handled, kept so the same trigger never fires twice. */
export const seenKeyOf = (matterId: string, sourceRef: string) =>
  `${matterId} ${sourceRef}`;
/** The channel whose event settles one matter at most: one payment pays one thing. */
const PAYMENTS = "payments";

export interface Waiting {
  /** True only when `ends: true` AND every trigger satisfies `MatterWatch`'s narrow ending rule (`isEndingFilter`). */
  canCloseByCode: boolean;
  id: string;
  /** Handled directly (`readIsDirect`): a look wakes it once per chat, not once. */
  isDirect: boolean;
  isMatch: (x: Matchable) => boolean;
  isOwnerHeld: boolean;
  since: string;
  triggers: EventFilter[];
  until?: string;
}

/** Whether `watch` satisfies `MatterWatch`'s strict ending rule (bounded payment or person/chat with non-empty text_matches). */
const isNarrowEndingWatch = (w: MatterWatch) =>
  w.ends &&
  MatterWatch.safeParse({
    ends: true,
    expects: w.expects,
    triggers: w.triggers,
    ...(w.until ? { until: w.until } : {}),
    ...(w.who ? { who: w.who } : {}),
  }).success;

/**
 * The open matters with a watch, each with its compiled matcher and owner-hold flag. A filter naming no one Life knows
 * matches nothing. A matter he said to handle directly (`isDirect`, `readIsDirect`) also hears each message of its
 * people, watch or none, and never closes by code: its agent reads every one. One wake a look per chat (`matchesOf`),
 * its first message there cited: the worker reads that chat, so a second line of it the same minute is in it.
 */
export function openWatchesOf(
  matters: readonly MatterNow[],
  people?: People,
  isDirect: (matter: string) => boolean = () => false
): Waiting[] {
  return matters.flatMap((m): Waiting[] => {
    const { watch } = m;
    const isHandledDirectly = isDirect(m.id);
    const direct = isHandledDirectly
      ? m.people.map((person) => ({ person }))
      : [];
    if (m.lifecycle !== "open" || !(watch || direct.length > 0)) {
      return [];
    }
    const triggers = [...(watch?.triggers ?? []), ...direct];
    // Watches omit `from_me` for incoming replies; keep incoming-only by default while honoring explicit `from_me: true`.
    const matchers = triggers.flatMap(
      (f) => matcherOf({ from_me: false, ...f }, people) ?? []
    );
    if (matchers.length === 0 && watch?.until === undefined) {
      return [];
    }
    return [
      {
        canCloseByCode:
          !isHandledDirectly &&
          watch !== undefined &&
          isNarrowEndingWatch(watch),
        id: m.id,
        isDirect: isHandledDirectly,
        isMatch: (x) => matchers.some((f) => f(x)),
        isOwnerHeld: m.control === "owner",
        since: watch?.since ?? m.openedAt ?? m.lastEventAt,
        triggers,
        ...(watch?.until ? { until: watch.until } : {}),
      },
    ];
  });
}

/** The open matters whose watch would hear `x` now (`openWatchesOf`), held by him or not. */
export function mattersWatchingOf(x: Matchable, people: People, now = clock()) {
  const open = readOpenMattersIndexed(deletionsNow(), MATTER_LOG, MATTER_INDEX);
  const hearing = new Set(
    openWatchesOf(open, people, readIsDirect(now))
      .filter((w) => w.isMatch(x))
      .map((w) => w.id)
  );
  return open.filter((m) => hearing.has(m.id));
}

/**
 * Whether an open matter's watch would wake its agent for `x` now (a matter he holds wakes no agent): Life's quick
 * suggestions skip such a chat, its agent drafts.
 */
export const isWatchedByMatter = (
  x: Matchable,
  people: People,
  now = clock()
) => mattersWatchingOf(x, people, now).some((m) => m.control !== "owner");

/** An event as a watch sees it: what a filter tests, the source it would cite, and when it happened (a payment booked
 * without an instant: its day alone, `when`). */
export interface WaitEvent {
  matchable: Matchable;
  source: MatterSource;
  when?: { at?: string; day: string };
}

/** What a look matches once: a matter, or a direct matter's chat (its channel and name: a name alone repeats across apps). */
const matchKeyOf = (x: Waiting, e: WaitEvent) =>
  x.isDirect
    ? `${x.id}\0${e.matchable.channel}\0${e.matchable.chat ?? ""}`
    : x.id;

/** Whether `x` is eligible to match `e` right now (not held by owner for a non-ending wake, not already matched/seen, at or after `since`). */
const canMatchWatch = (
  x: Waiting,
  e: WaitEvent,
  matchedKeys: ReadonlySet<string>,
  seen: ReadonlySet<string>
) =>
  !(
    (x.isOwnerHeld && !x.canCloseByCode) ||
    matchedKeys.has(matchKeyOf(x, e)) ||
    seen.has(seenKeyOf(x.id, e.source.sourceRef))
  ) &&
  isOnOrAfter(e.when ?? e.source, x.since) &&
  x.isMatch(e.matchable);

/**
 * The first event each open watch matches, at or after its `since` (by day when the event has no instant), in the
 * events' order, never one it already matched (`seen`): one event per matter, per chat on a direct one (`matchKeyOf`); a message may answer every matter
 * waiting on it, a payment settles one. Non-ending watches on owner-held matters never match for an autonomous wake.
 * The one place a watch's `since` is tested. Pure.
 */
export function matchesOf(
  waiting: readonly Waiting[],
  events: readonly WaitEvent[],
  claimed: ReadonlySet<string> = new Set(),
  seen: ReadonlySet<string> = new Set()
) {
  const taken = new Set(claimed);
  const matchedKeys = new Set<string>();
  const found = new Map<string, MatterSource[]>();
  for (const e of events) {
    const isPayment = e.matchable.channel === PAYMENTS;
    for (const x of waiting) {
      if (isPayment && taken.has(e.source.sourceRef)) {
        break;
      }
      if (!canMatchWatch(x, e, matchedKeys, seen)) {
        continue;
      }
      matchedKeys.add(matchKeyOf(x, e));
      found.set(x.id, [...(found.get(x.id) ?? []), e.source]);
      if (isPayment) {
        taken.add(e.source.sourceRef);
      }
    }
  }
  return found;
}

/** Facts-only `matter.woke` wakes for open watches whose `until` passed at `now`, skipping owner-held and already-matched/seen ones. Pure. */
export function expiredWatchesOf(
  waiting: readonly Waiting[],
  matchedIds: ReadonlySet<string>,
  seen: ReadonlySet<string>,
  now: Date
): MatterWake[] {
  const nowMs = now.getTime();
  const at = now.toISOString();
  return waiting.flatMap((w): MatterWake[] => {
    if (
      w.isOwnerHeld ||
      matchedIds.has(w.id) ||
      w.until === undefined ||
      Date.parse(w.until) > nowMs ||
      seen.has(seenKeyOf(w.id, `until:${w.until}`))
    ) {
      return [];
    }
    return [
      {
        at,
        eventId: `${w.id}:until:${w.until}`,
        matter: w.id,
        until: w.until,
        why: "until",
      },
    ];
  });
}

const channelReadAt = new Map<string, number>();
let looking = false;

/**
 * The events of each event channel a watch names, at most once a beat, as a matter cites them (the event's id, the one
 * ref a deletion of it names: a payment's `payments:<id>`, a conversation's first turn).
 * A channel off or failing is skipped, a failure logged, so the messages still go on.
 */
async function readChannelsFor(
  waiting: readonly Waiting[],
  now: number,
  people: People,
  channels: readonly EventChannel[] = EVENT_CHANNELS
): Promise<WaitEvent[]> {
  const filters = waiting.flatMap((w) => w.triggers);
  const out: WaitEvent[] = [];
  for (const c of channels) {
    const naming = filters.filter((f) => f.channels?.includes(c.name));
    const last = channelReadAt.get(c.name) ?? Number.NEGATIVE_INFINITY;
    if (naming.length === 0 || now - last < c.beat || c.block()) {
      continue;
    }
    channelReadAt.set(c.name, now);
    try {
      // biome-ignore lint/performance/noAwaitInLoops: one channel at a time, each read bounded by its own timeout
      const events = await c.read(now, naming, people);
      out.push(
        ...events.map(
          (e): WaitEvent => ({
            matchable: e.matchable,
            source: {
              at: e.at ?? `${e.day}T00:00:00.000Z`,
              channel: c.name,
              sourceRef: e.eventId,
            },
            when: { at: e.at, day: e.day },
          })
        )
      );
    } catch (error) {
      log("source.read", { ...errorOf(error), ok: false, what: c.name });
    }
  }
  return out;
}

/** Records one narrow ending match (`ends: true`) by code in the matter log: whether the log took it. */
function isClosedByCode(
  w: Waiting,
  source: MatterSource,
  at: string,
  file: string
) {
  const done = appendMatterEvent(
    {
      at,
      by: "code",
      ending: "done",
      kind: "closed",
      matterId: w.id,
      refs: [
        {
          at: source.at,
          ...(source.channel ? { channel: source.channel } : {}),
          ref: source.sourceRef,
        },
      ],
    },
    {
      file,
      instantOf: (ref) => (ref === source.sourceRef ? source.at : undefined),
    }
  );
  return "isWritten" in done && done.isWritten;
}

/** Applies one matched watch event: code-closes narrow `ends: true` matches or builds a facts-only `matter.woke`. */
function applyMatchedWatch(
  w: Waiting,
  source: MatterSource,
  at: string,
  file: string
):
  | { claimedPayment?: string; closed: true }
  | { skipped: true }
  | { wake: MatterWake } {
  if (w.canCloseByCode) {
    if (!isClosedByCode(w, source, at, file)) {
      return { skipped: true };
    }
    const isPay =
      source.channel === PAYMENTS ||
      source.sourceRef.startsWith(`${PAYMENTS}:`);
    log("matter.wait_matched", {
      closed: true,
      matter: w.id,
      proof: "code",
      ref: source.sourceRef,
    });
    return {
      ...(isPay ? { claimedPayment: source.sourceRef } : {}),
      closed: true,
    };
  }
  if (w.isOwnerHeld) {
    return { skipped: true };
  }
  log("matter.wait_matched", {
    matter: w.id,
    ref: source.sourceRef,
    why: "watch",
  });
  return {
    wake: {
      at,
      eventId: `${w.id}:watch:${source.sourceRef}`,
      matter: w.id,
      source: {
        at: source.at,
        ...(source.channel ? { channel: source.channel } : {}),
        sourceRef: source.sourceRef,
      },
      why: "watch",
    },
  };
}

/**
 * Applies each matched event and expired `until`: narrow `ends: true` watches close by code (`appendMatterEvent`);
 * non-ending matches and `until` expiries emit facts-only `matter.woke` wakes.
 */
export function recordWaitMatches(
  matched: ReadonlyMap<string, readonly MatterSource[]>,
  waiting: readonly Waiting[],
  seen: Record<string, string>,
  now: Date,
  file = MATTER_LOG
) {
  const at = now.toISOString();
  const byId = new Map(waiting.map((w) => [w.id, w]));
  const closed: string[] = [];
  const claimedPayments: string[] = [];
  const wakes: MatterWake[] = [];

  for (const [id, sources] of matched) {
    const w = byId.get(id);
    if (!w) {
      continue;
    }
    for (const source of sources) {
      const res = applyMatchedWatch(w, source, at, file);
      if ("closed" in res) {
        seen[seenKeyOf(id, source.sourceRef)] = at;
        closed.push(id);
        if (res.claimedPayment) {
          claimedPayments.push(res.claimedPayment);
        }
      } else if ("wake" in res) {
        seen[seenKeyOf(id, source.sourceRef)] = at;
        wakes.push(res.wake);
      }
    }
  }

  for (const wake of expiredWatchesOf(
    waiting,
    new Set(matched.keys()),
    new Set(Object.keys(seen)),
    now
  )) {
    seen[seenKeyOf(wake.matter, `until:${wake.until}`)] = at;
    wakes.push(wake);
    log("matter.wait_matched", {
      matter: wake.matter,
      until: wake.until,
      why: "until",
    });
  }

  return { claimedPayments, closed, wakes };
}

/** Keeps entries of a timestamped record within `SEEN_FOR` of `now`. */
const pruneRecord = (
  record: Record<string, string> | undefined,
  now: Date
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(record ?? {}).filter(
      ([, when]) => now.getTime() - Date.parse(when) < SEEN_FOR
    )
  );

/** Merges recent facts-only `MatterWake`s, deduped by `eventId` and pruned to `SEEN_FOR`. */
function mergeWakes(
  prev: readonly MatterWake[] | undefined,
  added: readonly MatterWake[],
  now: Date
): MatterWake[] {
  const byId = new Map<string, MatterWake>();
  for (const w of [...(prev ?? []), ...added]) {
    if (now.getTime() - Date.parse(w.at) < SEEN_FOR && !byId.has(w.eventId)) {
      byId.set(w.eventId, w);
    }
  }
  return [...byId.values()];
}

/** Recent facts-only `matter.woke` wakes emitted by `lookForMatterWaits`, read-only for the desk. */
export function readMatterWakes(
  cursorFile = CURSOR,
  now = clock()
): MatterWake[] {
  const kept = readJson<Cursor>(cursorFile);
  return mergeWakes(kept?.wakes, [], now);
}

/**
 * The watcher's minute for open matter watches: one at a time; evaluates the log's watches via `matcherOf`,
 * closes narrow `ends: true` matches by code, emits facts-only `matter.woke` wakes for other matches and expired
 * `until` deadlines (respecting owner holds), and persists cursor/seen/wakes atomically.
 */
export async function lookForMatterWaits(
  now = clock(),
  opts: {
    channels?: readonly EventChannel[];
    cursorFile?: string;
    indexFile?: string;
    logFile?: string;
    people?: People;
    sources?: ListenedSource[];
  } = {}
) {
  if (looking && !opts.cursorFile) {
    return { closed: [], wakes: [] };
  }
  if (!opts.cursorFile) {
    looking = true;
  }
  try {
    const cursorFile = opts.cursorFile ?? CURSOR;
    const logFile = opts.logFile ?? MATTER_LOG;
    const indexFile = opts.indexFile ?? MATTER_INDEX;
    const d = deletionsNow();
    const logMatters = readOpenMattersIndexed(d, logFile, indexFile);
    const people = opts.people ?? (await readPeople());
    const isDirect = readIsDirect(now);
    const waiting = openWatchesOf(logMatters, people, (id) => isDirect(id));
    const kept = readJson<Cursor>(cursorFile);
    const seen = pruneRecord(kept?.seen, now);
    const claimedMap = pruneRecord(kept?.claimed, now);
    const prevWakes = mergeWakes(kept?.wakes, [], now);
    if (waiting.length === 0) {
      writeJson(cursorFile, {
        claimed: claimedMap,
        cursor: null,
        seen,
        wakes: prevWakes,
      } satisfies Cursor);
      return { closed: [], wakes: [] };
    }
    const read = await readMessageEvents(
      kept?.cursor ?? null,
      MAX_PAGE,
      people,
      (m, e) => ({
        matchable: messageMatchableOf(m, e, people),
        source: {
          at: m.at,
          channel: m.source,
          sourceRef: sourceRefOf(m.source, m.id),
        },
      }),
      opts.sources
    );
    const claimed = new Set(Object.keys(claimedMap));
    const events = [
      ...read.items,
      ...(await readChannelsFor(waiting, now.getTime(), people, opts.channels)),
    ];
    // The watches as they stand once the events are read: his control meanwhile (a Dismiss, his take) wins.
    const current = openWatchesOf(
      readOpenMattersIndexed(deletionsNow(), logFile, indexFile),
      people,
      (id) => isDirect(id)
    );
    const matched = matchesOf(
      current,
      events,
      claimed,
      new Set(Object.keys(seen))
    );
    const { claimedPayments, closed, wakes } = recordWaitMatches(
      matched,
      current,
      seen,
      now,
      logFile
    );
    const at = now.toISOString();
    for (const ref of claimedPayments) {
      claimedMap[ref] = at;
    }
    writeJson(cursorFile, {
      claimed: claimedMap,
      cursor: read.cursor,
      seen,
      wakes: mergeWakes(prevWakes, wakes, now),
    } satisfies Cursor);
    return { closed, wakes };
  } finally {
    if (!opts.cursorFile) {
      looking = false;
    }
  }
}

/** `lookForMatterWaits` with its failure logged, never thrown: the watcher's minute goes on. */
export const lookForMatterWaitsLogged = () =>
  lookForMatterWaits().catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.matter-waits" })
  );
