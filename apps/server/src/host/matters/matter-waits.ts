import { join } from "node:path";

import { eventChannelsOf } from "../../agent-service-reads/owner-day";
import {
  nextRingOf,
  zonedAt,
} from "../../agent-service-reads/reminder-schedule";
import { clock } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import type { EventChannel } from "../../events/event-channels";
import { isOnOrAfter, SEEN_FOR } from "../../events/event-channels";
import type { Matchable } from "../../events/event-match";
import { matcherOf } from "../../events/event-match";
import type { ListenedSource } from "../../events/events";
import {
  listenedSources,
  messageMatchableOf,
  readMessageEvents,
} from "../../events/events";
import { deletionsNow } from "../../memory/corrections/corrections";
import { sourceRefOf } from "../../memory/corrections/deletions";
import {
  appendMatterEvent,
  expandWatchTriggersOf,
  readIsDirect,
} from "../../memory/matters/matter-direct";
import { isOpenMatter } from "../../memory/matters/matter-events";
import { readOpenMatters } from "../../memory/matters/matter-index-reads";
import type { People } from "../../memory/people/read-people";
import { readPeople } from "../../memory/people/read-people";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { MAX_PAGE } from "../../memory/store/page-cursor";
import { zoneNow } from "../../memory/time/zone-store";
import type { MatterNow, RawRef } from "../../records/matter-event";
import { activeWaitsOfMatter, MatterWatch } from "../../records/matter-event";
import type { EventFilter, WaitSchedule } from "../../records/registered-agent";
import {
  earliestSinceOf,
  nextWatchSourcesOf,
  replayNewlyRegisteredWatches,
} from "./matter-waits-replay";

// Single watch loop (#2443): evaluates open matter watches locally via `matcherOf`, closes narrow `ends: true`
// single-obligation matches by code, emits facts-only `matter.woke` wakes otherwise (skipping owner holds).
export const MATTER_WOKE = "matter.woke";
/** Facts-only wake emitted for an open matter (`watch`, `until`, or observer `news`), never message words. */
export interface MatterWake {
  at: string;
  eventId: string;
  fallbackReason?: string;
  matter: string;
  source?: {
    at: string;
    channel?: string;
    /** The message's chat and its known sender, stamped by code on observer news (`withWakingSenders`); absent: none to go by. */
    chat?: string;
    sender?: string;
    sourceRef: string;
  };
  until?: string;
  waitId?: string;
  why: "news" | "until" | "watch";
}
const CURSOR = join(LIFE_STATE_DIR, "watch", "matter-waits.json");
interface Cursor {
  claimed?: Record<string, string>;
  cursor: string | null;
  seen?: Record<string, string>;
  wakes?: MatterWake[];
  watchSources?: Record<string, Record<string, string>>;
}
export const seenKeyOf = (matterId: string, sourceRef: string) =>
  `${matterId} ${sourceRef}`;
const PAYMENTS = "payments";

export interface Waiting {
  /** True only when `ends: true` AND every trigger satisfies `MatterWatch`'s narrow ending rule (`isEndingFilter`). */
  canCloseByCode: boolean;
  fallbackReason?: string;
  firedUntil?: string;
  id: string;
  /** Handled directly (`readIsDirect`): a look wakes it once per chat, not once. */
  isDirect: boolean;
  isMatch: (x: Matchable) => boolean;
  isOwnerHeld: boolean;
  rawWatch?: MatterWatch;
  schedule?: WaitSchedule;
  scheduleZone?: string;
  since: string;
  triggers: EventFilter[];
  until?: string;
  waitId: string;
  watchKey: string;
}

const watchKeyOf = (matterId: string, waitId: string): string =>
  waitId === "default" ? matterId : `${matterId}#${waitId}`;

/** Whether `watch` satisfies `MatterWatch`'s strict ending rule (bounded payment or person/chat with non-empty text_matches). */
const isNarrowEndingWatch = (w: MatterWatch) =>
  w.ends &&
  MatterWatch.safeParse({
    ends: true,
    expects: w.expects,
    triggers: w.triggers,
    ...(w.until === undefined ? {} : { until: w.until }),
    ...(w.who === undefined ? {} : { who: w.who }),
  }).success;

