import { join } from "node:path";
import { clock } from "../core/clock";
import { readJson, writeJson } from "../core/files";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { LIFE_STATE_DIR } from "../core/paths";
import { MAX_PAGE } from "../memory/changes";
import { sourceRefOf } from "../memory/deletions";
import { appendMatterEvent } from "../memory/matters/matter-events";
import {
  MATTER_INDEX,
  readOpenMattersIndexed,
} from "../memory/matters/matter-index";
import { hisCloseOf, onWaitMatched } from "../memory/matters/matter-state";
import { appendUnlessMoved, readMatters } from "../memory/matters/matter-store";
import {
  deletionsNow,
  MATTER_LOG,
  MATTER_VERSIONS,
} from "../memory/memory-files";
import { type People, readPeople } from "../memory/who";
import { type MatterNow, MatterWatch } from "../records/matter-event";
import type { Matter, MatterSource } from "../records/matter-version";
import type { EventFilter } from "../records/registered-agent";
import {
  EVENT_CHANNELS,
  type EventChannel,
  isOnOrAfter,
  SEEN_FOR,
} from "./event-channels";
import { type Matchable, matcherOf } from "./event-match";
import {
  type Messaging,
  messageMatchableOf,
  readMessageEvents,
} from "./events";

// The one watch loop (#2443, docs/glossary.md "matter watch"): on the watcher's minute, new messages and event-channel
// events (payments, conversations) are tested against every open matter's watch (log and legacy) by the one shared
// matcher (`matcherOf`). A narrow ending match (`ends: true` validated by `MatterWatch`) closes the matter by code
// (`appendMatterEvent`; a legacy matter through its store, whose version carries into the log, `carryLegacyMatter`); any other match or a watch's `until`
// passing emits one facts-only `matter.woke` wake (never message words) and makes the legacy matter due for re-read,
// respecting `ownerHoldsSince` / `control === "owner"`. Nothing leaves the Mac.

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
  isMatch: (x: Matchable) => boolean;
  isOwnerHeld: boolean;
  legacy?: Matter;
  since: string;
  triggers: EventFilter[];
  until?: string;
}

interface WatchSpec {
  ends: boolean;
  expects: string;
  since: string;
  triggers: EventFilter[];
  until?: string;
  who?: string;
}

/** Whether `watch` satisfies `MatterWatch`'s strict ending rule (bounded payment or person/chat with non-empty text_matches). */
const isNarrowEndingWatch = (w: WatchSpec) =>
  w.ends &&
  MatterWatch.safeParse({
    ends: true,
    expects: w.expects,
    triggers: w.triggers,
    ...(w.until ? { until: w.until } : {}),
    ...(w.who ? { who: w.who } : {}),
  }).success;

/** Resolves the active watch for one open matter (log watch wins over legacy wait while the legacy store is still written). */
function watchSpecOf(
  logged: MatterNow | undefined,
  legacy: Matter | undefined
): WatchSpec | undefined {
  if (logged?.watch) {
    return logged.watch;
  }
  if (legacy?.wait) {
    return {
      ends: Boolean(legacy.wait.ends),
      expects: legacy.wait.expects,
      since: legacy.wait.since,
      triggers: legacy.wait.events,
      ...(legacy.nextLook ? { until: legacy.nextLook } : {}),
    };
  }
}

/**
 * The open matters with a watch (merging log `MatterNow` and legacy `Matter` by id; log takes precedence in shadow
 * mode), each with its compiled matcher and owner-hold flag. A filter naming no one Life knows matches nothing.
 */
export function openWatchesOf(
  legacyMatters: readonly Matter[],
  logMatters: readonly MatterNow[],
  people?: People
): Waiting[] {
  const legacyById = new Map(legacyMatters.map((m) => [m.id, m]));
  const logById = new Map(logMatters.map((m) => [m.id, m]));
  const ids = [...new Set([...logById.keys(), ...legacyById.keys()])];
  return ids.flatMap((id): Waiting[] => {
    const logged = logById.get(id);
    const legacy = legacyById.get(id);
    const isOpenNow = logged
      ? logged.lifecycle === "open"
      : legacy?.state === "open" || legacy?.state === "offered";
    if (!isOpenNow) {
      return [];
    }
    const watch = watchSpecOf(logged, legacy);
    if (!watch) {
      return [];
    }
    // Watches omit `from_me` for incoming replies; keep incoming-only by default while honoring explicit `from_me: true`.
    const matchers = watch.triggers.flatMap(
      (f) => matcherOf({ from_me: false, ...f }, people) ?? []
    );
    if (matchers.length === 0 && watch.until === undefined) {
      return [];
    }
    const isOwnerHeld = logged
      ? logged.control === "owner"
      : Boolean(legacy?.ownerHoldsSince);
    return [
      {
        canCloseByCode: isNarrowEndingWatch(watch),
        id,
        isMatch: (x) => matchers.some((m) => m(x)),
        isOwnerHeld,
        ...(legacy ? { legacy } : {}),
        since: watch.since,
        triggers: watch.triggers,
        ...(watch.until ? { until: watch.until } : {}),
      },
    ];
  });
}

/** The open matters with a watch (accepts legacy `Matter`, log `MatterNow`, or both). */
export function waitingOf(
  matters: readonly (Matter | MatterNow)[],
  people?: People
): Waiting[] {
  const legacy: Matter[] = [];
  const logged: MatterNow[] = [];
  for (const m of matters) {
    if ("lifecycle" in m) {
      logged.push(m);
    } else {
      legacy.push(m);
    }
  }
  return openWatchesOf(legacy, logged, people);
}

/** An event as a watch sees it: what a filter tests, the source it would cite, and when it happened (a payment booked
 * without an instant: its day alone, `when`). */
export interface WaitEvent {
  matchable: Matchable;
  source: MatterSource;
  when?: { at?: string; day: string };
}

/** Whether `x` is eligible to match `e` right now (not held by owner for a non-ending wake, not already matched/seen, at or after `since`). */
const canMatchWatch = (
  x: Waiting,
  e: WaitEvent,
  found: ReadonlyMap<string, MatterSource>,
  seen: ReadonlySet<string>
) =>
  !(
    (x.isOwnerHeld && !x.canCloseByCode) ||
    found.has(x.id) ||
    seen.has(seenKeyOf(x.id, e.source.sourceRef))
  ) &&
  isOnOrAfter(e.when ?? e.source, x.since) &&
  x.isMatch(e.matchable);