const compileOneWait = ({
  hasSiblingWaits,
  isHandledDirectly,
  matter,
  people,
  waitId,
  watch,
}: {
  hasSiblingWaits: boolean;
  isHandledDirectly: boolean;
  matter: MatterNow;
  people: People | undefined;
  waitId: string;
  watch: MatterWatch & { since: string };
}): Waiting | undefined => {
  const triggers = expandWatchTriggersOf(watch.triggers);
  const matchers = triggers.flatMap((f) => matcherOf(f, people) ?? []);
  if (matchers.length === 0 && watch.until === undefined) {
    return undefined;
  }
  const { since: _since, ...rawWatch } = watch;
  return {
    canCloseByCode:
      !(isHandledDirectly || hasSiblingWaits) && isNarrowEndingWatch(watch),
    ...(watch.fallbackReason === undefined
      ? {}
      : { fallbackReason: watch.fallbackReason }),
    ...(watch.firedUntil === undefined ? {} : { firedUntil: watch.firedUntil }),
    id: matter.id,
    isDirect: isHandledDirectly,
    isMatch: (x) => matchers.some((f) => f(x)),
    isOwnerHeld: matter.control === "owner",
    ...(watch.schedule === undefined
      ? {}
      : {
          rawWatch,
          schedule: watch.schedule,
          ...(watch.scheduleZone === undefined
            ? {}
            : { scheduleZone: watch.scheduleZone }),
        }),
    since: watch.effectiveAt ?? watch.since,
    triggers,
    ...(watch.until === undefined ? {} : { until: watch.until }),
    waitId,
    watchKey: watchKeyOf(matter.id, waitId),
  };
};

/**
 * The open matters with one or more active waits, each with its compiled matcher and owner-hold flag.
 * Supports multiple independent waits per Matter (keyed by `waitId` / `stepId`), full `EventFilter` vocabulary
 * including `places`, and time-only `until` fallbacks with `fallbackReason`.
 */
export function openWatchesOf(
  matters: readonly MatterNow[],
  people?: People,
  isDirect: (matter: string) => boolean = () => false
): Waiting[] {
  return matters.flatMap((matter): Waiting[] => {
    if (!isOpenMatter(matter)) {
      return [];
    }
    const isHandledDirectly = isDirect(matter.id);
    const active = activeWaitsOfMatter(matter);
    if (active.length === 0) {
      return [];
    }
    const hasSiblingWaits = active.length > 1;
    return active.flatMap(([waitId, watch]) => {
      const compiled = compileOneWait({
        hasSiblingWaits,
        isHandledDirectly,
        matter,
        people,
        waitId,
        watch,
      });
      return compiled === undefined ? [] : [compiled];
    });
  });
}

/** What a watch cites of an event, and its id when the ref alone doesn't tell it apart (a conversation that went on). */
type WaitSource = RawRef & { eventId?: string };

const eventIdOf = (source: WaitSource) => source.eventId ?? source.ref;

/** An event as a watch sees it: what a filter tests, the source it would cite, and when it happened (a payment booked
 * without an instant: its day alone, `when`). */
export interface WaitEvent {
  matchable: Matchable;
  source: WaitSource;
  when?: { at?: string; day: string };
}

/** What a look matches once: a watch key, or a direct matter's chat (its channel and name: a name alone repeats across apps). */
const matchKeyOf = (x: Waiting, e: WaitEvent) =>
  x.isDirect
    ? `${x.watchKey}\0${e.matchable.channel}\0${e.matchable.chat ?? ""}`
    : x.watchKey;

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
    seen.has(seenKeyOf(x.watchKey, eventIdOf(e.source)))
  ) &&
  isOnOrAfter(e.when ?? e.source, x.since) &&
  x.isMatch(e.matchable);

/**
 * The first event each open watch matches, at or after its `since` (by day when the event has no instant), in the
 * events' order, never one it already matched (`seen`): one event per watch key, per chat on a direct one (`matchKeyOf`); a message may answer every watch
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
  const found = new Map<string, WaitSource[]>();
  for (const e of events) {
    const isPayment = e.matchable.channel === PAYMENTS;
    for (const x of waiting) {
      if (isPayment && taken.has(e.source.ref)) {
        break;
      }
      if (!canMatchWatch(x, e, matchedKeys, seen)) {
        continue;
      }
      matchedKeys.add(matchKeyOf(x, e));
      found.set(x.watchKey, [...(found.get(x.watchKey) ?? []), e.source]);
      if (isPayment) {
        taken.add(e.source.ref);
      }
    }
  }
  return found;
}

/** Facts-only `matter.woke` wakes for open watches whose `until` passed at `now`, skipping owner-held and already-matched/seen ones. Pure. */
export function expiredWatchesOf(
  waiting: readonly Waiting[],
  matchedKeys: ReadonlySet<string>,
  seen: ReadonlySet<string>,
  now: Date
): MatterWake[] {
  const nowMs = now.getTime();
  const at = now.toISOString();
  return waiting.flatMap((w): MatterWake[] => {
    if (
      w.isOwnerHeld ||
      matchedKeys.has(w.watchKey) ||
      w.until === undefined ||
      Date.parse(w.until) > nowMs ||
      seen.has(seenKeyOf(w.watchKey, `until:${w.until}`))
    ) {
      return [];
    }
    return [
      {
        at,
        eventId: `${w.watchKey}:until:${w.until}`,
        ...(w.fallbackReason === undefined
          ? {}
          : { fallbackReason: w.fallbackReason }),
        matter: w.id,
        until: w.until,
        ...(w.waitId === "default" ? {} : { waitId: w.waitId }),
        why: "until",
      },
    ];
  });
}