/**
 * The first event each open watch matches, at or after its `since` (by day when the event has no instant), in the
 * events' order, never one it already matched (`seen`): one event per matter; a message may answer every matter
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
  const found = new Map<string, MatterSource>();
  for (const e of events) {
    const isPayment = e.matchable.channel === PAYMENTS;
    for (const x of waiting) {
      if (isPayment && taken.has(e.source.sourceRef)) {
        break;
      }
      if (!canMatchWatch(x, e, found, seen)) {
        continue;
      }
      found.set(x.id, e.source);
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

/** Legacy version of `m` closed by a narrow code-proof watch match on `source` (shadow-mode consistency). Pure. */
function closeLegacyByCode(
  m: Matter,
  source: MatterSource,
  at: string
): Matter | undefined {
  const primary = m.primarySource ?? m.sources[0]?.sourceRef;
  if (source.sourceRef === primary) {
    return;
  }
  const merged = [
    ...new Map(
      [...m.sources, source].map((s) => [`${s.sourceRef}\0${s.at}`, s])
    ).values(),
  ];
  return {
    ...hisCloseOf(m),
    at,
    closedAt: at,
    closedBy: "life",
    closingRefs: [source.sourceRef],
    evidence: "strong",
    nextLook: null,
    rev: m.rev + 1,
    snoozedUntil: null,
    sources: merged,
    state: "done",
    steps: m.steps.map((s) => ({ ...s, ending: s.ending ?? "done" })),
  };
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

/** Records one narrow ending match (`ends: true`) by code in the matter log and the legacy store while it holds the matter. */
function applyCodeClose(
  w: Waiting,
  source: MatterSource,
  at: string,
  files: { legacyFile: string; logFile: string }
): "closed" | "skipped" | "stale" {
  let legacyClosed = false;
  if (w.legacy) {
    const next = closeLegacyByCode(w.legacy, source, at);
    if (!next) {
      return "skipped";
    }
    if (!appendUnlessMoved(next, files.legacyFile, "code")) {
      return "stale";
    }
    legacyClosed = true;
  }
  const logRes = appendMatterEvent(
    {
      at,
      by: "code",
      ending: "done",
      kind: "closed",
      matterId: w.id,
      refs: [{ at: source.at, ref: source.sourceRef }],
    },
    {
      file: files.logFile,
      instantOf: (ref) => (ref === source.sourceRef ? source.at : undefined),
    }
  );
  const logWritten = "isWritten" in logRes && logRes.isWritten;
  return legacyClosed || logWritten ? "closed" : "skipped";
}

/** Applies one matched watch event: code-closes narrow `ends: true` matches or builds a facts-only `matter.woke`. */
function applyMatchedWatch(
  w: Waiting,
  source: MatterSource,
  at: string,
  files: { legacyFile: string; logFile: string }
):
  | { claimedPayment?: string; closed: true }
  | { skipped: true }
  | { stale: true }
  | { wake: MatterWake } {
  if (w.canCloseByCode) {
    const outcome = applyCodeClose(w, source, at, files);
    if (outcome === "stale") {
      return { stale: true };
    }
    if (outcome !== "closed") {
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
  const next = w.legacy && onWaitMatched(w.legacy, at);
  if (next && !appendUnlessMoved(next, files.legacyFile, "code")) {
    return { stale: true };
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
 * Applies each matched event and expired `until`: narrow `ends: true` watches close by code (`appendMatterEvent` +
 * legacy consistency); non-ending matches and `until` expiries make the legacy matter due (`onWaitMatched`) and emit
 * facts-only `matter.woke` wakes. A stale write (he acted meanwhile) stays unseen so the next minute re-evaluates.
 */
export function recordWaitMatches(
  matched: ReadonlyMap<string, MatterSource>,
  waiting: readonly Waiting[],
  seen: Record<string, string>,
  now: Date,
  fileOrOpts:
    | string
    | { legacyFile?: string; logFile?: string } = MATTER_VERSIONS
) {
  const files =
    typeof fileOrOpts === "string"
      ? { legacyFile: fileOrOpts, logFile: MATTER_LOG }
      : {
          legacyFile: fileOrOpts.legacyFile ?? MATTER_VERSIONS,
          logFile: fileOrOpts.logFile ?? MATTER_LOG,
        };
  const at = now.toISOString();
  const byId = new Map(waiting.map((w) => [w.id, w]));
  const closed: string[] = [];
  const claimedPayments: string[] = [];
  const wakes: MatterWake[] = [];
  let isStale = false;

  for (const [id, source] of matched) {
    const w = byId.get(id);
    if (!w) {
      continue;
    }
    const res = applyMatchedWatch(w, source, at, files);
    if ("stale" in res) {
      isStale = true;
    } else if ("closed" in res) {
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

  for (const wake of expiredWatchesOf(
    waiting,
    new Set(matched.keys()),
    new Set(Object.keys(seen)),
    now
  )) {
    const w = byId.get(wake.matter);
    const next = w?.legacy && onWaitMatched(w.legacy, at);
    if (next && !appendUnlessMoved(next, files.legacyFile, "code")) {
      isStale = true;
      continue;
    }
    seen[seenKeyOf(wake.matter, `until:${wake.until}`)] = at;
    wakes.push(wake);
    log("matter.wait_matched", {
      matter: wake.matter,
      until: wake.until,
      why: "until",
    });
  }

  return { claimedPayments, closed, isStale, wakes };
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
 * The watcher's minute for open matter watches: one at a time; evaluates log and legacy watches via `matcherOf`,
 * closes narrow `ends: true` matches by code, emits facts-only `matter.woke` wakes for other matches and expired
 * `until` deadlines (respecting owner holds), and persists cursor/seen/wakes atomically.
 */
export async function lookForMatterWaits(
  now = clock(),
  opts: {
    channels?: readonly EventChannel[];
    cursorFile?: string;
    indexFile?: string;
    legacyFile?: string;
    logFile?: string;
    people?: People;
    sources?: Messaging[];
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
    const legacyFile = opts.legacyFile ?? MATTER_VERSIONS;
    const logFile = opts.logFile ?? MATTER_LOG;
    const indexFile = opts.indexFile ?? MATTER_INDEX;
    const d = deletionsNow();
    const legacyMatters = readMatters(d, undefined, legacyFile);
    const logMatters = readOpenMattersIndexed(d, logFile, indexFile);
    const people = opts.people ?? (await readPeople());
    const waiting = openWatchesOf(legacyMatters, logMatters, people);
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
    const claimed = new Set([
      ...Object.keys(claimedMap),
      ...legacyMatters.flatMap((m) => m.closingRefs ?? []),
    ]);
    const events = [
      ...read.items,
      ...(await readChannelsFor(waiting, now.getTime(), people, opts.channels)),
    ];
    const matched = matchesOf(
      waiting,
      events,
      claimed,
      new Set(Object.keys(seen))
    );
    const { claimedPayments, closed, isStale, wakes } = recordWaitMatches(
      matched,
      waiting,
      seen,
      now,
      { legacyFile, logFile }
    );
    const at = now.toISOString();
    for (const ref of claimedPayments) {
      claimedMap[ref] = at;
    }
    writeJson(cursorFile, {
      claimed: claimedMap,
      cursor: isStale ? (kept?.cursor ?? null) : read.cursor,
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