const channelReadAt = new Map<string, number>();
let looking = false;

/**
 * The events of each event channel a watch names, at most once a beat, as a matter cites them (the one ref a deletion of
 * it names: a payment's `payments:<id>`, a conversation's first turn).
 * A channel off or failing is skipped, a failure logged, so the messages still go on.
 */
async function readChannelsFor(
  waiting: readonly Waiting[],
  now: number,
  people: People,
  channels: readonly EventChannel[] = eventChannelsOf()
): Promise<WaitEvent[]> {
  const filters = waiting.flatMap((w) => w.triggers);
  const out: WaitEvent[] = [];
  for (const c of channels) {
    const naming = filters.filter((f) => f.channels?.includes(c.name) === true);
    const last = channelReadAt.get(c.name) ?? Number.NEGATIVE_INFINITY;
    const blocked = c.block();
    if (
      naming.length === 0 ||
      now - last < c.beat ||
      (blocked !== null && blocked !== "")
    ) {
      continue;
    }
    channelReadAt.set(c.name, now);
    try {
      const events = await c.read(now, naming, people);
      out.push(
        ...events.map((e): WaitEvent => ({
          matchable: e.matchable,
          source: {
            at: e.at ?? `${e.day}T00:00:00.000Z`,
            channel: c.name,
            ...(e.ref === undefined ? {} : { eventId: e.eventId }),
            ref: e.ref ?? e.eventId,
          },
          when: { at: e.at, day: e.day },
        }))
      );
    } catch (error) {
      log("source.read", { ...errorOf(error), ok: false, what: c.name });
    }
  }
  return out;
}

/** Records one narrow ending match (`ends: true`) by code in the matter log: whether the log took it. */
function isClosedByCode(w: Waiting, source: RawRef, at: string, file: string) {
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
          ...(source.channel !== undefined && source.channel !== ""
            ? { channel: source.channel }
            : {}),
          ref: source.ref,
        },
      ],
    },
    { file }
  );
  return "isWritten" in done && done.isWritten === true;
}

/** Applies one matched watch event: code-closes narrow `ends: true` matches or builds a facts-only `matter.woke`. */
function applyMatchedWatch(
  w: Waiting,
  source: WaitSource,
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
      source.channel === PAYMENTS || source.ref.startsWith(`${PAYMENTS}:`);
    log("matter.wait_matched", {
      closed: true,
      matter: w.id,
      proof: "code",
      ref: source.ref,
    });
    return {
      ...(isPay ? { claimedPayment: source.ref } : {}),
      closed: true,
    };
  }
  if (w.isOwnerHeld) {
    return { skipped: true };
  }
  log("matter.wait_matched", {
    matter: w.id,
    ref: source.ref,
    why: "watch",
  });
  return {
    wake: {
      at,
      eventId: `${w.watchKey}:watch:${eventIdOf(source)}`,
      ...(w.fallbackReason === undefined
        ? {}
        : { fallbackReason: w.fallbackReason }),
      matter: w.id,
      source: {
        at: source.at,
        ...(source.channel !== undefined && source.channel !== ""
          ? { channel: source.channel }
          : {}),
        sourceRef: source.ref,
      },
      ...(w.waitId === "default" ? {} : { waitId: w.waitId }),
      why: "watch",
    },
  };
}

/**
 * Evaluates a pre-matched meaning hit against a Matter watch through the exact same rules as word watches:
 * `expandWatchTriggersOf` (so `from_me: false` is the default), `matcherOf` (with `meaning` and already-checked
 * `text_matches` satisfied), per-meaning `since`, and `applyMatchedWatch` (same `${watchKey}:watch:${eventIdOf(source)}`
 * event id, so a message matching both words and meaning wakes a Matter once).
 */
export function wakeForMeaningWatchHit(
  matter: MatterNow,
  waitId: string,
  watch: MatterWatch & { since: string },
  source: WaitSource,
  matchable: Matchable,
  isWantedMeaning: (meaning: string) => boolean,
  sinceOf: (meaning: string) => string,
  people: People | undefined,
  file = MATTER_LOG
): MatterWake | undefined {
  const triggers = expandWatchTriggersOf(watch.triggers);
  const matched = triggers.some(
    (f) =>
      f.meaning !== undefined &&
      isWantedMeaning(f.meaning) &&
      isOnOrAfter(
        { at: source.at, day: source.at.slice(0, 10) },
        sinceOf(f.meaning)
      ) &&
      (matcherOf(
        { ...f, meaning: undefined, text_matches: undefined },
        people
      )?.(matchable) ??
        false)
  );
  if (!matched) {
    return undefined;
  }
  const res = applyMatchedWatch(
    {
      canCloseByCode: false,
      ...(watch.fallbackReason === undefined
        ? {}
        : { fallbackReason: watch.fallbackReason }),
      id: matter.id,
      isDirect: false,
      isMatch: () => true,
      isOwnerHeld: matter.control === "owner",
      since: watch.effectiveAt ?? watch.since,
      triggers,
      ...(watch.until === undefined ? {} : { until: watch.until }),
      waitId,
      watchKey: watchKeyOf(matter.id, waitId),
    },
    source,
    source.at,
    file
  );
  return "wake" in res ? res.wake : undefined;
}

/**
 * Applies each matched event and expired `until`: narrow `ends: true` watches close by code (`appendMatterEvent`);
 * non-ending matches and `until` expiries emit facts-only `matter.woke` wakes.
 */
export function recordWaitMatches(
  matched: ReadonlyMap<string, readonly WaitSource[]>,
  waiting: readonly Waiting[],
  seen: Record<string, string>,
  now: Date,
  file = MATTER_LOG
) {
  const at = now.toISOString();
  const byKey = new Map(waiting.map((w) => [w.watchKey, w]));
  const closed: string[] = [];
  const claimedPayments: string[] = [];
  const wakes: MatterWake[] = [];

  for (const [watchKey, sources] of matched) {
    const w = byKey.get(watchKey);
    if (!w) {
      continue;
    }
    for (const source of sources) {
      const res = applyMatchedWatch(w, source, at, file);
      if ("closed" in res) {
        seen[seenKeyOf(watchKey, eventIdOf(source))] = at;
        closed.push(w.id);
        if (res.claimedPayment !== undefined && res.claimedPayment !== "") {
          claimedPayments.push(res.claimedPayment);
        }
      } else if ("wake" in res) {
        seen[seenKeyOf(watchKey, eventIdOf(source))] = at;
        wakes.push(res.wake);
      }
    }
  }

  const expired = expiredWatchesOf(
    waiting,
    new Set(matched.keys()),
    new Set(Object.keys(seen)),
    now
  );
  for (const wake of expired) {
    const key = watchKeyOf(wake.matter, wake.waitId ?? "default");
    wakes.push(wake);
    let advanceRefused = false;
    const w = byKey.get(key);
    if (w?.schedule !== undefined && w.rawWatch !== undefined) {
      const zone =
        w.scheduleZone ??
        zoneNow() ??
        Intl.DateTimeFormat().resolvedOptions().timeZone;
      const next = nextRingOf(w.schedule, zone, zonedAt(now, zone));
      const nextUntil = next?.toInstant().toString();
      if (nextUntil !== undefined && nextUntil !== wake.until) {
        const res = appendMatterEvent(
          {
            at,
            by: "code",
            kind: "watch",
            matterId: w.id,
            ...(w.waitId === "default" ? {} : { waitId: w.waitId }),
            watch: {
              ...w.rawWatch,
              firedUntil: wake.until,
              until: nextUntil,
            },
          },
          { file }
        );
        if ("refused" in res) {
          advanceRefused = true;
          log("matter.wait_matched", {
            matter: w.id,
            reason: res.refused,
            until: nextUntil,
            what: "schedule_advance_refused",
            ...(w.waitId === "default" ? {} : { waitId: w.waitId }),
          });
        }
      }
    }
    if (!advanceRefused) {
      seen[seenKeyOf(key, `until:${wake.until}`)] = at;
    }
    log("matter.wait_matched", {
      matter: wake.matter,
      until: wake.until,
      ...(wake.waitId === undefined ? {} : { waitId: wake.waitId }),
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

/** Recent facts-only `matter.woke` wakes emitted by `lookForMatterWaits`, read-only for the agent service. */
export function readMatterWakes(
  cursorFile = CURSOR,
  now = clock()
): MatterWake[] {
  const kept = readJson<Cursor>(cursorFile);
  return mergeWakes(kept?.wakes, [], now);
}

const activeWakesOf = (
  wakes: readonly MatterWake[],
  active: readonly Waiting[]
): MatterWake[] => {
  const byKey = new Map(active.map((w) => [w.watchKey, w]));
  return wakes.filter((w) => {
    const watch = byKey.get(watchKeyOf(w.matter, w.waitId ?? "default"));
    return (
      watch !== undefined &&
      !watch.isOwnerHeld &&
      (w.why !== "until" ||
        watch.until === w.until ||
        (watch.schedule !== undefined && watch.firedUntil === w.until))
    );
  });
};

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
  const isDefaultCursor =
    opts.cursorFile === undefined || opts.cursorFile === "";
  if (looking && isDefaultCursor) {
    return { closed: [], wakes: [] };
  }
  if (isDefaultCursor) {
    looking = true;
  }
  try {
    const cursorFile = opts.cursorFile ?? CURSOR;
    const logFile = opts.logFile ?? MATTER_LOG;
    const { indexFile } = opts;
    const d = deletionsNow();
    const logMatters = readOpenMatters(d, logFile, indexFile);
    const people = opts.people ?? (await readPeople());
    const isDirect = readIsDirect(now);
    const waiting = openWatchesOf(logMatters, people, (id) => isDirect(id));
    const kept = readJson<Cursor>(cursorFile);
    const seen = pruneRecord(kept?.seen, now);
    const claimedMap = pruneRecord(kept?.claimed, now);
    const prevWakes = activeWakesOf(mergeWakes(kept?.wakes, [], now), waiting);
    if (waiting.length === 0) {
      writeJson(cursorFile, {
        claimed: claimedMap,
        cursor: null,
        seen,
        wakes: [],
      } satisfies Cursor);
      return { closed: [], wakes: [] };
    }
    const earliestSince = earliestSinceOf(waiting, now.toISOString());
    const read = await readMessageEvents(
      kept?.cursor ?? null,
      MAX_PAGE,
      people,
      (m, e) => ({
        matchable: messageMatchableOf(m, e, people),
        source: {
          at: m.at,
          channel: m.source,
          ref: sourceRefOf(m.source, m.id),
        },
      }),
      opts.sources,
      earliestSince
    );
    // Replay intervening replies since watch `since`/`effectiveAt` (per-source completion so disconnects recover).
    const prevWatchSources = kept?.watchSources ?? {};
    const { replayedItems, replayedSources } = replayNewlyRegisteredWatches({
      activeSources: opts.sources ?? listenedSources(),
      alreadySeen: new Set(read.items.map((x) => x.source.ref)),
      deletions: d,
      hasCursor: Boolean(kept?.cursor),
      hasMore: read.hasMore,
      now,
      people,
      prevWatchSources,
      waiting,
    });
    const events = [
      ...replayedItems,
      ...read.items,
      ...(await readChannelsFor(waiting, now.getTime(), people, opts.channels)),
    ];
    // Re-read watches after events: owner control (Dismiss, his take) always wins.
    const current = openWatchesOf(
      readOpenMatters(deletionsNow(), logFile, indexFile),
      people,
      (id) => isDirect(id)
    );
    const { claimedPayments, closed, wakes } = recordWaitMatches(
      matchesOf(
        current,
        events,
        new Set(Object.keys(claimedMap)),
        new Set(Object.keys(seen))
      ),
      current,
      seen,
      now,
      logFile
    );
    const at = now.toISOString();
    for (const ref of claimedPayments) {
      claimedMap[ref] = at;
    }
    const prevWakeIds = new Set(prevWakes.map((w) => w.eventId));
    const newWakes = wakes.filter((w) => !prevWakeIds.has(w.eventId));
    writeJson(cursorFile, {
      claimed: claimedMap,
      cursor: read.cursor,
      seen,
      wakes: mergeWakes(activeWakesOf(prevWakes, current), wakes, now),
      watchSources: nextWatchSourcesOf(
        current,
        prevWatchSources,
        replayedSources
      ),
    } satisfies Cursor);
    return { closed, wakes: newWakes };
  } finally {
    if (isDefaultCursor) {
      looking = false;
    }
  }
}
